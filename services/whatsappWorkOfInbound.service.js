/**
 * Inbound WhatsApp daily work diary ("work of").
 * Saved for office review. Never creates a sowing or lagwad entry.
 */
import WhatsAppWorkOf from "../models/whatsappWorkOf.model.js";
import { looksLikeWorkOfMessage, parseWorkOfSlip } from "./workOfWhatsappSlipParser.service.js";
import { alertAdmins } from "./whatsappAlertService.js";

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function allowedGroupJids() {
  return [process.env.WHATSAPP_ALLOWED_GROUP_JIDS, process.env.WHATSAPP_SOWING_GROUP_JID]
    .join(",")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function todayIst() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export async function handleWorkOfInboundMessage(msg) {
  const from = String(msg?.chatJid || msg?.from || "").trim();
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (!allowedGroupJids().includes(from)) return { handled: false, reason: "source_not_allowed" };

  const text = String(msg.body || "").trim();
  if (!looksLikeWorkOfMessage(text)) return { handled: false, reason: "not_work_of" };

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId) {
    const exists = await WhatsAppWorkOf.exists({ whatsappMessageId: msgId });
    if (exists) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db" };
    }
  }
  markSeen(msgId);

  const parsed = parseWorkOfSlip(text);
  if (!parsed.tasks.length) return { handled: false, reason: "no_tasks" };

  const workDate = todayIst();
  const doc = await WhatsAppWorkOf.create({
    status: "pending",
    workDate,
    tasks: parsed.tasks,
    laboursLadies: parsed.laboursLadies || 0,
    laboursGents: parsed.laboursGents || 0,
    whatsappMessageId: msgId || undefined,
    groupJid: from,
    senderPhone: msg._data?.notifyName || "",
    rawMessage: text,
  });

  console.log(
    `[WorkOfInbound] saved pending id=${doc._id} tasks=${parsed.tasks.length} ladies=${parsed.laboursLadies} gents=${parsed.laboursGents}`
  );

  const lines = [
    `📋 *WhatsApp Work of — Pending*`,
    `Date: ${workDate} | Ladies: ${parsed.laboursLadies} | मुले: ${parsed.laboursGents}`,
    ...parsed.tasks.slice(0, 12).map((t) => `${t.index}) ${t.text}`),
    `This is the daily work diary. It is not sowing and not lagwad.`,
  ];
  await alertAdmins(lines.join("\n"), "whatsapp work of").catch(() => {});

  return { handled: true, pendingId: doc._id };
}
