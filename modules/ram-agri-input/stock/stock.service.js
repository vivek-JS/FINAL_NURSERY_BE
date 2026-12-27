/**
 * Sole writer for Ram Agri Input batch quantities.
 * All stock in/out/adjust must go through this file.
 */
import mongoose from "mongoose";
import RamAgriBatch from "../item/batch.model.js";
import RamAgriItem from "../item/item.model.js";
import RamAgriStockMovement from "./movement.model.js";
import { toDecimal128, decAdd, decToNumber, decCmp } from "../shared/money.js";
import { RamAgriError } from "../shared/errors.js";

function qtyStr(v) {
  return String(decToNumber(v));
}

function negateQty(v) {
  return toDecimal128(String(-decToNumber(v)));
}

export function purchaseLotNo(invoiceNo, itemId, expiry, batchNo) {
  const given = String(batchNo || "").trim();
  if (given) return given;
  const exp = expiry ? new Date(expiry).toISOString().slice(0, 10) : "na";
  return `${String(invoiceNo || "").trim()}:${String(itemId)}:${exp}`;
}

/**
 * Apply a signed qty change to one batch and append a movement row.
 * qtyDelta > 0 stock in; qtyDelta < 0 stock out.
 */
export async function applyStockDelta({
  itemId,
  lotNo,
  expiry,
  qtyDelta,
  reason,
  refType,
  refId,
  refNo,
  idempotencyKey,
  user,
  session,
} = {}) {
  if (!idempotencyKey) throw new RamAgriError("idempotency", "idempotencyKey required", 400);
  if (!itemId || !lotNo) throw new RamAgriError("stock", "itemId and lotNo required", 400);
  if (!reason) throw new RamAgriError("stock", "reason required", 400);

  const existingQ = RamAgriStockMovement.findOne({ idempotencyKey });
  const existing = session ? await existingQ.session(session).lean() : await existingQ.lean();
  if (existing) return { movement: existing, reused: true };

  const deltaN = decToNumber(qtyDelta);
  if (!deltaN) throw new RamAgriError("stock", "qtyDelta required", 400);

  const batchQ = RamAgriBatch.findOne({ itemId, lotNo });
  let batch = session ? await batchQ.session(session) : await batchQ;

  if (!batch) {
    if (deltaN < 0) throw new RamAgriError("stock", "Batch not found for stock out", 400);
    const created = await RamAgriBatch.create(
      [
        {
          itemId,
          lotNo,
          expiry: expiry ? new Date(expiry) : undefined,
          availableQty: toDecimal128("0"),
        },
      ],
      session ? { session } : undefined
    );
    batch = created[0];
  }

  const before = batch.availableQty;
  const after = decAdd(before, qtyDelta);
  if (decCmp(after, "0") < 0) {
    throw new RamAgriError("stock", "Insufficient batch quantity", 400);
  }

  const updated = await RamAgriBatch.findOneAndUpdate(
    { _id: batch._id, availableQty: before },
    {
      $set: {
        availableQty: after,
        ...(expiry ? { expiry: new Date(expiry) } : {}),
      },
    },
    { new: true, session }
  );
  if (!updated) throw new RamAgriError("S19", "Stock race — try again", 409);

  const createdMv = await RamAgriStockMovement.create(
    [
      {
        idempotencyKey,
        itemId,
        batchId: updated._id,
        lotNo,
        expiry: updated.expiry,
        qtyDelta: toDecimal128(qtyStr(qtyDelta)),
        qtyAfter: updated.availableQty,
        reason,
        refType: refType || "",
        refId,
        refNo: refNo || "",
        createdBy: user?._id,
      },
    ],
    session ? { session } : undefined
  );

  return { movement: createdMv[0].toObject(), batch: updated.toObject(), reused: false };
}

export async function receivePurchaseOrder(order, { user, session } = {}) {
  const posted = [];
  for (const line of order.lines || []) {
    const lotNo = purchaseLotNo(order.invoiceNo, line.itemId, line.expiry, line.batchNo);
    const result = await applyStockDelta({
      itemId: line.itemId,
      lotNo,
      expiry: line.expiry,
      qtyDelta: line.qty,
      reason: "GRN",
      refType: "RamAgriPurchaseOrder",
      refId: order._id,
      refNo: order.no,
      idempotencyKey: `GRN:${order._id}:${line._id || lotNo}`,
      user,
      session,
    });
    posted.push(result);
  }
  return posted;
}

