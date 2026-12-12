import mongoose from "mongoose";
import Order from "../../models/order.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import SowingRequest from "../../models/sowingRequest.model.js";
import { ExcessCoverError } from "../../services/orderExcessBatchCover.service.js";
import { excessFieldsForBatch } from "../../utility/sowingBatchExcessStamp.js";
import { orderPlantRemaining, orderPlantTotal } from "../../services/orderSowCover.plan.js";
import { plantsFromThisEntry } from "./linkedOrdersForEntry.js";
import {
  heldFromOrderOnEntry,
  pickMortalitySowing,
  planCoverFromMortality,
  planTakeFromMortality,
  shownMortality,
} from "./coverFromMortalityMath.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

function oid(value) {
  const text = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
}

function fail(code, message, status = 400) {
  return new ExcessCoverError(code, message, status);
}

function sameEntry(src, entry) {
  const batchId = String(entry?.sourceBatchId || "");
  const srcBatch = String(src?.batchId || "");
  if (batchId && srcBatch && srcBatch === batchId) return true;
  const requestId = String(entry?.sowingRequestId || "");
  return Boolean(requestId) && String(src?.sowingRequestId || "") === requestId;
}

async function loadOrder(orderId) {
  const orderOid = oid(orderId);
  if (!orderOid) throw fail("ORDER_NOT_FOUND", "Order not found", 404);
  const order = await Order.findById(orderOid)
    .select(
      "orderId name farmer plantName plantSubtype numberOfPlants additionalPlants sowingDone sowingPartialCover sowingCoverSources leftoverFromIncomplete dealerOrder productMappingId orderStatus salesPerson"
    )
    .lean();
  if (!order) throw fail("ORDER_NOT_FOUND", "Order not found", 404);
  return order;
}

function pushId(list, value) {
  const id = oid(value);
  if (id) list.push(id);
}

/** Sowings this order already sits on: link, cover row, or the order's sowing window. */
async function entriesForOrder(order) {
  const requestIds = [];
  const batchIds = [];
  const requestNumbers = [];
  for (const row of order.sowingPartialCover || []) {
    pushId(requestIds, row?.requestId || row?.sowingRequestId);
    if (row?.requestNumber) requestNumbers.push(String(row.requestNumber));
  }
  for (const row of order.sowingCoverSources || []) {
    pushId(requestIds, row?.sowingRequestId || row?.requestId);
    pushId(batchIds, row?.batchId);
    if (row?.requestNumber) requestNumbers.push(String(row.requestNumber));
  }
  const clauses = [{ linkedOrderIds: order._id }, { "orderCovers.orderId": order._id }];
  if (requestIds.length) clauses.push({ sowingRequestId: { $in: requestIds } });
  if (batchIds.length) clauses.push({ sourceBatchId: { $in: batchIds } });
  if (requestNumbers.length) clauses.push({ requestNumber: { $in: [...new Set(requestNumbers)] } });
  const docs = await SowingEntry.find({
    isIrrelevant: { $ne: true },
    $or: clauses,
  }).lean();
  const byId = new Map();
  for (const doc of docs) byId.set(String(doc._id), doc);
  return [...byId.values()];
}

function heldOn(order, doc) {
  return Math.max(plantsFromThisEntry(order, doc), heldFromOrderOnEntry(order, doc));
}

function describe(order, entry, plan) {
  return {
    orderId: String(order._id),
    orderNumber: order.orderId,
    entryId: entry ? String(entry._id) : "",
    requestNumber: entry?.requestNumber || "",
    sowingDate: entry?.sowingDate || entry?.sowDay || "",
    plantReadyDate: entry?.plantReadyDate || "",
    plantName: entry?.plantName || "",
    subtypeName: entry?.subtypeName || "",
    remaining: plan.remaining,
    held: plan.held,
    mortality: plan.mortality,
    take: plan.take,
    mortalityLeft: plan.mortalityLeft,
    coveredAfter: plan.coveredAfter || plan.held,
    canComplete: plan.canComplete,
    shortBy: plan.shortBy || 0,
    code: plan.code || null,
    message: plan.message,
  };
}

/**
 * @param {string} orderId
 * @param {{ need?: number }} [opts] — when `need` is set (qty bump), allow partial take and
 *   allow already-sowed orders. Own sowing entry ids are always returned for excess exclusion.
 */
