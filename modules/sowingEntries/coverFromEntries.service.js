import mongoose from "mongoose";
import Order from "../../models/order.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import SowingRequest from "../../models/sowingRequest.model.js";
import { ExcessCoverError } from "../../services/orderExcessBatchCover.service.js";
import { excessWindowCapForPlant } from "../../services/orderExcessBatchCover.service.js";
import { orderPlantsNeed } from "../../controllers/orderSowFromExcess.controller.js";
import {
  orderAlreadyCovered,
  orderCoveredFromSources,
  partialHoldsAsSources,
  sourcesForNextCover,
} from "../../services/orderSowCover.plan.js";
import PlantCms from "../../models/plantCms.model.js";
import { daysThroughNextMonthEnd } from "../../utility/excessCoverWindow.js";
import { bookableExcess, collectionExcessRows, releasedPlantsForEntry } from "./collectionExcess.js";
import { releaseOrderFromSowingEntries } from "./releaseOrderSowingEntries.js";
import { coverSubtypeIds } from "./complementaryCover.js";
import { normalizeEntryPicks, picksMatchNeed, planEntryTakes } from "./coverFromEntriesMath.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

function oid(value) {
  const text = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
}

function fail(code, message, status = 400) {
  return new ExcessCoverError(code, message, status);
}

function coverWindow(cap, deliveryDate, windowDays, pastWindowDays) {
  const ceiling = Math.max(cap, daysThroughNextMonthEnd(deliveryDate));
  return {
    windowDays: Math.min(ceiling, Math.max(0, int(windowDays) || 15)),
    pastWindowDays: Math.min(cap, Math.max(0, int(pastWindowDays) || 3)),
  };
}

/** Pandurang and GH 15 share excess. Other varieties stay on one subtype. */
async function subtypeQuery(plantId, subtypeId) {
  const subtypeOid = oid(subtypeId);
  if (!subtypeOid) return null;
  const plantOid = oid(plantId);
  if (!plantOid) return subtypeOid;
  const plant = await PlantCms.findById(plantOid).select("subtypes._id subtypes.name").lean();
  const ids = coverSubtypeIds(plant?.subtypes, subtypeId)
    .map((id) => oid(id))
    .filter(Boolean);
  if (ids.length < 2) return subtypeOid;
  return { $in: ids };
}

async function rowsForOrder({ plantId, subtypeId, deliveryDate, releaseOrderId, windowDays, pastWindowDays, allSowings = false }) {
  const subtypeMatch = await subtypeQuery(plantId, subtypeId);
  if (!subtypeMatch) return [];
  const releaseId = oid(releaseOrderId);
  const docs = await SowingEntry.find({
    plantId: oid(plantId),
    subtypeId: subtypeMatch,
    isIrrelevant: { $ne: true },
  }).lean();
  const order = releaseId
    ? await Order.findById(releaseId).select("sowingCoverSources").lean()
    : null;
  const releasedById = new Map();
  for (const doc of docs) {
    const extra = releasedPlantsForEntry(doc, order?.sowingCoverSources || []);
    if (extra > 0) releasedById.set(String(doc._id), extra);
  }
  return collectionExcessRows(docs, {
    deliveryDate,
    windowDays,
    pastWindowDays,
    releasedById,
    allSowings,
  }).entries;
}

/** Check a new order's entry picks before the order is saved. */
export async function validateEntryCoverPicks({
  plantId,
  subtypeId,
  deliveryDate,
  need,
  picks,
  windowDays = 15,
  pastWindowDays = 3,
  allSowings = false,
}) {
  const list = normalizeEntryPicks(picks);
  if (!list.length) throw fail("NO_PICKS", "Select at least one sowing to cover the order");
  if (!picksMatchNeed(list, need)) {
    const sum = list.reduce((total, pick) => total + pick.plants, 0);
    throw fail("PICKS_MISMATCH", `Selected plants (${sum}) must equal order quantity (${int(need)})`);
  }
  const cap = await excessWindowCapForPlant(plantId);
  const span = coverWindow(cap, deliveryDate, windowDays, pastWindowDays);
  const rows = await rowsForOrder({
    plantId,
    subtypeId,
    deliveryDate,
    windowDays: span.windowDays,
    pastWindowDays: span.pastWindowDays,
    allSowings: Boolean(allSowings),
  });
  planEntryTakes(list, rows);
  return list;
}