export async function reserveFefo(orderLines, order, session) {
  const reservations = [];
  for (const line of orderLines) {
    let need = decToNumber(line.qty);
    const batchQ = RamAgriBatch.find({ itemId: line.itemId }).sort({ expiry: 1 });
    const batches = session ? await batchQ.session(session) : await batchQ;
    for (const b of batches) {
      if (need <= 0) break;
      const avail = decToNumber(b.availableQty);
      if (avail <= 0) continue;
      if (b.expiry && b.expiry < new Date()) continue;
      const take = Math.min(need, avail);
      await applyStockDelta({
        itemId: line.itemId,
        lotNo: b.lotNo,
        expiry: b.expiry,
        qtyDelta: negateQty(take),
        reason: "SELL_RESERVE",
        refType: "RamAgriSellOrder",
        refId: order._id,
        refNo: order.no,
        idempotencyKey: `SELL_RESERVE:${order._id}:${line._id || line.itemId}:${b._id}`,
        user: { _id: order.createdBy },
        session,
      });
      need -= take;
      reservations.push({
        orderId: order._id,
        lineRef: String(line._id),
        itemId: line.itemId,
        batchId: b._id,
        qty: toDecimal128(String(take)),
        status: "HELD",
      });
    }
    if (need > 0) {
      return { status: "S12", itemName: line.itemName, available: decToNumber(line.qty) - need };
    }
  }
  return { status: "ok", reservations };
}

export async function setBatchAvailableQty({ itemId, lotNo, expiry, availableQty, user, idempotencyKey }) {
  const batch = await RamAgriBatch.findOne({ itemId, lotNo }).lean();
  const current = batch ? decToNumber(batch.availableQty) : 0;
  const target = decToNumber(availableQty);
  const delta = target - current;
  if (!delta) return { batch, reused: true };
  return applyStockDelta({
    itemId,
    lotNo,
    expiry,
    qtyDelta: toDecimal128(String(delta)),
    reason: "ADJUST",
    refType: "RamAgriBatch",
    refId: batch?._id,
    refNo: lotNo,
    idempotencyKey: idempotencyKey || `ADJUST:${itemId}:${lotNo}:${target}:${Date.now()}`,
    user,
  });
}

export async function postOpeningStockRows(rows, user) {
  const posted = [];
  for (const row of rows || []) {
    const result = await applyStockDelta({
      itemId: row.itemId,
      lotNo: row.lotNo,
      expiry: row.expiry,
      qtyDelta: row.qty,
      reason: "OPENING",
      refType: "OpeningStock",
      refNo: row.itemCode,
      idempotencyKey: `OPENING:${row.itemId}:${row.lotNo}`,
      user,
    });
    posted.push(result);
  }
  return posted;
}

export async function listStock({ q } = {}) {
  const itemFilter = { isActive: true };
  const text = String(q || "").trim();
  if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    itemFilter.$or = [{ name: rx }, { code: rx }];
  }
  const items = await RamAgriItem.find(itemFilter).sort({ name: 1 }).lean();
  const ids = items.map((i) => i._id);
  const batches = await RamAgriBatch.find({ itemId: { $in: ids } }).sort({ expiry: 1 }).lean();
  const byItem = new Map();
  for (const b of batches) {
    const k = String(b.itemId);
    if (!byItem.has(k)) byItem.set(k, []);
    byItem.get(k).push(b);
  }
  return items.map((item) => {
    const rows = byItem.get(String(item._id)) || [];
    let total = 0;
    for (const b of rows) total += decToNumber(b.availableQty);
    return { item, batches: rows, availableQty: total };
  });
}

export async function listMovements({ itemId, limit = 50 } = {}) {
  const filter = {};
  if (itemId && mongoose.isValidObjectId(itemId)) filter.itemId = itemId;
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return RamAgriStockMovement.find(filter).sort({ createdAt: -1 }).limit(lim).lean();
}
