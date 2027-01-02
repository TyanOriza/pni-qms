import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_NAME = "Chiko";
const TRIGGER_REGEX = /@chiko\b/i;
const APP_URL = "https://pni-qms.my.id";
const WORKSPACE_ID = Deno.env.get("SUPABASE_WORKSPACE_ID") || "pni-main";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

interface IncomingWa {
  provider: "waha" | "fonnte" | "wablas" | "generic";
  target: string; // group id or phone number to reply to
  sender: string; // individual sender
  senderName: string;
  message: string;
  isGroup: boolean;
  session?: string;
  ignoreReason?: string;
}

function parseIncomingPayload(body: Record<string, unknown>): IncomingWa {
  // WAHA Core payload shape: { event, session, payload: { from, body, fromMe, participant, _data: { notifyName } } }
  if (body.payload && typeof body.payload === "object" && ("event" in body || "session" in body)) {
    const ev = String(body.event || "");
    const p = body.payload as Record<string, unknown>;
    const from = String(p.from || p.chatId || "").trim();
    const dataObj = (p._data && typeof p._data === "object") ? p._data as Record<string, unknown> : {};
    let ignoreReason: string | undefined;
    if (ev && ev !== "message") ignoreReason = `event_${ev}`;
    else if (p.fromMe === true) ignoreReason = "from_me";
    return {
      provider: "waha",
      target: from,
      sender: String(p.participant || p.author || from).trim(),
      senderName: String(dataObj.notifyName || p.notifyName || p.pushName || "rekan tim").trim(),
      message: String(p.body || p.text || "").trim(),
      isGroup: from.includes("@g.us"),
      session: String(body.session || "default").trim(),
      ignoreReason,
    };
  }

  // Wablas payload shape: { phone, message, pushName, sender, group_id, isGroup }
  const isWablas = "isGroup" in body || "group_id" in body || "pushName" in body;
  if (isWablas) {
    const groupId = String(body.group_id || "").trim();
    const isGroup = Boolean(body.isGroup) || groupId.includes("@g.us");
    return {
      provider: "wablas",
      target: isGroup ? (groupId || String(body.phone || "").trim()) : String(body.phone || body.sender || "").trim(),
      sender: String(body.sender || body.phone || "").trim(),
      senderName: String(body.pushName || body.name || "rekan tim").trim(),
      message: String(body.message || "").trim(),
      isGroup,
    };
  }

  // Fonnte payload shape: { device, sender, message, member, name, inboxid }
  const sender = String(body.sender || body.target || body.from || "").trim();
  const isGroup = sender.includes("@g.us") || Boolean(body.member);
  return {
    provider: "fonnte",
    target: sender,
    sender: String(body.member || sender).trim(),
    senderName: String(body.name || body.pushName || "rekan tim").trim(),
    message: String(body.message || body.text || "").trim(),
    isGroup,
  };
}

function getKeywords(question: string): string[] {
  const stop = new Set([
    "yang", "dan", "ini", "itu", "ada", "apa", "cek", "tolong", "dong", "ya",
    "minta", "data", "status", "bisa", "cari", "buat", "untuk", "dari", "ke",
    "di", "nya", "chiko", "dokumen", "info", "tampilkan", "lihat", "siapa",
  ]);
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\-_/\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w))
    .slice(0, 6);
}

