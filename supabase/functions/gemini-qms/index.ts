import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const DEFAULT_MODEL = "gemini-2.5-flash";
const ALLOWED_MODELS = new Set([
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const key = Deno.env.get("GEMINI_API_KEY") || "";

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "gemini-qms",
      version: 3,
      hasApiKey: key.length > 0,
      defaultModel: DEFAULT_MODEL,
      supportedModels: Array.from(ALLOWED_MODELS),
      vision: true,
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
  const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];

  if (typeof body.imageBase64 === "string" && body.imageBase64.trim().length > 0) {
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "image/jpeg";
    const mimeType = ALLOWED_IMAGE_MIME.has(rawMime) ? rawMime : "image/jpeg";
    const cleanBase64 = body.imageBase64.trim().replace(/^data:[^;]+;base64,/, "");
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
  }

  if (body.generationConfig && typeof body.generationConfig === "object") {
    payload.generationConfig = body.generationConfig;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }
    );

    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      return jsonResponse(
        {
          error: d?.error?.message || `Gemini API error (HTTP ${r.status})`,
          model,
        },
        r.status
      );
    }

    const cand = d?.candidates?.[0];
    const respParts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
    const text = respParts
      .map((p: { text?: string }) => (typeof p?.text === "string" ? p.text : ""))
      .join("\n")
      .trim();

    return jsonResponse({
      text,
      model,
      finishReason: cand?.finishReason || null,
      usage: d?.usageMetadata || null,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.toLowerCase().includes("abort");
    return jsonResponse(
      {
        error: isTimeout
          ? "Timeout menghubungi Google AI Studio (lebih dari 25 detik)."
          : `Gagal menghubungi Gemini API: ${msg}`,
        model,
      },
      isTimeout ? 504 : 500
    );
  } finally {
    clearTimeout(timeout);
  }
});
