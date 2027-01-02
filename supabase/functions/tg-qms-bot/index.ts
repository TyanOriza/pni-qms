import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_NAME = "Chiko";
const TRIGGER_REGEX = /@chiko\b|^\/(chiko|qms)\b/i;
const APP_URL = "https://pni-qms.my.id";
const WORKSPACE_ID = Deno.env.get("SUPABASE_WORKSPACE_ID") || "pni-main";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-telegram-bot-api-secret-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function getKeywords(question: string): string[] {
  const stop = new Set([
    "yang", "dan", "ini", "itu", "ada", "apa", "cek", "tolong", "dong", "ya",
    "minta", "data", "status", "bisa", "cari", "buat", "untuk", "dari", "ke",
    "di", "nya", "chiko", "qms", "dokumen", "info", "tampilkan", "lihat", "siapa",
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
    `Kamu adalah ${BOT_NAME}, asisten AI PNI-QMS PT Putra Naga Indotama yang aktif di grup Telegram internal tim QC & R&D.`,
    `Aturan gaya bicara Telegram:`,
    `- Selalu sebut namamu sendiri ("${BOT_NAME}" atau "aku, ${BOT_NAME}") secara natural.`,
    `- Gunakan bahasa Indonesia santai, akrab, ramah, dan sigap seperti rekan satu tim (hindari gaya AI kaku seperti "Tentu! Berikut adalah...").`,
    `- Format rapi, ringkas, pakai bullet singkat tanpa tabel lebar.`,
    `- Jawaban maksimal sekitar 12-15 baris dan langsung ke inti.`,
    `- Jangan pernah mengarang data/angka di luar konteks live. Jika file PDF fisik tidak ada di cloud, arahkan ke ${APP_URL}.`,
  ].join("\n");

  const prompt = `${context}\n\nPESAN DARI ${senderName} DI TELEGRAM:\n${question}`;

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
  return String(data.text || "").trim() || `Waduh, aku (${BOT_NAME}) lagi belum nemu jawaban yang pas nih. Coba tanya lebih spesifik ya!`;
}

async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  replyToMessageId?: number
): Promise<{ sent: boolean; detail?: string }> {
  const token = Deno.env.get("TG_BOT_TOKEN") || "";
  if (!token) {
    return { sent: false, detail: "TG_BOT_TOKEN belum diset di Supabase Secrets." };
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: text.slice(0, 4000),
    disable_web_page_preview: true,
  };
  if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;

  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const detail = await r.text().catch(() => "");
  return { sent: r.ok, detail: detail.slice(0, 300) };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const hasToken = Boolean(Deno.env.get("TG_BOT_TOKEN"));
  const hasSecret = Boolean(Deno.env.get("TG_WEBHOOK_SECRET"));
  const botUsername = (Deno.env.get("TG_BOT_USERNAME") || "").replace(/^@/, "").trim().toLowerCase();
  const allowedChatsRaw = (Deno.env.get("TG_ALLOWED_CHATS") || "").trim();

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "tg-qms-bot",
      botName: BOT_NAME,
      trigger: "@Chiko / /chiko / /qms (atau chat pribadi langsung)",
      hasToken,
      webhookSecretEnabled: hasSecret,
      chatAllowlistEnabled: allowedChatsRaw.length > 0,
      workspaceId: WORKSPACE_ID,
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Gunakan GET atau POST." }, 405);
  }

  const expectedSecret = Deno.env.get("TG_WEBHOOK_SECRET") || "";
  if (expectedSecret) {
    const provided = req.headers.get("x-telegram-bot-api-secret-token") || new URL(req.url).searchParams.get("secret") || "";
    if (provided !== expectedSecret) {
      return jsonResponse({ error: "Secret token tidak valid." }, 401);
    }
  }

  let update: Record<string, unknown>;
  try {
    update = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "JSON tidak valid." }, 400);
  }

  const msg = (update.message || update.edited_message) as Record<string, unknown> | undefined;
  if (!msg) return jsonResponse({ ok: true, ignored: true, reason: "no_message" });

  const from = (msg.from || {}) as Record<string, unknown>;
  if (from.is_bot) return jsonResponse({ ok: true, ignored: true, reason: "from_bot" });

  const chat = (msg.chat || {}) as Record<string, unknown>;
  const chatId = chat.id as number | string | undefined;
  const chatType = String(chat.type || "");
  const messageId = typeof msg.message_id === "number" ? msg.message_id : undefined;
  const rawText = String(msg.text || msg.caption || "").trim();
  const senderName = String(from.first_name || from.username || "rekan tim").trim();

  if (!chatId || !rawText) return jsonResponse({ ok: true, ignored: true, reason: "empty_text" });

  // Optional chat/group allowlist
  if (allowedChatsRaw) {
    const allowed = allowedChatsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(String(chatId))) {
      return jsonResponse({ ok: true, ignored: true, reason: "chat_not_allowed", chatId });
    }
  }

  // Friendly help commands
  if (/^\/(start|help)(@\w+)?$/i.test(rawText)) {
    const helpText = [
      `Halo ${senderName}! Aku ${BOT_NAME}, asisten AI PNI-QMS PT Putra Naga Indotama.`,
      ``,
      `Cara manggil aku di grup:`,
      `• @Chiko cek ringkasan hari ini`,
      `• @Chiko status memo REQ-2612-13`,
      `• @Chiko ada barang Hold / CPAR aktif?`,
      `• /chiko cari standar warna Arnott's`,
      ``,
      `Kalau chat pribadi langsung ke aku, nggak perlu pakai @Chiko lagi.`,
      `Web app: ${APP_URL}`,
    ].join("\n");
    const sendRes = await sendTelegramMessage(chatId, helpText, messageId);
    return jsonResponse({ ok: true, botName: BOT_NAME, sent: sendRes.sent, chatId, reply: helpText });
  }

  // Trigger check: private DM always answers; groups require @Chiko, /chiko, /qms, or @botUsername
  const isPrivate = chatType === "private";
  const mentionsBotUsername = botUsername ? rawText.toLowerCase().includes(`@${botUsername}`) : false;
  const isReplyToBot = Boolean((msg.reply_to_message as Record<string, unknown> | undefined)?.from &&
    ((msg.reply_to_message as Record<string, unknown>).from as Record<string, unknown>).is_bot);

  if (!isPrivate && !TRIGGER_REGEX.test(rawText) && !mentionsBotUsername && !isReplyToBot) {
    return jsonResponse({ ok: true, ignored: true, reason: "no_trigger" });
  }

  let cleaned = rawText
    .replace(/@chiko\b/gi, "")
    .replace(/^\/(chiko|qms)(@\w+)?\s*/i, "");
  if (botUsername) {
    cleaned = cleaned.replace(new RegExp(`@${botUsername}\\b`, "gi"), "");
  }
  cleaned = cleaned.trim() || "Halo Chiko, sapa tim dong dan kasih ringkasan singkat PNI-QMS hari ini!";

  try {
    const context = await buildLiveQmsContext(cleaned);
    const reply = await callGeminiQms(cleaned, senderName, context);
    const sendRes = await sendTelegramMessage(chatId, reply, messageId);
    return jsonResponse({
      ok: true,
      botName: BOT_NAME,
      chatId,
      sent: sendRes.sent,
      reply,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return jsonResponse({ ok: false, error: errMsg }, 500);
  }
});