export async function previewMortalityCover(orderId, opts = {}) {
  const order = await loadOrder(orderId);
  const explicitNeed = opts?.need != null ? int(opts.need) : null;
  const qtyBump = explicitNeed != null;
  if (order.sowingDone && !qtyBump) {
    throw fail("ALREADY_SOWED", "Order is already marked sow completed", 409);
  }
  const remaining = qtyBump ? explicitNeed : orderPlantRemaining(order);
  const docs = await entriesForOrder(order);
  const ranked = docs.map((doc) => ({
    doc,
    held: heldOn(order, doc),
    mortality: shownMortality(doc),
  }));
  const ownEntryIds = ranked.filter((row) => row.held > 0).map((row) => String(row.doc._id));
  const picked = pickMortalitySowing(ranked, remaining);
  if (!picked) {
    return {
      ...describe(
        order,
        null,
        (qtyBump ? planTakeFromMortality : planCoverFromMortality)({
          remaining,
          need: remaining,
          mortality: 0,
          heldOnSowing: 0,
        })
      ),
      ownEntryIds,
      qtyBump,
    };
  }
  const plan = qtyBump
    ? planTakeFromMortality({
        need: remaining,
        mortality: picked.mortality,
        heldOnSowing: picked.held,
      })
    : planCoverFromMortality({
        remaining,
        mortality: picked.mortality,
        heldOnSowing: picked.held,
      });
  return { ...describe(order, picked.doc, plan), ownEntryIds, qtyBump };
}

function nextCovers(entry, orderId, held, take) {
  const rows = Array.isArray(entry.orderCovers) ? entry.orderCovers : [];
  if (!rows.length) {
    return { covers: rows, coveredPlants: int(entry.orderCoveredPlants) + take };
  }
  let found = false;
  const covers = rows.map((row) => {
    if (String(row?.orderId || "") !== String(orderId)) return { ...row };
    found = true;
    return { ...row, plants: int(row.plants) + take, partial: false };
  });
  if (!found) covers.push({ orderId, plants: held + take, partial: false });
  return { covers, coveredPlants: int(entry.orderCoveredPlants) + take };
}

function nextSources(order, entry, held, take) {
  const sources = (order.sowingCoverSources || []).map((row) => ({ ...row }));
  const idx = sources.findIndex((row) => sameEntry(row, entry));
  if (idx >= 0) {
    sources[idx] = {
      ...sources[idx],
      plants: int(sources[idx].plants) + take,
      expectedMortalityDec: int(sources[idx].expectedMortalityDec) + take,
    };
    return sources;
  }
  const source = {
    requestNumber: entry.requestNumber || "",
    plants: held + take,
    sowingDate: entry.sowingDate || entry.sowDay || "",
    plantReadyDate: entry.plantReadyDate || "",
    expectedMortalityDec: take,
    reservedOnSource: true,
  };
  if (entry.sourceBatchId) source.batchId = entry.sourceBatchId;
  if (entry.sowingRequestId) source.sowingRequestId = entry.sowingRequestId;
  sources.push(source);
  return sources;
}

/**
 * Take plants from the mortality of the sowing that already holds this order.
 * - Default (no `plants`): finish the remaining uncovered plants and mark sow completed.
 * - With `plants` (qty bump): take exactly that many (must fit in mortality); works when
 *   already sowed; keeps sowingDone as-is unless this take finishes a partial.
 */
