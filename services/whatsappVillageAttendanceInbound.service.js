/**
 * Inbound WhatsApp village-wise Gad attendance handler.
 */
import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import {
  looksLikeVillageAttendanceMessage,
  parseVillageAttendanceMessage,
} from "./villageAttendanceParser.service.js";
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

export async function handleVillageAttendanceInboundMessage(msg) {
  const from = String(msg?.chatJid || msg?.from || "").trim();
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (!allowedGroupJids().includes(from)) return { handled: false, reason: "source_not_allowed" };

  const text = String(msg.body || "").trim();
  if (!looksLikeVillageAttendanceMessage(text)) return { handled: false, reason: "not_attendance" };

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId) {
    const exists = await GadVillageAttendance.exists({ whatsappMessageId: msgId });
    if (exists) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db" };
    }
  }
  markSeen(msgId);

  const parsed = parseVillageAttendanceMessage(text);
  const date = parsed.date || new Date().toISOString().slice(0, 10);

  const doc = await GadVillageAttendance.create({
    status: "pending",
    date,
    section: parsed.section || "secondary",
    gadName: parsed.gadName || "",
    villages: parsed.villages,
    totalLadies: parsed.totalLadies,
    totalGents: parsed.totalGents,
    totalWorkers: parsed.totalWorkers,
    whatsappMessageId: msgId || undefined,
    groupJid: from,
    senderPhone: msg._data?.notifyName || "",
    rawMessage: text,
  });

  console.log(
    `[VillageAttendanceInbound] saved pending id=${doc._id} villages=${parsed.villages.length} total=${parsed.totalWorkers}`
  );

  const summary = [
    `👷 *Gad Village Attendance — Pending Approval*`,
    `Date: ${date}${parsed.gadName ? ` | Gad: ${parsed.gadName}` : ""}`,
    `Villages: ${parsed.villages.map((v) => `${v.villageName} (${v.count})`).join(", ")}`,
    `Ladies: ${parsed.totalLadies} | Gents: ${parsed.totalGents} | Total: ${parsed.totalWorkers}`,
    `Open ERP to review & approve.`,
  ].join("\n");
  await alertAdmins(summary, { tag: "whatsapp-village-attendance" }).catch(() => {});

  return { handled: true, pendingId: doc._id };
}
