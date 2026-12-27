import mongoose from "mongoose";
import AppError from "../../utility/appError.js";
import WhatsAppUnlinkedShedLoad from "../../models/whatsappUnlinkedShedLoad.model.js";
import Order from "../../models/order.model.js";
import DispatchBatch from "../../models/dispatchBatch.model.js";
import PlantOutward from "../../models/plantOutward.model.js";
import { uploadVehicleLoadPhotoFiles } from "../vehicleLoadPhotos.service.js";
import { ensureInstantPickupDispatch } from "../instantPickupDispatch.service.js";
import {
  findDispatchActiveByIdOrTransport,
  pollyhouseMatchesFilter,
} from "../secondaryVehicleLoad.service.js";
import { batchNumbersMatch } from "../lagwadWhatsappSlipParser.service.js";
import { completeInstantOrderFromUnlinked } from "./unlinkedLoadComplete.js";
import { rbMixUsesKondhanaBucket } from "./logic.js";

function toQty(v) {
  return Math.max(0, Math.floor(Number(v) || 0));
}

function formatAvailableShedsHint(secondaryInward = []) {
  const byShed = new Map();
  for (const si of secondaryInward || []) {
    const qty = Math.max(0, Math.floor(Number(si?.availableQuantity) || 0));
    if (qty < 1) continue;
    const ph = String(si?.pollyhouse || "").trim() || "Unknown shed";
    byShed.set(ph, (byShed.get(ph) || 0) + qty);
  }
  if (!byShed.size) return "";
  const lines = [...byShed.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([ph, qty]) => `• ${ph} — ${qty.toLocaleString("en-IN")}`);
  return `\nAvailable sheds:\n${lines.join("\n")}`;
}

export async function validateBatchAndShedStock(batchNumber, shed) {
  const canonical = await validateBatchLinesStock([{ batchNumber, shed }]);
  return canonical[0] || String(batchNumber || "").trim();
}

/** Check every shed line with one batch catalog read and one stock read per batch. */
export async function validateBatchLinesStock(lines) {
  const rows = (lines || [])
    .map((line, index) => ({
      index,
      batchNumber: String(line?.batchNumber || "").trim(),
      shed: String(line?.shed || "").trim(),
    }))
    .filter((line) => line.batchNumber && !rbMixUsesKondhanaBucket(line.batchNumber, line.shed));
  if (!rows.length) return [];
  const batches = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber")
    .lean();
  const matchedRows = rows.map((row) => {
    const matched = batches.filter((batch) => batchNumbersMatch(batch.batchNumber, row.batchNumber));
    if (!matched.length) {
      const err = new AppError(`Batch not found: ${row.batchNumber}`, 400);
      err.lineIndex = row.index;
      throw err;
    }
    return { ...row, batch: matched[0] };
  });
  const batchIds = [...new Set(matchedRows.map((row) => String(row.batch._id)))];
  const outwards = await PlantOutward.find({ batchId: { $in: batchIds } })
    .select("batchId secondaryInward.pollyhouse secondaryInward.availableQuantity")
    .lean();
  const outwardByBatch = new Map(outwards.map((doc) => [String(doc.batchId), doc]));
  for (const row of matchedRows) {
    if (!row.shed) continue;
    const po = outwardByBatch.get(String(row.batch._id));
    const canonical = row.batch.batchNumber || row.batchNumber;
    const hasStock = (po?.secondaryInward || []).some(
      (si) =>
        (Number(si.availableQuantity) || 0) > 0 &&
        pollyhouseMatchesFilter(si.pollyhouse, row.shed)
    );
    if (!hasStock) {
      const hint = formatAvailableShedsHint(po?.secondaryInward);
      const err = new AppError(`No available shed stock for batch ${canonical} at ${row.shed}${hint}`, 400);
      err.lineIndex = row.index;
      throw err;
    }
  }
  return matchedRows.map((row) => row.batch.batchNumber || row.batchNumber);
}

/**
 * Save a no-D WhatsApp load line (no stock move).
 */
export async function createUnlinkedShedLoadFromWhatsapp({
  line,
  rawMessage,
  chatJid,
  senderPhone,
  whatsappMessageId,
  photoBuffer,
}) {
  const qty = toQty(line?.qty);
  const picks = Array.isArray(line?.picks) ? line.picks : [];
  const plantsFromPicks = picks.reduce((s, p) => s + toQty(p?.qty), 0);
  if (qty < 1 && plantsFromPicks < 1 && !line?.batchNumber && !picks.length) {
    throw new AppError("Unlinked load needs a plant quantity", 400);
  }
  const validatedBatch = await validateBatchAndShedStock(line?.batchNumber, line?.shed);
  let photoUrls = [];
  if (Buffer.isBuffer(photoBuffer) && photoBuffer.length) {
    const uploaded = await uploadVehicleLoadPhotoFiles([
      { buffer: photoBuffer, mimetype: "image/jpeg", originalname: "unlinked-load.jpg" },
    ]);
    photoUrls = uploaded.map((p) => p.url).filter(Boolean);
  }
  const sowingDate =
    picks.find((p) => p?.kind === "date" && p.dateIso)?.dateIso ||
    String(line?.dateIso || "").trim() ||
    "";
  const doc = await WhatsAppUnlinkedShedLoad.create({
    status: "unlinked",
    shed: String(line?.shed || "").trim(),
    batchNumber: validatedBatch || String(line?.batchNumber || "").trim(),
    sowingDate,
    plant: String(line?.plant || "").trim(),
    variety: String(line?.variety || "").trim(),
    qty: qty || plantsFromPicks,
    photoUrls,
    rawMessage: String(rawMessage || "").trim(),
    chatJid: String(chatJid || "").trim(),
    senderPhone: String(senderPhone || "").trim(),
    whatsappMessageId: String(whatsappMessageId || "").trim() || undefined,
    parsedLine: line || null,
  });
  return doc;
}