export async function coverOrderFromMortality({ orderId, entryId, userId, plants = null }) {
  const order = await loadOrder(orderId);
  if (order.dealerOrder || order.productMappingId) {
    throw fail("NOT_FARMER_ORDER", "Mortality cover is only for sowing farmer orders");
  }
  if (["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"].includes(String(order.orderStatus))) {
    throw fail("ORDER_CANCELLED", "Order is cancelled");
  }
  const qtyBump = plants != null;
  const want = qtyBump ? int(plants) : orderPlantRemaining(order);
  if (want < 1) throw fail("NOTHING_TO_COVER", "This order has no plants left to cover");
  if (order.sowingDone && !qtyBump) {
    throw fail("ALREADY_SOWED", "Order is already marked sow completed", 409);
  }

  const docs = await entriesForOrder(order);
  const wanted = oid(entryId);
  const ranked = docs.map((doc) => ({
    doc,
    held: heldOn(order, doc),
    mortality: shownMortality(doc),
  }));
  const picked = wanted
    ? ranked.find((row) => String(row.doc._id) === String(wanted))
    : pickMortalitySowing(ranked, want);
  if (!picked) throw fail("NOT_ON_SOWING", "This order is not on a sowing", 404);
  const plan = qtyBump
    ? planTakeFromMortality({
        need: want,
        mortality: picked.mortality,
        heldOnSowing: picked.held,
      })
    : planCoverFromMortality({
        remaining: want,
        mortality: picked.mortality,
        heldOnSowing: picked.held,
      });
  if (qtyBump) {
    if (plan.take < 1 || plan.take !== want) {
      throw fail(plan.code || "NOT_ENOUGH_MORTALITY", plan.message, 409);
    }
  } else if (!plan.canComplete) {
    throw fail(plan.code || "NOT_ENOUGH_MORTALITY", plan.message, 409);
  }

  const entry = picked.doc;
  const { covers, coveredPlants } = nextCovers(entry, order._id, plan.held, plan.take);
  const beforeMoved = int(entry.mortalityMovedToExcess);
  const nextMoved = beforeMoved + plan.take;
  const destroyed = int(entry.destroyedPlants);
  const sowed = Math.max(0, int(entry.plantsSowed) - destroyed);
  const fields = excessFieldsForBatch(
    {
      ...entry,
      plantsSowed: sowed,
      orderCoveredPlants: coveredPlants,
      mortalityMovedToExcess: nextMoved,
    },
    entry.sowingBufferPct || 0
  );
  const links = [...new Set([...(entry.linkedOrderIds || []).map((id) => String(id)), String(order._id)])]
    .map((id) => oid(id))
    .filter(Boolean);

  const movedMatch =
    beforeMoved === 0
      ? { $or: [{ mortalityMovedToExcess: 0 }, { mortalityMovedToExcess: { $exists: false } }] }
      : { mortalityMovedToExcess: beforeMoved };
  const saved = await SowingEntry.findOneAndUpdate(
    { _id: entry._id, isIrrelevant: { $ne: true }, ...movedMatch },
    {
      $set: {
        orderCovers: covers,
        orderCoveredPlants: coveredPlants,
        mortalityMovedToExcess: nextMoved,
        excessPlants: fields.shownExcess,
        linkedOrderIds: links,
      },
    },
    { new: true }
  ).lean();
  if (!saved) {
    throw fail("MORTALITY_CHANGED", "Mortality on this sowing changed. Open the screen again.", 409);
  }

  const sources = nextSources(order, entry, plan.held, plan.take);
  const now = new Date();
  const remainingAfter = Math.max(0, orderPlantRemaining({ ...order, sowingCoverSources: sources }));
  const shouldComplete = !order.sowingDone && remainingAfter < 1;

  let marked;
  if (order.sowingDone) {
    marked = await Order.findOneAndUpdate(
      { _id: order._id, sowingDone: true },
      {
        $set: {
          sowingCoverSources: sources,
          leftoverFromIncomplete: false,
        },
        $unset: { sowingCoverReversedAt: "" },
      },
      { new: true }
    ).lean();
  } else if (shouldComplete) {
    marked = await Order.findOneAndUpdate(
      { _id: order._id, sowingDone: { $ne: true } },
      {
        $set: {
          sowingDone: true,
          sowingDoneAt: now,
          sowingCoverSources: sources,
          leftoverFromIncomplete: false,
          sowingPartialCover: [],
          ...(entry.sowingRequestId ? { sowingDoneRequestId: entry.sowingRequestId } : {}),
        },
        $unset: { sowingCoverReversedAt: "" },
      },
      { new: true }
    ).lean();
  } else {
    marked = await Order.findOneAndUpdate(
      { _id: order._id, sowingDone: { $ne: true } },
      {
        $set: {
          sowingCoverSources: sources,
          leftoverFromIncomplete: true,
        },
      },
      { new: true }
    ).lean();
  }
  if (!marked) {
    await SowingEntry.updateOne(
      { _id: entry._id },
      {
        $set: {
          orderCovers: entry.orderCovers || [],
          orderCoveredPlants: int(entry.orderCoveredPlants),
          mortalityMovedToExcess: beforeMoved,
          excessPlants: int(entry.excessPlants),
          linkedOrderIds: entry.linkedOrderIds || [],
        },
      }
    );
    throw fail("ALREADY_SOWED", "Order cover changed. Open the screen again.", 409);
  }

  if (entry.sowingRequestId) {
    await SowingRequest.updateOne(
      { _id: entry.sowingRequestId },
      { $addToSet: { linkedOrderIds: order._id } }
    );
  }

  return {
    ...describe(order, saved, {
      ...plan,
      mortality: shownMortality(saved),
      mortalityLeft: shownMortality(saved),
      held: plan.coveredAfter,
    }),
    orderNeed: orderPlantTotal(order),
    userId,
    remark: shouldComplete
      ? `Sow completed from mortality: ${entry.requestNumber || entry.sowDay || "sowing"} ${plan.take}`
      : `Covered ${plan.take} from mortality: ${entry.requestNumber || entry.sowDay || "sowing"}`,
  };
}
