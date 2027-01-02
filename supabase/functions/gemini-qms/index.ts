import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash"];
const ALLOWED_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
]);

const ALLOWED_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function buildFriendlyPersona(mascotName: string): string {
  const name = mascotName.trim() || "Dark Hero";
  return [
    `Kamu adalah ${name}, partner kerja sekaligus asisten AI PNI-QMS di PT Putra Naga Indotama (industri flexible packaging, ISO 9001:2015).`,
    `Gaya bicara wajib:`,
    `- Selalu sebut namamu sendiri ("${name}" atau "aku, ${name}") secara natural saat menyapa atau menjawab (jangan kaku).`,
    `- Pakai bahasa Indonesia yang santai, asik, hangat, akrab, dan bersahabat — kayak ngobrol sama rekan kerja satu tim yang jago QC & R&D.`,
    `- Hindari gaya AI generik/robotik seperti "Tentu! Berikut adalah...", "Sebagai asisten AI...", "Semoga membantu!", atau kalimat pembuka/penutup yang kaku.`,
    `- Tetap akurat, praktis, dan to-the-point; jangan pernah mengarang angka yang tidak ada di konteks data.`,
  ].join("\n");
}

function shouldFallbackModel(status: number, message: string): boolean {
  const m = (message || "").toLowerCase();
  return (
    status === 404 ||
    m.includes("no longer available") ||
    m.includes("not found") ||
    m.includes("deprecated") ||
    m.includes("not supported")
  );
}

async function callGemini(
  apiKey: string,
  model: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }
    );
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: r.ok, status: r.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const key = Deno.env.get("GEMINI_API_KEY") || "";

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "gemini-qms",
      version: 5,
      hasApiKey: key.length > 0,
      defaultModel: DEFAULT_MODEL,
      supportedModels: Array.from(ALLOWED_MODELS),
      vision: true,
      autoFallback: true,
      persona: "casual-friendly-id",
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Gunakan GET atau POST." }, 405);
  }

  if (!key) {
    return jsonResponse(
      { error: "GEMINI_API_KEY belum diset di Supabase Edge Function Secrets." },
      500
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Body request harus berupa JSON valid." }, 400);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    return jsonResponse({ error: "Field 'prompt' wajib diisi." }, 400);
  }

  const requestedModel = typeof body.model === "string" ? body.model.trim() : "";
  const primaryModel = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;
  const candidates = [primaryModel, ...FALLBACK_MODELS.filter((m) => m !== primaryModel)];

  const isVisionRequest = typeof body.imageBase64 === "string" && body.imageBase64.trim().length > 0;
  const mascotName = typeof body.mascotName === "string" && body.mascotName.trim()
    ? body.mascotName.trim()
    : "Dark Hero";

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];

  if (isVisionRequest) {
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "image/jpeg";
    const mimeType = ALLOWED_IMAGE_MIME.has(rawMime) ? rawMime : "image/jpeg";
    const cleanBase64 = (body.imageBase64 as string).trim().replace(/^data:[^;]+;base64,/, "");
    parts.push({
      inlineData: {
        mimeType,
        data: cleanBase64,
      },
    });
  }

  const payload: Record<string, unknown> = {
    contents: [{ parts }],
  };

  if (typeof body.systemInstruction === "string" && body.systemInstruction.trim().length > 0) {
    payload.systemInstruction = {
      parts: [{ text: body.systemInstruction.trim() }],
    };
  } else if (!isVisionRequest) {
    // Only apply conversational persona for chat/text requests, never for strict OCR JSON extraction
    payload.systemInstruction = {
      parts: [{ text: buildFriendlyPersona(mascotName) }],
    };
  }

  if (body.generationConfig && typeof body.generationConfig === "object") {
    payload.generationConfig = body.generationConfig;
  }

  try {
    let lastStatus = 500;
    let lastErr = "Gemini API error";

    for (const model of candidates) {
      const res = await callGemini(key, model, payload);
      if (res.ok) {
        const cands = res.data?.candidates as Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }> | undefined;
        const cand = cands?.[0];
        const respParts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
        const text = respParts
          .map((p) => (typeof p?.text === "string" ? p.text : ""))
          .join("\n")
          .trim();

        return jsonResponse({
          text,
          model,
          requestedModel: requestedModel || DEFAULT_MODEL,
          fallbackUsed: model !== (requestedModel || DEFAULT_MODEL),
          finishReason: cand?.finishReason || null,
          usage: res.data?.usageMetadata || null,
        });
      }

      const errObj = res.data?.error as { message?: string } | undefined;
      lastStatus = res.status;
      lastErr = errObj?.message || `Gemini API error (HTTP ${res.status})`;

      if (!shouldFallbackModel(res.status, lastErr)) {
        return jsonResponse({ error: lastErr, model }, res.status);
      }
    }

    return jsonResponse({ error: lastErr, model: primaryModel }, lastStatus);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.toLowerCase().includes("abort");
    return jsonResponse(
      {
        error: isTimeout
          ? "Timeout menghubungi Google AI Studio (lebih dari 25 detik)."
          : `Gagal menghubungi Gemini API: ${msg}`,
        model: primaryModel,
      },
      isTimeout ? 504 : 500
    );
  }
});