async function takeFromEntry(entryId, orderId, fromExcess) {
  if (fromExcess < 1) {
    return SowingEntry.findById(entryId).lean();
  }
  const current = await SowingEntry.findById(entryId).lean();
  if (!current || current.isIrrelevant) return null;
  const bookable = bookableExcess(current);
  if (bookable < fromExcess) return null;
  if (int(current.excessPlants) < bookable) {
    await SowingEntry.updateOne({ _id: entryId }, { $set: { excessPlants: bookable } });
  }
  const updated = await SowingEntry.findOneAndUpdate(
    { _id: entryId, isIrrelevant: { $ne: true }, excessPlants: { $gte: fromExcess } },
    {
      $inc: { excessPlants: -fromExcess, orderCoveredPlants: fromExcess },
      $addToSet: { linkedOrderIds: orderId },
      $push: { orderCovers: { orderId, plants: fromExcess, partial: false } },
    },
    { new: true }
  ).lean();
  return updated;
}

/** Keep plants already held on another sowing when this cover finishes the order. */
async function sourcesFromPartialHolds(order) {
  const holds = partialHoldsAsSources(order);
  const requestIds = holds.map((row) => oid(row.sowingRequestId)).filter(Boolean);
  const entries = requestIds.length
    ? await SowingEntry.find({
        sowingRequestId: { $in: requestIds },
        isIrrelevant: { $ne: true },
      })
        .select("sowingRequestId sourceBatchId requestNumber sowingDate sowDay plantReadyDate")
        .lean()
    : [];
  const byRequest = new Map();
  for (const entry of entries) {
    const key = String(entry.sowingRequestId || "");
    if (key && !byRequest.has(key)) byRequest.set(key, entry);
  }
  return holds.map((row) => {
    const entry = byRequest.get(String(row.sowingRequestId || ""));
    return {
      batchId: oid(entry?.sourceBatchId),
      sowingRequestId: oid(row.sowingRequestId),
      requestNumber: row.requestNumber || entry?.requestNumber || "",
      plants: int(row.plants),
      sowingDate: entry?.sowingDate || entry?.sowDay || "",
      plantReadyDate: entry?.plantReadyDate || "",
      reservedOnSource: true,
      moved: false,
    };
  });
}

async function giveBack(entryId, orderId, fromExcess) {
  if (fromExcess < 1) return;
  await SowingEntry.updateOne(
    { _id: entryId },
    {
      $inc: { excessPlants: fromExcess, orderCoveredPlants: -fromExcess },
      $pull: { orderCovers: { orderId, plants: fromExcess }, linkedOrderIds: orderId },
    }
  );
}

/**
 * Cover an order from sowing entries. The plants leave that entry's excess
 * and the order is marked sow completed.
 */
