/**
 * Inbound primary receive, lagwad, and dispatch slips.
 * A quote-reply to any message in the slip chain replaces that slip.
 */
import mongoose from "mongoose";
import AppError from "../utility/appError.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import WhatsAppPrimarySlip from "../models/whatsappPrimarySlip.model.js";
import WhatsAppStockLog from "../models/whatsappStockLog.model.js";
import { allowedGroupJids, sendWhatsAppText } from "./whatsapp/transport.js";
import { looksLikePrimarySlip, parsePrimarySlip, plantsPerPerson } from "./primaryWhatsappSlipParser.service.js";
import { writeStockLog } from "./whatsappStockLog.service.js";
import {
  applyPrimarySlip,
  assertPrimarySlipApplicable,
  assertPrimarySlipReversible,
  resolvePrimaryBatch,
  reversePrimarySlip,
  slipSnapshot,
} from "./whatsappPrimaryLedger.service.js";
import { istToday } from "../utility/primaryLedgerMath.js";

const ACTIONS = {
  receive: "primary_receive",
  lagwad: "primary_lagwad",
  dispatch: "primary_dispatch",
};

function loadGroupJids() {
  return String(process.env.WHATSAPP_LOAD_GROUP_JIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function isPersonalChat(jid) {
  return /@(s\.whatsapp\.net|c\.us|lid)$/i.test(String(jid || ""));
}

function isPrimarySource(jid) {
  const chat = String(jid || "");
  if (isPersonalChat(chat)) return true;
  if (!chat.endsWith("@g.us")) return false;
  return allowedGroupJids().includes(chat) || loadGroupJids().includes(chat);
}

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) seenMessageIds.delete(seenMessageIds.values().next().value);
}