function pickMatches(arr: unknown, keywords: string[], limit = 5): unknown[] {
  if (!Array.isArray(arr) || !arr.length) return [];
  if (!keywords.length) return arr.slice(-limit);
  const scored = arr
    .map((item) => {
      const hay = JSON.stringify(item || {}).toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (hay.includes(kw)) score++;
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
  return scored.length ? scored : arr.slice(-Math.min(3, limit));
}

function compactItem(item: unknown): string {
  const s = JSON.stringify(item || {});
  return s.length > 420 ? s.slice(0, 420) + "..." : s;
}

async function buildLiveQmsContext(question: string): Promise<string> {
  const sbUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!sbUrl || !serviceKey) {
    return "Data cloud Supabase belum tersedia di environment Edge Function.";
  }

  const supabase = createClient(sbUrl, serviceKey, { auth: { persistSession: false } });
  const kws = getKeywords(question);

  const [stateRes, memoRes, defectRes] = await Promise.all([
    supabase.from("qc_hub_state").select("data,updated_at,updated_by").eq("id", WORKSPACE_ID).maybeSingle(),
    supabase.from("qms_sample_memos").select("memo_no,spk_no,customer,item,priority,status,target_date").order("updated_at", { ascending: false }).limit(25),
    supabase.from("qms_defect_attachments").select("lot_no,defect_type,severity,notes,created_at").order("created_at", { ascending: false }).limit(15),
  ]);

  const st = (stateRes.data?.data && typeof stateRes.data.data === "object")
    ? stateRes.data.data as Record<string, unknown>
    : {};

  const reqs = Array.isArray(st.requestsList) ? st.requestsList : [];
  const holds = Array.isArray(st.holdList) ? st.holdList : [];
  const ncrs = Array.isArray(st.ncrList) ? st.ncrList : [];
  const cpars = Array.isArray(st.cparList) ? st.cparList : [];
  const colors = Array.isArray(st.colorStandards) ? st.colorStandards : [];
  const tdsList = Array.isArray(st.tdsList) ? st.tdsList : [];
  const coaList = Array.isArray(st.coaList) ? st.coaList : [];
  const msdsList = Array.isArray(st.msdsList) ? st.msdsList : [];
  const returns = Array.isArray(st.returnsList) ? st.returnsList : [];
  const procLogs = Array.isArray(st.processLogs) ? st.processLogs : [];

  const passLogs = procLogs.filter((l) => String((l as Record<string, unknown>)?.overall || "").toUpperCase() === "PASS").length;
  const passRate = procLogs.length ? `${((passLogs / procLogs.length) * 100).toFixed(1)}%` : "-";
  const urgentReqs = reqs.filter((r) => String((r as Record<string, unknown>)?.priority || "").toLowerCase().includes("urgent"));

  const sections: string[] = [
    `RINGKASAN LIVE PNI-QMS (update: ${stateRes.data?.updated_at || "-"} oleh ${stateRes.data?.updated_by || "-"}):`,
    `- Aplikasi: ${APP_URL}`,
    `- QC Process Logs: ${procLogs.length} (Pass Rate: ${passRate})`,
    `- Memo Permintaan Sampel: ${reqs.length} (Urgent: ${urgentReqs.length})`,
    `- Hold: ${holds.length} | NCR: ${ncrs.length} | Return/RMA: ${returns.length} | CPAR: ${cpars.length}`,
    `- Dokumen: TDS ${tdsList.length} | COA ${coaList.length} | MSDS ${msdsList.length} | Standar Warna ${colors.length}`,
  ];

  const addMatches = (label: string, items: unknown[]) => {
    if (!items.length) return;
    sections.push(`\n${label}:`);
    for (const it of items) sections.push(`- ${compactItem(it)}`);
  };

  addMatches("MEMO SAMPEL TERKAIT", pickMatches(reqs, kws, 5));
  if (memoRes.data?.length) addMatches("TABEL CLOUD qms_sample_memos", pickMatches(memoRes.data, kws, 5));
  addMatches("TDS TERKAIT", pickMatches(tdsList, kws, 4));
  addMatches("COA TERKAIT", pickMatches(coaList, kws, 4));
  addMatches("MSDS TERKAIT", pickMatches(msdsList, kws, 4));
  addMatches("HOLD / NCR TERKAIT", pickMatches([...holds, ...ncrs], kws, 4));
  addMatches("CPAR TERKAIT", pickMatches(cpars, kws, 4));
  addMatches("RETURN / RMA TERKAIT", pickMatches(returns, kws, 4));
  addMatches("STANDAR WARNA TERKAIT", pickMatches(colors, kws, 4));
  if (defectRes.data?.length) addMatches("FOTO CACAT TERBARU", pickMatches(defectRes.data, kws, 4));

  return sections.join("\n").slice(0, 14000);
}

async function callGeminiQms(question: string, senderName: string, context: string): Promise<string> {
  const sbUrl = Deno.env.get("SUPABASE_URL") || "";
  const edgeUrl = `${sbUrl.replace(/\/+$/, "")}/functions/v1/gemini-qms`;
  const systemInstruction = [
    `Kamu adalah ${BOT_NAME}, asisten AI PNI-QMS PT Putra Naga Indotama yang aktif di grup WhatsApp internal tim QC & R&D.`,
    `Aturan gaya bicara WhatsApp:`,
    `- Selalu sebut namamu sendiri ("${BOT_NAME}" atau "aku, ${BOT_NAME}") secara natural.`,
    `- Gunakan bahasa Indonesia santai, akrab, ramah, dan sigap seperti rekan satu tim (hindari bahasa AI kaku seperti "Tentu! Berikut adalah...").`,
    `- Format rapi untuk WhatsApp: gunakan *tebal*, bullet singkat, dan jangan buat tabel lebar.`,
    `- Jawaban singkat & langsung ke inti (maksimal sekitar 12-15 baris).`,
    `- Jangan pernah mengarang data atau angka yang tidak ada di konteks live. Jika dokumen/PDF fisik tidak tersimpan di cloud, arahkan untuk membuka ${APP_URL}.`,
  ].join("\n");

  const prompt = `${context}\n\nPESAN DARI ${senderName} DI GRUP WHATSAPP:\n${question}`;

  const res = await fetch(edgeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      mascotName: BOT_NAME,
      systemInstruction,
      model: "gemini-3.5-flash-lite",
    }),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `gemini-qms HTTP ${res.status}`));
  }
  return String(data.text || "").trim() || `Waduh, aku (${BOT_NAME}) lagi belum nemu jawaban yang pas nih. Coba ulangi pertanyaannya lebih spesifik ya!`;
}

