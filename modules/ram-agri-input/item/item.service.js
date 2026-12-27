import escapeRegex from "../../../utility/escapeRegex.js";
import RamAgriItem from "./item.model.js";
import RamAgriPriceList from "./priceList.model.js";
import RamAgriBatch from "./batch.model.js";
import { decToNumber, toDecimal128 } from "../shared/money.js";
import { normalizePackToken } from "../shared/units.js";
import { RamAgriError } from "../shared/errors.js";

const CATEGORIES = new Set(["FERTILIZER", "SEED"]);

export function normalizeItemPayload(body = {}) {
  const code = String(body.code || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  const name = String(body.name || "").trim();
  const category = String(body.category || "")
    .trim()
    .toUpperCase();
  const baseUom = String(body.baseUom || "KG")
    .trim()
    .toUpperCase() || "KG";
  const packsIn = Array.isArray(body.packs) ? body.packs : [];
  const packs = packsIn
    .map((p) => ({
      name: normalizePackToken(p?.name || p?.pack || ""),
      baseQty: String(p?.baseQty ?? p?.qty ?? "").trim(),
    }))
    .filter((p) => p.name);
  const aliases = [
    ...new Set(
      (Array.isArray(body.aliases) ? body.aliases : String(body.aliases || "").split(","))
        .map((a) => String(a || "").trim())
        .filter(Boolean)
    ),
  ];
  return {
    code,
    name,
    category,
    baseUom,
    packs,
    aliases,
    gstRate: body.gstRate != null && body.gstRate !== "" ? String(body.gstRate).trim() : "0",
    requiresSeedLicence: Boolean(body.requiresSeedLicence) || category === "SEED",
    requiresFertilizerLicence: Boolean(body.requiresFertilizerLicence) || category === "FERTILIZER",
    isActive: body.isActive !== false,
    sellRate: body.sellRate != null && body.sellRate !== "" ? String(body.sellRate).trim() : "",
    sellPack: body.sellPack ? normalizePackToken(body.sellPack) : packs[0]?.name || "",
  };
}

export function itemCreateMissing(payload) {
  const miss = [];
  if (!payload.code) miss.push("code");
  if (!payload.name) miss.push("name");
  if (!CATEGORIES.has(payload.category)) miss.push("category");
  if (!payload.packs.length) miss.push("pack");
  payload.packs.forEach((p, i) => {
    if (!(Number(p.baseQty) > 0)) miss.push(`pack ${i + 1} qty`);
  });
  if (payload.gstRate !== "" && !(Number(payload.gstRate) >= 0)) miss.push("gst");
  if (payload.sellRate && !(Number(payload.sellRate) > 0)) miss.push("sell rate");
  return miss;
}

export async function createItem(body = {}) {
  const payload = normalizeItemPayload(body);
  const miss = itemCreateMissing(payload);
  if (miss.length) throw new RamAgriError("VALIDATION", `Missing or invalid: ${miss.join(", ")}`, 400);
  const existing = await RamAgriItem.findOne({ code: payload.code }).lean();
  if (existing) throw new RamAgriError("duplicate", `Item code ${payload.code} already exists`, 409);
  const item = await RamAgriItem.create({
    code: payload.code,
    name: payload.name,
    category: payload.category,
    baseUom: payload.baseUom,
    packs: payload.packs.map((p) => ({ name: p.name, baseQty: toDecimal128(p.baseQty) })),
    aliases: payload.aliases,
    gstRate: toDecimal128(payload.gstRate || "0"),
    requiresSeedLicence: payload.requiresSeedLicence,
    requiresFertilizerLicence: payload.requiresFertilizerLicence,
    isActive: true,
  });
  let price = null;
  if (payload.sellRate) {
    price = await RamAgriPriceList.create({
      itemId: item._id,
      pack: payload.sellPack || payload.packs[0].name,
      channel: "DEFAULT",
      rate: toDecimal128(payload.sellRate),
    });
  }
  return { item: item.toObject(), price: price ? price.toObject() : null };
}

export async function listItems({ q, category, page = 1, limit = 50 } = {}) {
  const filter = { isActive: true };
  if (category) filter.category = category;
  const text = String(q || "").trim();
  if (text) {
    const rx = new RegExp(escapeRegex(text), "i");
    filter.$or = [{ name: rx }, { code: rx }, { aliases: rx }];
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [rows, total] = await Promise.all([
    RamAgriItem.find(filter)
      .sort({ name: 1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .lean(),
    RamAgriItem.countDocuments(filter),
  ]);
  return { rows, total, page: pg, limit: lim };
}

export async function listPricesForItem(itemId, channel = "DEFAULT") {
  return RamAgriPriceList.find({ itemId, channel }).sort({ validFrom: -1 }).limit(20).lean();
}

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
    status: { $in: ["CONFIRMED", "SENT", "PART_RECEIVED", "RECEIVED", "PENDING_APPROVAL"] },
  })
    .sort({ createdAt: -1 })
    .lean();
  if (!po?.lines?.length) return null;
  const line = po.lines.find((l) => String(l.itemId) === String(itemId) && l.pack === p);
  return line?.rate || null;
}