function messageIdOf(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

function istYmd(when = new Date()) {
  const date = when instanceof Date && !Number.isNaN(when.getTime()) ? when : new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function istDate() {
  return istYmd(istToday());
}

/** Slip date if written. Otherwise the WhatsApp posted date in India. */
function slipDate(parsedDate, msg) {
  if (parsedDate) return parsedDate;
  return istYmd(msg?.timestamp instanceof Date ? msg.timestamp : new Date());
}

function fmt(n) {
  return Math.floor(Number(n) || 0).toLocaleString("en-IN");
}

function entryIdOf(kind, line) {
  if (kind === "receive") return String(line.labOutwardId || "");
  if (kind === "lagwad") return String(line.sowId || "");
  return String(line.primaryOutwardId || "");
}

function lineQty(kind, line) {
  return kind === "receive" ? Math.floor(Number(line.bottles) || 0) : Math.floor(Number(line.plants) || 0);
}

function labelFor(slip, line) {
  return [slip.shed || "Primary", slip.batchNumber, line.size, slip.supervisorName].filter(Boolean).join(" · ");
}

function confirmText(slip) {
  const title = { receive: "प्राथमिक रिसीव", lagwad: "प्राथमिक लागवड", dispatch: "प्राथमिक डिस्पॅच" }[slip.kind];
  const sizes = (slip.lines || [])
    .map((line) =>
      slip.kind === "receive" ? `${line.size} बॉटल ${fmt(line.bottles)}` : `${line.size} ${fmt(line.plants)}`
    )
    .join(" · ");
  return [
    `✅ *${title}*`,
    [slip.shed, slip.batchNumber].filter(Boolean).join(" · "),
    sizes,
    slip.kind === "lagwad" || slip.kind === "receive"
      ? `बॉटल ट्रे ${fmt(slip.trays || (slip.totalBottles || 0) / 30)}/${fmt(slip.totalBottles)}`
      : "",
    slip.kind === "lagwad" ? `लेडीज ${fmt(slip.laboursLadies)}` : "",
    slip.supervisorName,
  ]
    .filter(Boolean)
    .join("\n");
}

function totalsPhrase(slip) {
  if (slip.kind === "receive") return `बॉटल ${fmt(slip.totalBottles)}`;
  return `रोप ${fmt(slip.totalPlants)}`;
}

async function replyChat(msg, text) {
  const jid = msg.chatJid || msg.from;
  const body = String(text || "").trim();
  if (!body || !jid) return "";
  try {
    if (typeof msg.reply === "function") {
      const sent = await msg.reply(body);
      return sent?.messageId || "";
    }
  } catch {
    /* fall through */
  }
  const sent = await sendWhatsAppText(jid, body);
  return sent?.messageId || "";
}

async function findSlip(msg) {
  const quotedId = String(msg.quotedId || "").trim();
  if (quotedId) {
    const byId = await WhatsAppPrimarySlip.findOne({ messageIds: quotedId });
    if (byId) return byId;
  }
  const quotedBody = String(msg.quotedBody || "").trim();
  if (!quotedBody) return null;
  return WhatsAppPrimarySlip.findOne({ "rawMessages.body": quotedBody }).sort({ updatedAt: -1 });
}

async function remember(slip, msgId, body) {
  if (msgId && !slip.messageIds.includes(msgId)) slip.messageIds.push(msgId);
  if (body) {
    slip.rawMessages.push({ whatsappMessageId: msgId || "", body, at: new Date() });
  }
  await slip.save();
}

async function writeLines(slip) {
  for (const line of slip.lines || []) {
    const qty = lineQty(slip.kind, line);
    await writeStockLog({
      action: ACTIONS[slip.kind],
      qty,
      label: labelFor(slip, line),
      batchId: slip.batchId ? String(slip.batchId) : "",
      batchNumber: slip.batchNumber || "",
      shed: slip.shed || "",
      entryId: entryIdOf(slip.kind, line),
      kind: "primary",
      stockChange: slip.kind === "receive" ? qty : slip.kind === "lagwad" ? -Math.floor(Number(line.bottles) || 0) : 0,
      note: slip.supervisorName || "",
      sowingDate: slip.sowDate || "",
    });
  }
}

async function syncActivity(previous, next) {
  const oldLines = previous.lines || [];
  const newLines = next.lines || [];
  const used = new Set();
  for (const before of oldLines) {
    const oldId = entryIdOf(previous.kind, before);
    let after = null;
    for (let index = 0; index < newLines.length; index += 1) {
      if (used.has(index) || newLines[index].size !== before.size) continue;
      after = newLines[index];
      used.add(index);
      break;
    }
    const newId = after ? entryIdOf(next.kind, after) : "";
    const oldQty = lineQty(previous.kind, before);
    const newQty = after ? lineQty(next.kind, after) : 0;
    if (oldId) {
      if (after) {
        await WhatsAppStockLog.updateMany(
          { entryId: oldId, action: ACTIONS[previous.kind], kind: "primary" },
          {
            $set: {
              entryId: newId,
              qty: newQty,
              label: labelFor(next, after),
              stockChange:
                next.kind === "receive" ? newQty : next.kind === "lagwad" ? -Math.floor(Number(after.bottles) || 0) : 0,
              batchNumber: next.batchNumber || "",
              shed: next.shed || "",
            },
          }
        );
      } else {
        await WhatsAppStockLog.deleteMany({ entryId: oldId, action: ACTIONS[previous.kind], kind: "primary" });
      }
    }
    if (oldQty !== newQty) {
      await writeStockLog({
        action: "edit",
        qty: newQty,
        label: labelFor(next, after || before),
        batchId: next.batchId ? String(next.batchId) : "",
        batchNumber: next.batchNumber || "",
        shed: next.shed || "",
        entryId: newId,
        kind: "primary",
        stockChange: newQty - oldQty,
        note: `आधी ${fmt(oldQty)} आता ${fmt(newQty)}`,
        sowingDate: next.sowDate || "",
      });
    }
  }
  for (const [index, after] of newLines.entries()) {
    if (used.has(index)) continue;
    const qty = lineQty(next.kind, after);
    await writeStockLog({
      action: ACTIONS[next.kind],
      qty,
      label: labelFor(next, after),
      batchId: next.batchId ? String(next.batchId) : "",
      batchNumber: next.batchNumber || "",
      shed: next.shed || "",
      entryId: entryIdOf(next.kind, after),
      kind: "primary",
      stockChange: next.kind === "receive" ? qty : next.kind === "lagwad" ? -Math.floor(Number(after.bottles) || 0) : 0,
      note: next.supervisorName || "",
      sowingDate: next.sowDate || "",
    });
  }
}

function parsedFromSlip(slip) {
  return {
    ok: true,
    kind: slip.kind,
    shed: slip.shed || "",
    batchNumber: slip.batchNumber || "",
    date: slip.sowDate || istDate(),
    laboursLadies: Math.floor(Number(slip.laboursLadies) || 0),
    laboursGents: Math.floor(Number(slip.laboursGents) || 0),
    supervisorName: slip.supervisorName || "",
    totalPlants: Math.floor(Number(slip.totalPlants) || 0),
    totalBottles: Math.floor(Number(slip.totalBottles) || 0),
    trays: Math.floor(Number(slip.trays) || 0),
    plantsPerPerson: Math.floor(Number(slip.plantsPerPerson) || 0),
    lines: (slip.lines || []).map((line) => ({
      size: line.size,
      plants: Math.floor(Number(line.plants) || 0),
      bottles: Math.floor(Number(line.bottles) || 0),
    })),
  };
}

function waitingText(parsed) {
  const title = { receive: "प्राथमिक रिसीव", lagwad: "प्राथमिक लागवड", dispatch: "प्राथमिक डिस्पॅच" }[parsed.kind];
  const sizes = (parsed.lines || [])
    .map((line) =>
      parsed.kind === "receive" ? `${line.size} बॉटल ${fmt(line.bottles)}` : `${line.size} ${fmt(line.plants)}`
    )
    .join(" · ");
  const bottleTray =
    parsed.kind === "dispatch"
      ? ""
      : `बॉटल ट्रे ${fmt(parsed.trays || (parsed.totalBottles || 0) / 30)}/${fmt(parsed.totalBottles)}`;
  const perPerson =
    parsed.kind === "lagwad" && parsed.plantsPerPerson
      ? `प्रति व्यक्ती ${fmt(parsed.plantsPerPerson)}`
      : "";
  return [`⏳ *${title}*`, "पॅनेलमध्ये स्वीकारा", parsed.date, [parsed.shed, parsed.batchNumber].filter(Boolean).join(" · "), sizes, bottleTray, perPerson]
    .filter(Boolean)
    .join("\n");
}

export async function listPendingPrimarySlips() {
  return WhatsAppPrimarySlip.find({ status: "pending" }).sort({ createdAt: 1 }).lean();
}

function whole(value, fallback) {
  if (value == null || value === "") return fallback;
  const n = Math.floor(Number(String(value).replace(/,/g, "")));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function shedLabel(value, fallback) {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback || "";
  const numbered = raw.match(/^(?:primary\s*)?(\d+)$/i);
  if (numbered) return `Primary ${parseInt(numbered[1], 10)}`;
  return raw;
}

async function batchForAccept(slip, overrides) {
  if (overrides.batchId && mongoose.isValidObjectId(String(overrides.batchId))) {
    const byId = await DispatchBatch.findOne({ _id: overrides.batchId, isActive: { $ne: false } })
      .select("_id batchNumber")
      .lean();
    if (!byId) throw new AppError("Batch not found", 400);
    return byId;
  }
  if (overrides.batchNumber) {
    const byNumber = await resolvePrimaryBatch(overrides.batchNumber);
    if (!byNumber) throw new AppError("Batch not found", 400);
    return byNumber;
  }
  if (slip.batchId) {
    const current = await DispatchBatch.findById(slip.batchId).select("_id batchNumber").lean();
    if (current) return current;
  }
  throw new AppError("Batch not found", 400);
}

function linesForAccept(parsed, overrides) {
  const incoming = Array.isArray(overrides.lines) ? overrides.lines : null;
  if (!incoming) return parsed.lines;
  const bySize = new Map(
    incoming.map((line) => [String(line?.size || "").trim().toUpperCase(), line])
  );
  const next = parsed.lines.map((line) => {
    const edit = bySize.get(line.size);
    if (!edit) return line;
    return {
      ...line,
      plants: whole(edit.plants, line.plants),
      bottles: whole(edit.bottles, line.bottles),
    };
  });
  const kept = next.filter((line) => (parsed.kind === "receive" ? line.bottles > 0 : line.plants > 0));
  if (!kept.length) throw new AppError("Enter a quantity", 400);
  return kept;
}

export async function acceptPrimaryWhatsappSlip(slipId, overrides = {}) {
  const slip = await WhatsAppPrimarySlip.findById(slipId);
  if (!slip || slip.status !== "pending") throw new AppError("That slip is not waiting", 400);
  const batch = await batchForAccept(slip, overrides);
  const parsed = parsedFromSlip(slip);
  parsed.shed = shedLabel(overrides.shed, parsed.shed);
  if (overrides.laboursLadies != null && overrides.laboursLadies !== "") {
    parsed.laboursLadies = whole(overrides.laboursLadies, parsed.laboursLadies);
  }
  if (overrides.laboursGents != null && overrides.laboursGents !== "") {
    parsed.laboursGents = whole(overrides.laboursGents, parsed.laboursGents);
  }
  if (overrides.sowDate) {
    const day = String(overrides.sowDate).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) parsed.date = day;
  }
  parsed.lines = linesForAccept(parsed, overrides);
  parsed.totalPlants = parsed.lines.reduce((sum, line) => sum + line.plants, 0);
  parsed.totalBottles = parsed.lines.reduce((sum, line) => sum + line.bottles, 0);
  parsed.trays = parsed.totalBottles > 0 ? parsed.totalBottles / 30 : 0;
  parsed.plantsPerPerson = plantsPerPerson(parsed.totalPlants, parsed.laboursLadies, parsed.laboursGents);
  await assertPrimarySlipApplicable(parsed, batch._id, null);
  const lines = await applyPrimarySlip(parsed, batch._id);
  fillSlip(slip, parsed, batch, lines);
  slip.status = "accepted";
  await remember(slip, "", "");
  await writeLines(slip);
  return slip;
}

export async function rejectPrimaryWhatsappSlip(slipId) {
  const slip = await WhatsAppPrimarySlip.findOneAndUpdate(
    { _id: slipId, status: "pending" },
    { $set: { status: "rejected" } },
    { new: true }
  );
  if (!slip) throw new AppError("That slip is not waiting", 400);
  return slip;
}

function fillSlip(slip, parsed, batch, lines) {
  slip.kind = parsed.kind;
  slip.batchId = batch._id;
  slip.batchNumber = batch.batchNumber || parsed.batchNumber;
  slip.shed = parsed.shed || "";
  slip.supervisorName = parsed.supervisorName || "";
  slip.sowDate = parsed.date || istDate();
  slip.laboursLadies = parsed.laboursLadies || 0;
  slip.laboursGents = parsed.laboursGents || 0;
  slip.totalPlants = parsed.totalPlants || 0;
  slip.totalBottles = parsed.totalBottles || 0;
  slip.trays =
    parsed.trays != null && parsed.trays !== ""
      ? Number(parsed.trays) || 0
      : parsed.totalBottles
        ? parsed.totalBottles / 30
        : 0;
  slip.plantsPerPerson =
    parsed.plantsPerPerson != null && parsed.plantsPerPerson !== ""
      ? Number(parsed.plantsPerPerson) || 0
      : plantsPerPerson(parsed.totalPlants, parsed.laboursLadies, parsed.laboursGents);
  slip.lines = lines;
}

export async function handlePrimaryWhatsappInboundMessage(msg) {
  const from = String(msg?.chatJid || msg?.from || "").trim();
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (!isPrimarySource(from)) return { handled: false, reason: "source_not_allowed" };

  const text = String(msg.body || "").trim();
  const looks = looksLikePrimarySlip(text);
  if (!looks && !(msg.quotedId || msg.quotedBody)) return { handled: false, reason: "not_primary_slip" };

  const quotedSlip = msg.quotedId || msg.quotedBody ? await findSlip(msg) : null;
  if (!quotedSlip && !looks) return { handled: false, reason: "not_primary_slip" };

  const msgId = messageIdOf(msg);
  if (msgId && (seenMessageIds.has(msgId) || (await WhatsAppPrimarySlip.exists({ messageIds: msgId })))) {
    markSeen(msgId);
    return { handled: true, reason: "duplicate" };
  }
  if (msgId) markSeen(msgId);

  if (quotedSlip && !looksLikePrimarySlip(text)) {
    await replyChat(msg, "❌ पूर्ण संदेश पुन्हा पाठवा");
    return { handled: true, reason: "edit_needs_full_slip" };
  }

  const parsed = parsePrimarySlip(text);
  if (!parsed.ok) {
    await replyChat(msg, `❌ ${parsed.error}`);
    return { handled: true, reason: "parse_error" };
  }
  parsed.date = slipDate(parsed.date, msg);

  if (quotedSlip && quotedSlip.kind !== parsed.kind) {
    await replyChat(msg, "❌ हा प्रकार बदलता येत नाही");
    return { handled: true, reason: "kind_changed" };
  }

  const batch = await resolvePrimaryBatch(parsed.batchNumber);
  if (!batch) {
    await replyChat(msg, "❌ बॅच सापडला नाही");
    return { handled: true, reason: "batch_missing" };
  }

  if (!quotedSlip) {
    const slip = new WhatsAppPrimarySlip({ groupJid: from, status: "pending" });
    fillSlip(
      slip,
      parsed,
      batch,
      parsed.lines.map((line) => ({ size: line.size, plants: line.plants, bottles: line.bottles }))
    );
    await remember(slip, msgId, text);
    const replyId = await replyChat(msg, waitingText(parsed));
    if (replyId) await remember(slip, replyId, "");
    return { handled: true, slipId: slip._id, pending: true };
  }

  if (quotedSlip.status === "pending") {
    fillSlip(
      quotedSlip,
      parsed,
      batch,
      parsed.lines.map((line) => ({ size: line.size, plants: line.plants, bottles: line.bottles }))
    );
    await remember(quotedSlip, msgId, text);
    const replyId = await replyChat(msg, waitingText(parsed));
    if (replyId) await remember(quotedSlip, replyId, "");
    return { handled: true, slipId: quotedSlip._id, pending: true };
  }

  if (quotedSlip.status === "rejected") {
    await replyChat(msg, "❌ हा संदेश नाकारला आहे");
    return { handled: true, reason: "rejected" };
  }

  const previous = slipSnapshot(quotedSlip);
  try {
    await assertPrimarySlipReversible(quotedSlip);
    await assertPrimarySlipApplicable(parsed, batch._id, previous);
    await reversePrimarySlip(quotedSlip);
    let lines;
    try {
      lines = await applyPrimarySlip(parsed, batch._id);
    } catch (applyErr) {
      try {
        const restored = await applyPrimarySlip(
          { ...previous, date: previous.sowDate, lines: previous.lines },
          previous.batchId
        );
        fillSlip(
          quotedSlip,
          { ...previous, date: previous.sowDate },
          { _id: previous.batchId, batchNumber: previous.batchNumber },
          restored
        );
        await quotedSlip.save();
        await syncActivity(previous, slipSnapshot(quotedSlip));
      } catch (restoreErr) {
        console.error("[PrimaryWhatsApp] restore failed", restoreErr?.message || restoreErr);
      }
      throw applyErr;
    }
    fillSlip(quotedSlip, parsed, batch, lines);
    await remember(quotedSlip, msgId, text);
    await syncActivity(previous, slipSnapshot(quotedSlip));
    const replyId = await replyChat(
      msg,
      `✅ *बदलले*\nआधी ${totalsPhrase(previous)}\nआता ${totalsPhrase(quotedSlip)}\n${confirmText(quotedSlip)}`
    );
    if (replyId) await remember(quotedSlip, replyId, "");
    return { handled: true, slipId: quotedSlip._id, edited: true };
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || "Could not edit"}`);
    return { handled: true, reason: "edit_failed" };
  }
}
