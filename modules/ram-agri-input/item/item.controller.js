import RamAgriItem from "./item.model.js";
import RamAgriPriceList from "./priceList.model.js";
import RamAgriBatch from "./batch.model.js";
import { toDecimal128 } from "../shared/money.js";
import { canApproveRamAgriParty, isRamAgriStaff } from "../shared/roles.js";
import { getItemById, listItems, listPricesForItem, listBatchesForItem } from "./item.service.js";
import { toApiError } from "../shared/errors.js";

export async function listItemsHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const data = await listItems(req.query || {});
    return res.status(200).json({ success: true, data });
  } catch (e) {
    return res.status(500).json(toApiError(e));
  }
}

export async function getItemHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const item = await getItemById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: "Not found" });
    const [prices, batches] = await Promise.all([
      listPricesForItem(item._id),
      listBatchesForItem(item._id),
    ]);
    return res.status(200).json({ success: true, data: { item, prices, batches } });
  } catch (e) {
    return res.status(500).json(toApiError(e));
  }
}

export async function postBatchQty(req, res) {
  if (!canApproveRamAgriParty(req.user)) {
    return res.status(403).json({ success: false, message: "Not allowed" });
  }
  const { itemId, lotNo, expiry, availableQty } = req.body || {};
  const batch = await RamAgriBatch.findOneAndUpdate(
    { itemId, lotNo },
    {
      $set: {
        itemId,
        lotNo,
        expiry: expiry ? new Date(expiry) : undefined,
        availableQty: toDecimal128(availableQty),
      },
    },
    { upsert: true, new: true }
  );
  return res.status(200).json({ success: true, data: batch });
}

export async function postItem(req, res) {
  if (!canApproveRamAgriParty(req.user)) {
    return res.status(403).json({ success: false, message: "Not allowed" });
  }
  const item = await RamAgriItem.create(req.body);
  return res.status(201).json({ success: true, data: item });
}

export async function postPrice(req, res) {
  if (!canApproveRamAgriParty(req.user)) {
    return res.status(403).json({ success: false, message: "Not allowed" });
  }
  const { itemId, pack, rate, channel } = req.body || {};
  const row = await RamAgriPriceList.create({
    itemId,
    pack,
    channel: channel || "DEFAULT",
    rate: toDecimal128(rate),
  });
  return res.status(201).json({ success: true, data: row });
}