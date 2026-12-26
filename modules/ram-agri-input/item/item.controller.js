import RamAgriItem from "./item.model.js";
import RamAgriPriceList from "./priceList.model.js";
import RamAgriBatch from "./batch.model.js";
import { toDecimal128 } from "../shared/money.js";
import { canApproveRamAgriParty } from "../shared/roles.js";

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