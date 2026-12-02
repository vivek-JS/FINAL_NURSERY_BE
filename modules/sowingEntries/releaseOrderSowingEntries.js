import mongoose from "mongoose";
import SowingEntry from "../../models/sowingEntry.model.js";
import SowingRequest from "../../models/sowingRequest.model.js";
import { plantsFromThisEntry } from "./linkedOrdersForEntry.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

function oid(value) {
  const text = String(value?._id || value || "").trim();
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
}

function sameId(left, right) {
  return String(left?._id || left || "") === String(right?._id || right || "");
}

/**
 * Drop one order off a sowing entry and put its plants back on excess.
 * Returns null when this entry does not hold the order.
 * `skipBatchIds` are batches a slot reverse already copied back onto the entry.
 */
export function entryAfterOrderRelease(entry, orderId, sources = [], partials = [], skipBatchIds = []) {
  const key = String(orderId?._id || orderId || "");
  if (!key) return null;
  const batchId = String(entry?.sourceBatchId || "");
  if (batchId && skipBatchIds.some((id) => String(id) === batchId)) return null;

  const covers = Array.isArray(entry?.orderCovers) ? entry.orderCovers : [];
  const own = covers.filter((row) => sameId(row?.orderId, key));
  const linked = (entry?.linkedOrderIds || []).some((id) => sameId(id, key));
  if (!own.length && !linked) return null;

  let give = own.reduce((sum, row) => sum + int(row?.plants), 0);
  if (give < 1) {
    give = plantsFromThisEntry(
      { _id: key, sowingCoverSources: sources, sowingPartialCover: partials },
      { ...entry, orderCovers: [] }
    );
  }

  return {
    orderCoveredPlants: Math.max(0, int(entry?.orderCoveredPlants) - give),
    excessPlants: int(entry?.excessPlants) + give,
    orderCovers: covers.filter((row) => !sameId(row?.orderId, key)),
    linkedOrderIds: (entry?.linkedOrderIds || []).filter((id) => !sameId(id, key)),
    restored: give,
  };
}

/**
 * Variety or delivery change: the order leaves every sowing that still holds it.
 * Those plants go back to that sowing's excess. The next cover can then take
 * a different sowing.
 */
export async function releaseOrderFromSowingEntries(order, session = null, { skipBatchIds = [] } = {}) {
  const orderOid = oid(order?._id || order);
  if (!orderOid) return { released: 0, plants: 0 };

  const query = SowingEntry.find({
    isIrrelevant: { $ne: true },
    $or: [{ linkedOrderIds: orderOid }, { "orderCovers.orderId": orderOid }],
  });
  if (session) query.session(session);
  const entries = await query.lean();

  const sources = Array.isArray(order?.sowingCoverSources) ? order.sowingCoverSources : [];
  const partials = Array.isArray(order?.sowingPartialCover) ? order.sowingPartialCover : [];
  let plants = 0;
  let released = 0;
  const requestIds = [];

  for (const entry of entries) {
    const next = entryAfterOrderRelease(entry, orderOid, sources, partials, skipBatchIds);
    if (!next) continue;
    plants += next.restored;
    released += 1;
    await SowingEntry.updateOne(
      { _id: entry._id },
      {
        $set: {
          orderCoveredPlants: next.orderCoveredPlants,
          excessPlants: next.excessPlants,
          orderCovers: next.orderCovers,
          linkedOrderIds: next.linkedOrderIds,
        },
      },
      session ? { session } : undefined
    );
    const requestId = oid(entry.sowingRequestId);
    if (requestId) requestIds.push(requestId);
  }

  if (requestIds.length) {
    await SowingRequest.updateMany(
      { _id: { $in: requestIds } },
      { $pull: { linkedOrderIds: orderOid } },
      session ? { session } : undefined
    );
  }

  return { released, plants };
}
