/**
 * WhatsApp inbound: hardening daily stats
 *   आज आलेले शेतकरी / यूट्यूब / फेसबुक / इंस्टा
 * Saved date-wise for the Ram Live dashboard.
 */
import WhatsAppHardeningDailyStats from "../models/whatsappHardeningDailyStats.model.js";
import { todayIstYmd } from "./farmerVisitSummary.service.js";
import {
  emptyHardeningDailyStats,
  isHardeningGroupSubject,
  looksLikeHardeningDailyStatsMessage,
  parseHardeningDailyStatsMessage,
} from "./hardeningDailyStatsParser.service.js";

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function phone10(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function envJids(...keys) {
  return keys
    .flatMap((key) => String(process.env[key] || "").split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

function hardeningGroupJids() {
  return envJids(
    "WHATSAPP_HARDENING_GROUP_JIDS",
    "WHATSAPP_LOAD_GROUP_JIDS",
    "WHATSAPP_ALLOWED_GROUP_JIDS",
    "WHATSAPP_ROPE_RETURN_GROUP_JID"
  );
}

async function groupSubjectOf(msg) {
  try {
    const chat = await msg.getChat?.();
    return String(chat?.subject || chat?.name || "").trim();
  } catch {
    return "";
  }
}

function isHardeningSource(chatJid, groupSubject) {
  const jid = String(chatJid || "").trim();
  if (!jid.endsWith("@g.us")) return true; // DM: distinctive stats sheet is enough
  if (isHardeningGroupSubject(groupSubject)) return true;
  const allowed = hardeningGroupJids();
  if (allowed.includes(jid)) return true;
  // Group name missing (metadata failed) — still accept a matching stats sheet
  // from a group the bot already decrypts.
  return !groupSubject;
}

function publicRow(row, reportDate) {
  if (!row) return emptyHardeningDailyStats(reportDate);
  return {
    reportDate: row.reportDate || reportDate,
    farmersArrived: row.farmersArrived ?? null,
    youtube: row.youtube ?? null,
    facebook: row.facebook ?? null,
    insta: row.insta ?? null,
    rawMessage: row.rawMessage || "",
    posted: true,
    updatedAt: row.updatedAt || null,
  };
}

export async function recordHardeningDailyStats({
  reportDate = todayIstYmd(),
  rawMessage = "",
  senderPhone10 = "",
  senderName = "",
  whatsappMessageId = "",
  groupJid = "",
  groupSubject = "",
  editedAt = null,
} = {}) {
  if (!looksLikeHardeningDailyStatsMessage(rawMessage)) {
    throw new Error("not a hardening daily stats message");
  }
  const parsed = parseHardeningDailyStatsMessage(rawMessage);
  const doc = await WhatsAppHardeningDailyStats.findOneAndUpdate(
    { reportDate },
    {
      $set: {
        reportDate,
        farmersArrived: parsed.farmersArrived,
        youtube: parsed.youtube,
        facebook: parsed.facebook,
        insta: parsed.insta,
        rawMessage: String(rawMessage || "").trim(),
        senderPhone10: phone10(senderPhone10),
        senderName: String(senderName || "").trim(),
        groupJid: groupJid || "",
        groupSubject: groupSubject || "",
        source: "whatsapp",
        ...(whatsappMessageId ? { whatsappMessageId } : {}),
        ...(editedAt ? { editedAt } : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  return { stats: publicRow(doc?.toObject?.() || doc, reportDate), parsed };
}

export async function getHardeningDailyStats({ reportDate = todayIstYmd() } = {}) {
  const row = await WhatsAppHardeningDailyStats.findOne({ reportDate }).lean();
  return publicRow(row, reportDate);
}

export async function handleHardeningDailyStatsInboundMessage(msg) {
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (process.env.WHATSAPP_HARDENING_DAILY_STATS_ENABLED === "false") {
    return { handled: false, reason: "disabled" };
  }

  const text = String(msg.body || "").trim();
  if (!looksLikeHardeningDailyStatsMessage(text)) {
    return { handled: false, reason: "not_daily_stats" };
  }

  const chatJid = String(msg.chatJid || msg.from || "").trim();
  const groupSubject = chatJid.endsWith("@g.us") ? await groupSubjectOf(msg) : "";
  if (!isHardeningSource(chatJid, groupSubject)) {
    return { handled: false, reason: "source_not_allowed" };
  }

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId) {
    const exists = await WhatsAppHardeningDailyStats.exists({ whatsappMessageId: msgId });
    if (exists) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db" };
    }
  }

  const reportDate = todayIstYmd(msg.timestamp instanceof Date ? msg.timestamp : new Date());
  const saved = await recordHardeningDailyStats({
    reportDate,
    rawMessage: text,
    senderPhone10: msg.senderPhone || msg.author || msg.from,
    senderName: msg._data?.notifyName || msg._data?.pushname || "",
    whatsappMessageId: msgId,
    groupJid: chatJid.endsWith("@g.us") ? chatJid : "",
    groupSubject,
  });
  if (msgId) markSeen(msgId);

  console.log(
    `[HardeningDailyStats] saved date=${reportDate} farmers=${saved.parsed.farmersArrived} yt=${saved.parsed.youtube} fb=${saved.parsed.facebook} insta=${saved.parsed.insta}`
  );
  return { handled: true, reason: "daily_stats_saved", stats: saved.stats };
}

/** Backfill from Baileys messaging-history.set (WHATSAPP_SYNC_HISTORY). */
export async function processHardeningDailyStatsHistoryMessages(messages = []) {
  const { getActiveSocket } = await import("./whatsapp/connection.js");
  const { toInboundMessage } = await import("./whatsapp/messageAdapter.js");
  const { sendWhatsAppText } = await import("./whatsapp/transport.js");
  const socket = getActiveSocket();
  let scanned = 0;
  let saved = 0;
  for (const raw of messages || []) {
    scanned += 1;
    try {
      const msg = await toInboundMessage(raw, { socket, sendText: sendWhatsAppText });
      const result = await handleHardeningDailyStatsInboundMessage(msg);
      if (result?.handled && result?.reason === "daily_stats_saved") saved += 1;
    } catch (err) {
      console.warn("[HardeningDailyStats] history row skip:", err?.message || err);
    }
  }
  if (saved) {
    console.log(`[HardeningDailyStats] History sync saved ${saved} / scanned ${scanned}`);
  }
  return { scanned, saved };
}

export async function handleHardeningDailyStatsMessageEdit({
  messageId,
  chatJid,
  newBody,
  editedAt,
} = {}) {
  const text = String(newBody || "").trim();
  if (!looksLikeHardeningDailyStatsMessage(text)) {
    return { handled: false, reason: "not_daily_stats" };
  }
  const existing = messageId
    ? await WhatsAppHardeningDailyStats.findOne({ whatsappMessageId: messageId })
    : null;
  const reportDate = existing?.reportDate || todayIstYmd(editedAt instanceof Date ? editedAt : new Date());
  const saved = await recordHardeningDailyStats({
    reportDate,
    rawMessage: text,
    senderPhone10: existing?.senderPhone10 || "",
    senderName: existing?.senderName || "",
    whatsappMessageId: messageId || existing?.whatsappMessageId || "",
    groupJid: chatJid || existing?.groupJid || "",
    groupSubject: existing?.groupSubject || "",
    editedAt: editedAt instanceof Date ? editedAt : new Date(),
  });
  console.log(`[HardeningDailyStats] edit saved date=${reportDate}`);
  return { handled: true, reason: "daily_stats_updated", stats: saved.stats };
}