async function sendReplyToGateway(
  incoming: IncomingWa,
  replyText: string
): Promise<{ sent: boolean; provider: string; detail?: string }> {
  const wahaUrl = (Deno.env.get("WAHA_URL") || "").replace(/\/+$/, "");
  const wahaApiKey = Deno.env.get("WAHA_API_KEY") || "";
  const wahaSession = incoming.session || Deno.env.get("WAHA_SESSION") || "default";
  const fonnteToken = Deno.env.get("FONNTE_TOKEN") || "";
  const wablasToken = Deno.env.get("WABLAS_TOKEN") || "";
  const wablasDomain = (Deno.env.get("WABLAS_DOMAIN") || "https://pati.wablas.com").replace(/\/+$/, "");

  if (wahaUrl && (incoming.provider === "waha" || (!fonnteToken && !wablasToken))) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (wahaApiKey) headers["X-Api-Key"] = wahaApiKey;
    const r = await fetch(`${wahaUrl}/api/sendText`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        session: wahaSession,
        chatId: incoming.target,
        text: replyText,
      }),
    });
    const detail = await r.text().catch(() => "");
    return { sent: r.ok, provider: "waha", detail: detail.slice(0, 300) };
  }

  if (incoming.provider === "wablas" && wablasToken) {
    const r = await fetch(`${wablasDomain}/api/send-message`, {
      method: "POST",
      headers: { Authorization: wablasToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: incoming.target,
        message: replyText,
        isGroup: incoming.isGroup ? "true" : "false",
      }),
    });
    const detail = await r.text().catch(() => "");
    return { sent: r.ok, provider: "wablas", detail: detail.slice(0, 300) };
  }

  if (fonnteToken) {
    const form = new URLSearchParams();
    form.set("target", incoming.target);
    form.set("message", replyText);
    const r = await fetch("https://api.fonnte.com/send", {
      method: "POST",
      headers: { Authorization: fonnteToken },
      body: form,
    });
    const detail = await r.text().catch(() => "");
    return { sent: r.ok, provider: "fonnte", detail: detail.slice(0, 300) };
  }

  if (wablasToken) {
    const r = await fetch(`${wablasDomain}/api/send-message`, {
      method: "POST",
      headers: { Authorization: wablasToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: incoming.target,
        message: replyText,
        isGroup: incoming.isGroup ? "true" : "false",
      }),
    });
    const detail = await r.text().catch(() => "");
    return { sent: r.ok, provider: "wablas", detail: detail.slice(0, 300) };
  }

  return { sent: false, provider: "none", detail: "WAHA_URL / FONNTE_TOKEN / WABLAS_TOKEN belum diset di Supabase Secrets." };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const hasWaha = Boolean(Deno.env.get("WAHA_URL"));
  const hasFonnte = Boolean(Deno.env.get("FONNTE_TOKEN"));
  const hasWablas = Boolean(Deno.env.get("WABLAS_TOKEN"));
  const hasSecret = Boolean(Deno.env.get("WA_WEBHOOK_SECRET"));
  const allowedGroupsRaw = (Deno.env.get("WA_ALLOWED_GROUPS") || "").trim();

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "wa-qms-bot",
      version: 2,
      botName: BOT_NAME,
      trigger: "@Chiko",
      providersConfigured: { waha: hasWaha, fonnte: hasFonnte, wablas: hasWablas },
      webhookSecretEnabled: hasSecret,
      groupAllowlistEnabled: allowedGroupsRaw.length > 0,
      workspaceId: WORKSPACE_ID,
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Gunakan GET atau POST." }, 405);
  }

  // Optional webhook secret check
  const expectedSecret = Deno.env.get("WA_WEBHOOK_SECRET") || "";
  if (expectedSecret) {
    const url = new URL(req.url);
    const provided = url.searchParams.get("secret") || req.headers.get("x-webhook-secret") || "";
    if (provided !== expectedSecret) {
      return jsonResponse({ error: "Webhook secret tidak valid." }, 401);
    }
  }

  let body: Record<string, unknown>;
  try {
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const fd = await req.formData();
      body = Object.fromEntries(fd.entries());
    } else {
      body = await req.json();
    }
  } catch {
    return jsonResponse({ ok: false, error: "Payload tidak valid." }, 400);
  }

  const incoming = parseIncomingPayload(body);

  if (incoming.ignoreReason) {
    return jsonResponse({ ok: true, ignored: true, reason: incoming.ignoreReason });
  }

  // Ignore messages without @Chiko trigger
  if (!TRIGGER_REGEX.test(incoming.message)) {
    return jsonResponse({ ok: true, ignored: true, reason: "no_trigger" });
  }

  // Optional allowlist of WhatsApp Group IDs
  if (allowedGroupsRaw && incoming.isGroup) {
    const allowed = allowedGroupsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(incoming.target)) {
      return jsonResponse({ ok: true, ignored: true, reason: "group_not_allowed" });
    }
  }

  const cleanedQuestion = incoming.message.replace(/@chiko\b/gi, "").trim() || "Halo Chiko, sapa tim dong dan kasih ringkasan singkat PNI-QMS hari ini!";

  try {
    const context = await buildLiveQmsContext(cleanedQuestion);
    const reply = await callGeminiQms(cleanedQuestion, incoming.senderName, context);
    const sendResult = await sendReplyToGateway(incoming, reply);

    return jsonResponse({
      ok: true,
      botName: BOT_NAME,
      provider: sendResult.provider,
      sent: sendResult.sent,
      target: incoming.target,
      reply,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonResponse({ ok: false, error: msg }, 500);
  }
});
