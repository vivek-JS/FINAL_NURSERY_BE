/**
 * Inbound WhatsApp sowing-slip handler.
 * Listens for Marathi/English sowing slips in the configured sowing group.
 * One message may hold several slips (one per "दिनांक" header); each becomes
 * its own WhatsAppSowingPending record with per-line matches against open
 * issued SowingRequests. Admins get one summary alert and approve in ERP.
 */

import PlantCms from "../models/plantCms.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import WhatsAppSowingPending from "../models/whatsappSowingPending.model.js";
import { alertAdmins } from "./whatsappAlertService.js";
import { looksLikeSowingSlipMessage } from "./sowingWhatsappSlipParser.service.js";
import { parseSowingSlipBlocksWithCatalog } from "./sowingWhatsappSlipBlocks.service.js";

const DEFAULT_TRAY_SIZE = 104;
const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 500) {
    const first = seenMessageIds.values().next().value;
    if (first) seenMessageIds.delete(first);
  }
}

function isEnabled() {
  if (process.env.WHATSAPP_SOWING_INBOUND_ENABLED === "false") return false;
  return process.env.WHATSAPP_ALERTS_ENABLED === "true";
}

function allowedGroupJids() {
  return [
    process.env.WHATSAPP_SOWING_GROUP_JID,
    process.env.WHATSAPP_ALLOWED_GROUP_JIDS,
    process.env.WHATSAPP_LOAD_GROUP_JIDS,
  ]
    .flatMap((value) => String(value || "").split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Sowing slips are accepted from personal chats, the sowing group, and the other allowlisted groups. */
export function isAllowedSource(msg) {
  const ids = [msg?.chatJid, msg?.from].map((value) => String(value || "").trim()).filter(Boolean);
  if (!ids.length) return false;
  const groupId = ids.find((id) => id.endsWith("@g.us"));
  if (groupId) return allowedGroupJids().includes(groupId);
  return true;
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

/** Match one parsed line against open issued SowingRequests. */
async function matchItem(item) {
  if (!item.plantId || !item.subtypeId) {
    return { matchStatus: "unmatched", matchNote: "Variety not found in PlantCms" };
  }
  const openReq = await SowingRequest.findOne({
    plantId: item.plantId,
    subtypeId: item.subtypeId,
    status: "issued",
    sowingCompleted: { $ne: true },
  })
    .sort({ createdAt: 1 })
    .lean();
  if (!openReq) {
    return { matchStatus: "unmatched", matchNote: "No open SowingRequest found" };
  }
  const requestNumber = openReq.requestNumber || String(openReq._id).slice(-6);
  return {
    matchStatus: "matched",
    matchedRequestId: openReq._id,
    matchedRequestNumber: requestNumber,
    matchNote: `Matched ${requestNumber}`,
  };
}

async function buildSlipItems(parsed, shedName) {
  const items = [];
  for (const item of parsed.items) {
    const match = await matchItem(item);
    items.push({
      rawLine: item.rawLine || "",
      rawCrop: item.rawCrop || "",
      rawVariety: item.rawVariety || "",
      plantId: item.plantId || null,
      plantName: item.plantName || item.rawCrop || "",
      subtypeId: item.subtypeId || null,
      subtypeName: item.subtypeName || item.rawVariety || "",
      plantReadyDays: item.plantReadyDays || null,
      plantsSowed: item.plantsSowed || 0,
      packetsUsed: item.packetsUsed ?? 0,
      traySize: DEFAULT_TRAY_SIZE,
      shedName,
      matchedRequestId: match.matchedRequestId || null,
      matchedRequestNumber: match.matchedRequestNumber || "",
      matchStatus: match.matchStatus,
      matchNote: match.matchNote,
    });
  }
  return items;
}

function buildSlipSection({ parsed, items, shedName }) {
  const matched = items.filter((it) => it.matchStatus === "matched");
  const unmatched = items.filter((it) => it.matchStatus !== "matched");
  const lines = [`📅 *${parsed.sowDate || "—"}* · Shed: *${shedName}*`];

  const meta = [];
  if (parsed.laboursLadies || parsed.laboursGents) {
    meta.push(`Ladies: ${parsed.laboursLadies || 0} | Gents: ${parsed.laboursGents || 0}`);
  }
  if (parsed.machineStartTime || parsed.machineEndTime) {
    meta.push(`Time: ${parsed.machineStartTime || "—"} – ${parsed.machineEndTime || "—"}`);
  }
  if (meta.length) lines.push(meta.join(" · "));

  for (const r of matched) {
    const pkt = r.packetsUsed != null ? ` (${r.packetsUsed} pkt)` : "";
    lines.push(`  ✅ ${r.plantName} / ${r.subtypeName}: *${fmt(r.plantsSowed)}*${pkt} — Req #${r.matchedRequestNumber}`);
  }
  for (const f of unmatched) {
    const pkt = f.packetsUsed != null ? ` (${f.packetsUsed} pkt)` : "";
    lines.push(`  🚩 ${f.plantName} / ${f.subtypeName}: ${fmt(f.plantsSowed)}${pkt} — _${f.matchNote}_`);
  }
  lines.push(`  📊 Total: ${fmt(parsed.calculatedTotal)} plants`);
  if (parsed.reportedTotal && parsed.reportedTotal !== parsed.calculatedTotal) {
    lines.push(
      `  ⚠️ Message said ${fmt(parsed.reportedTotal)}, lines add up to ${fmt(parsed.calculatedTotal)}`
    );
  }
  return lines.join("\n");
}

function buildAdminPendingSummary(sections, totalSlips) {
  const title = `🌱 *${totalSlips} Sowing Slip${totalSlips > 1 ? "s" : ""} Pending Approval (WhatsApp)*`;
  return [title, "", sections.join("\n\n"), "", "👉 Open *Sowing Gap Analysis* in ERP to review, edit & approve."]
    .join("\n")
    .trim();
}

/**
 * @returns {Promise<{ handled: boolean, reason?: string, pendingIds?: string[], slips?: number }>}
 */
export async function handleSowingSlipInboundMessage(msg) {
  const from = String(msg?.from || "");
  const skip = (reason) => {
    const chat = String(msg?.chatJid || from || "");
    if (chat) console.log(`[SowingInbound] skip reason=${reason} from=${chat}`);
    return { handled: false, reason };
  };
  if (!isEnabled()) return skip("disabled");
  if (!msg || msg.fromMe || msg.isStatus) return skip("ignored");
  if (!isAllowedSource(msg)) return skip("source_not_allowed");

  const text = String(msg.body || "").trim();
  if (!looksLikeSowingSlipMessage(text)) {
    return skip("not_sowing_slip");
  }
  console.log(`[SowingInbound] slip received from=${from} chars=${text.length}`);

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) {
    return { handled: true, reason: "duplicate" };
  }
  if (msgId) {
    const escaped = msgId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exists = await WhatsAppSowingPending.exists({ whatsappMessageId: { $regex: `^${escaped}#` } });
    if (exists) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db" };
    }
  }
  markSeen(msgId);

  const shedName = String(process.env.WHATSAPP_SOWING_DEFAULT_SHED || "12 no").trim();
  const catalog = await PlantCms.find({ sowingAllowed: true })
    .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
    .lean();

  const slips = await parseSowingSlipBlocksWithCatalog(text, catalog);
  if (!slips.length) {
    return { handled: false, reason: "no_items" };
  }

  const pendingIds = [];
  const sections = [];
  for (let i = 0; i < slips.length; i += 1) {
    const parsed = slips[i];
    const sowDate = parsed.sowDate || new Date().toISOString().slice(0, 10);
    const items = await buildSlipItems(parsed, shedName);

    const doc = await WhatsAppSowingPending.create({
      status: "pending",
      whatsappMessageId: msgId ? `${msgId}#${i}` : undefined,
      groupJid: String(msg.chatJid || msg.from || ""),
      senderPhone: String(msg.senderPhone || msg.author || msg.participant || msg.from || "").replace(/\D/g, ""),
      rawMessage: text,
      sowDate,
      shedName,
      laboursLadies: parsed.laboursLadies || 0,
      laboursGents: parsed.laboursGents || 0,
      machineStartTime: parsed.machineStartTime || "",
      machineEndTime: parsed.machineEndTime || "",
      reportedTotal: parsed.reportedTotal || 0,
      calculatedTotal: parsed.calculatedTotal || 0,
      items,
    });
    pendingIds.push(String(doc._id));
    sections.push(buildSlipSection({ parsed: { ...parsed, sowDate }, items, shedName }));
  }

  await alertAdmins(buildAdminPendingSummary(sections, slips.length), "whatsapp pending sowing");

  return { handled: true, pendingIds, slips: slips.length };
}
