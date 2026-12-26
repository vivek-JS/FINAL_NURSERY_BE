import escapeRegex from "../../../utility/escapeRegex.js";
import RamAgriItem from "./item.model.js";
import RamAgriPriceList from "./priceList.model.js";
import RamAgriBatch from "./batch.model.js";
import { decToNumber } from "../shared/money.js";
import { normalizePackToken } from "../shared/units.js";

/** @param {string} q */
export async function findItemsByName(q) {
  const text = String(q || "").trim();
  if (!text) return [];
  const rx = new RegExp(escapeRegex(text), "i");
  return RamAgriItem.find({
    isActive: true,
    $or: [{ name: rx }, { code: rx }, { aliases: rx }],
  })
    .limit(15)
    .lean();
}

/** @param {string} id */
export async function getItemById(id) {
  return RamAgriItem.findById(id).lean();
}

export async function getCurrentPrice(itemId, pack, channel = "DEFAULT") {
  const p = normalizePackToken(pack);
  const row = await RamAgriPriceList.findOne({
    itemId,
    pack: p,
    channel,
    validFrom: { $lte: new Date() },
    $or: [{ validTill: null }, { validTill: { $gte: new Date() } }],
  })
    .sort({ validFrom: -1 })
    .lean();
  return row?.rate || null;
}

/** FEFO batches with available qty */
export async function listBatchesForItem(itemId) {
  return RamAgriBatch.find({ itemId }).sort({ expiry: 1 }).lean();
}

export async function totalAvailableQty(itemId) {
  const batches = await listBatchesForItem(itemId);
  let sum = 0;
  for (const b of batches) sum += decToNumber(b.availableQty);
  return sum;
}

export async function getLastPurchaseRate(itemId, pack) {
  const { default: RamAgriPurchaseOrder } = await import("../purchase/purchaseOrder.model.js");
  const p = normalizePackToken(pack);
  const po = await RamAgriPurchaseOrder.findOne({
    "lines.itemId": itemId,
    "lines.pack": p,
    "lines.rate": { $exists: true, $ne: null },
    status: { $in: ["CONFIRMED", "SENT", "PART_RECEIVED", "RECEIVED"] },
  })
    .sort({ createdAt: -1 })
    .lean();
  if (!po?.lines?.length) return null;
  const line = po.lines.find((l) => String(l.itemId) === String(itemId) && l.pack === p);
  return line?.rate || null;
}