export async function coverOrderFromEntries({
  order: orderInput,
  picks,
  userId,
  windowDays = 15,
  pastWindowDays = 3,
  additionalNeed = null,
  allSowings = false,
}) {
  const orderOid = oid(orderInput?._id || orderInput);
  if (!orderOid) throw fail("ORDER_NOT_FOUND", "Order not found", 404);
  const order = await Order.findById(orderOid)
    .select(
      "orderId plantName plantSubtype deliveryDate numberOfPlants additionalPlants sowingPartialCover sowingDone sowingCoverSources sowingCoverReversedAt"
    )
    .lean();
  if (!order) throw fail("ORDER_NOT_FOUND", "Order not found", 404);

  const list = normalizeEntryPicks(picks);
  const extra = additionalNeed != null ? int(additionalNeed) : 0;
  const alreadySowed = Boolean(order.sowingDone);
  if (alreadySowed && extra < 1) {
    throw fail("ALREADY_SOWED", "Order is already marked sow completed", 409);
  }
  const orderNeed = int(orderPlantsNeed(order));
  const need = alreadySowed ? extra : extra > 0 ? extra : Math.max(0, orderNeed - orderAlreadyCovered(order));
  if (need < 1) throw fail("NOTHING_TO_COVER", "This order has no plants left to cover");
  if (!picksMatchNeed(list, need)) {
    const sum = list.reduce((total, pick) => total + pick.plants, 0);
    throw fail("PICKS_MISMATCH", `Selected plants (${sum}) must equal ${need}`);
  }

  const cap = await excessWindowCapForPlant(order.plantName);
  const span = coverWindow(cap, order.deliveryDate, Math.max(1, int(windowDays) || 15), pastWindowDays);
  const rows = await rowsForOrder({
    plantId: order.plantName,
    subtypeId: order.plantSubtype,
    deliveryDate: order.deliveryDate,
    releaseOrderId: orderOid,
    windowDays: span.windowDays,
    pastWindowDays: span.pastWindowDays,
    allSowings: Boolean(allSowings),
  });
  let matched;
  try {
    matched = planEntryTakes(list, rows);
  } catch (err) {
    throw fail(err.code || "INSUFFICIENT_ENTRY_EXCESS", err.message, err.status || 409);
  }

  // The previous variety's sowing leaves, and its plants go back, before the new sowing covers.
  if (order.sowingCoverReversedAt) {
    await releaseOrderFromSowingEntries(order);
  }

  const applied = [];
  for (const pick of matched) {
    const saved = await takeFromEntry(pick.entryId, orderOid, pick.fromExcess);
    if (!saved) {
      for (const done of applied) await giveBack(done.entryId, orderOid, done.fromExcess);
      throw fail(
        "INSUFFICIENT_ENTRY_EXCESS",
        `${pick.requestNumber || "Sowing"} no longer has ${pick.fromExcess} free plants`,
        409
      );
    }
    applied.push(pick);
  }

  const now = new Date();
  const sources = matched.map((pick) => ({
    batchId: oid(pick.sourceBatchId),
    sowingRequestId: oid(pick.sowingRequestId),
    requestNumber: pick.requestNumber || "",
    plants: pick.plants,
    sowingDate: pick.sowingDate || "",
    plantReadyDate: pick.plantReadyDate || "",
    offsetDays: int(pick.offsetDays),
    reservedOnSource: true,
    moved: false,
  }));
  const held = alreadySowed ? [] : await sourcesFromPartialHolds(order);
  const merged = sourcesForNextCover(order, sources, held);
  const coveredAfter = orderCoveredFromSources({ sowingCoverSources: merged });
  const fullyCovered = coveredAfter >= orderNeed;
  if (!alreadySowed && !fullyCovered) {
    for (const done of applied) await giveBack(done.entryId, orderOid, done.fromExcess);
    throw fail("INSUFFICIENT_COVER", `Not enough cover to mark sown (have ${coveredAfter}, need ${orderNeed})`, 409);
  }

  const sourceReqId = oid(matched[0]?.sowingRequestId);
  const marked = await Order.findOneAndUpdate(
    alreadySowed ? { _id: orderOid, sowingDone: true } : { _id: orderOid, sowingDone: { $ne: true } },
    alreadySowed
      ? { $push: { sowingCoverSources: { $each: sources } } }
      : {
          $set: {
            sowingDone: true,
            sowingDoneAt: now,
            sowingCoverSources: merged,
            leftoverFromIncomplete: false,
            ...(sourceReqId ? { sowingDoneRequestId: sourceReqId } : {}),
          },
          $unset: { sowingCoverReversedAt: "", sowingPartialCover: "" },
        },
    { new: true }
  );
  if (!marked) {
    for (const done of applied) await giveBack(done.entryId, orderOid, done.fromExcess);
    throw fail("ALREADY_SOWED", "Order is already marked sow completed", 409);
  }

  const requestIds = [
    ...new Set(
      [...matched.map((pick) => pick.sowingRequestId), ...held.map((row) => row.sowingRequestId)]
        .map((id) => String(id || ""))
        .filter((id) => oid(id))
    ),
  ];
  if (requestIds.length) {
    await SowingRequest.updateMany(
      { _id: { $in: requestIds.map((id) => oid(id)) } },
      { $addToSet: { linkedOrderIds: orderOid } }
    );
  }

  return {
    orderId: order.orderId,
    need,
    sources,
    requestNumber: matched[0]?.requestNumber || "",
    remark: `Sow completed from excess: ${matched
      .map((pick) => `${pick.requestNumber || pick.sowingDate} ${pick.plants}`)
      .join(", ")}`,
    userId,
  };
}
