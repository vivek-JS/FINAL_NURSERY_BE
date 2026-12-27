import RamAgriPriceList from "./priceList.model.js";
import { toDecimal128 } from "../shared/money.js";
import { canApproveRamAgriParty, isRamAgriStaff } from "../shared/roles.js";
import { createItem, getItemById, listItems, listPricesForItem, listBatchesForItem } from "./item.service.js";
import { toApiError } from "../shared/errors.js";
import { setBatchAvailableQty } from "../stock/stock.service.js";
import { idempotencyKeyFromRequest } from "../shared/idempotencyFromRequest.js";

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
  try {
    if (!canApproveRamAgriParty(req.user)) {
      return res.status(403).json({ success: false, message: "Not allowed" });
    }
    const { itemId, lotNo, expiry, availableQty } = req.body || {};
    const result = await setBatchAvailableQty({
      itemId,
      lotNo,
      expiry,
      availableQty,
      user: req.user,
      idempotencyKey: idempotencyKeyFromRequest(req) || undefined,
    });
    return res.status(200).json({ success: true, data: result.batch || result.movement });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postItem(req, res) {
  try {
    if (!canApproveRamAgriParty(req.user)) {
      return res.status(403).json({ success: false, message: "Not allowed" });
    }
    const data = await createItem(req.body || {});
    return res.status(201).json({ success: true, data });
  } catch (e) {
    if (e?.code === 11000) {
      return res.status(409).json({ success: false, message: "Item code already exists" });
    }
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postPrice(req, res) {
  try {
    if (!canApproveRamAgriParty(req.user)) {
      return res.status(403).json({ success: false, message: "Not allowed" });
    }
    const { itemId, pack, rate, channel } = req.body || {};
    if (!itemId || !pack || !(Number(rate) > 0)) {
      return res.status(400).json({ success: false, message: "itemId, pack and rate required" });
    }
    const row = await RamAgriPriceList.create({
      itemId,
      pack,
      channel: channel || "DEFAULT",
      rate: toDecimal128(rate),
    });
    return res.status(201).json({ success: true, data: row });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}