/** Short WhatsApp ack after `E …` temp shed line is stored. */
export function formatUnlinkedShedLoadSaveReply(saved, { fallbackText = "" } = {}) {
  const rows = (Array.isArray(saved) ? saved : [saved]).filter(Boolean);
  const first = rows[0];
  if (!first) return "✅ सेव्ह झाले";
  const label = [first.shed, first.batchNumber || first.sowingDate, first.plant, first.variety]
    .filter(Boolean)
    .join(" ");
  const qty = Math.max(0, Math.floor(Number(first.qty) || 0));
  const lines = ["✅ सेव्ह झाले", label || String(fallbackText || "").trim()];
  if (qty > 0) lines.push(`${qty.toLocaleString("en-IN")} रोपे`);
  if (rows.length > 1) lines.push(`(+${rows.length - 1} अधिक लाईन)`);
  return lines.filter(Boolean).join("\n");
}

export async function listUnlinkedShedLoads({
  status = "unlinked",
  plant = "",
  limit = 50,
  skip = 0,
} = {}) {
  const filter = {};
  if (status && status !== "all") filter.status = status;
  if (plant) {
    filter.plant = new RegExp(String(plant).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  }
  const lim = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
  const off = Math.max(0, Math.floor(Number(skip) || 0));
  const [rows, total] = await Promise.all([
    WhatsAppUnlinkedShedLoad.find(filter).sort({ createdAt: -1 }).skip(off).limit(lim).lean(),
    WhatsAppUnlinkedShedLoad.countDocuments(filter),
  ]);
  return { rows, total };
}

export async function getUnlinkedShedLoadById(id) {
  if (!mongoose.isValidObjectId(String(id))) throw new AppError("Invalid id", 400);
  const doc = await WhatsAppUnlinkedShedLoad.findById(id).lean();
  if (!doc) throw new AppError("Unlinked load not found", 404);
  return doc;
}

/**
 * Attach unlinked entry and/or manual shed/sowing load to an instant order, then complete.
 */
export async function linkUnlinkedLoadToInstantOrder({
  orderId,
  unlinkedLoadId = "",
  inwardSelections = [],
  sowBatchSelections = [],
  plantRowIndex = 0,
  performedBy,
}) {
  if (!mongoose.isValidObjectId(String(orderId))) throw new AppError("Invalid orderId", 400);
  const order = await Order.findById(orderId);
  if (!order) throw new AppError("Order not found", 404);

  let unlinked = null;
  if (unlinkedLoadId) {
    if (!mongoose.isValidObjectId(String(unlinkedLoadId))) {
      throw new AppError("Invalid unlinkedLoadId", 400);
    }
    unlinked = await WhatsAppUnlinkedShedLoad.findById(unlinkedLoadId);
    if (!unlinked) throw new AppError("Unlinked load not found", 404);
    if (unlinked.status !== "unlinked") {
      throw new AppError(`Unlinked load is already ${unlinked.status}`, 400);
    }
  }

  let dispatchDoc =
    (order.currentDispatchId &&
      (await findDispatchActiveByIdOrTransport(String(order.currentDispatchId)))) ||
    null;
  if (!dispatchDoc) {
    dispatchDoc = await ensureInstantPickupDispatch(order);
  }
  if (!dispatchDoc) throw new AppError("Could not resolve instant pickup dispatch", 400);

  const inward = Array.isArray(inwardSelections) ? inwardSelections.filter(Boolean) : [];
  const sow = Array.isArray(sowBatchSelections) ? sowBatchSelections.filter(Boolean) : [];

  const loadResult = await completeInstantOrderFromUnlinked({
    order,
    dispatchDoc,
    unlinked,
    inwardSelections: inward,
    sowBatchSelections: sow,
    plantRowIndex,
    performedBy,
  });

  if (unlinked) {
    unlinked.status = "linked";
    unlinked.orderId = order._id;
    unlinked.publicOrderCode = order.orderId ?? null;
    unlinked.dispatchId = dispatchDoc._id;
    unlinked.linkedAt = new Date();
    if (performedBy && mongoose.isValidObjectId(String(performedBy))) {
      unlinked.linkedBy = performedBy;
    }
    await unlinked.save();
  }

  return {
    orderId: String(order._id),
    publicOrderCode: order.orderId ?? null,
    dispatchId: String(dispatchDoc._id),
    transportId: dispatchDoc.transportId,
    unlinkedLoadId: unlinked ? String(unlinked._id) : "",
    ...loadResult,
  };
}

export async function cancelUnlinkedShedLoad(id, reason = "") {
  const doc = await WhatsAppUnlinkedShedLoad.findById(id);
  if (!doc) throw new AppError("Unlinked load not found", 404);
  if (doc.status === "linked") throw new AppError("Already linked — cannot cancel", 400);
  doc.status = "cancelled";
  doc.cancelReason = String(reason || "").trim();
  await doc.save();
  return doc.toObject();
}
