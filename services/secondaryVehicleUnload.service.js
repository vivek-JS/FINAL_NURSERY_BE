import mongoose from "mongoose";
import AppError from "../utility/appError.js";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import Dispatch from "../models/dispatch.model.js";
import Order from "../models/order.model.js";
import {
  findDispatchActiveByIdOrTransport,
  unionDispatchOrderObjectIds,
  syncDispatchTransportStatusAfterShedChange,
  DISPATCH_SHED_ALLOWED_STATUSES,
} from "./secondaryVehicleLoad.service.js";
import { restoreSecondaryInwardSlotStock } from "./secondaryShedSlotStock.service.js";
import { restoreSowReadySlotAvailable } from "./secondarySowReadyDispatch.service.js";
import { restoreSowBatchDispatch } from "./sowDispatchBatches.service.js";
import { returnPlantsToSowingEntry } from "./sowBatchReturn.service.js";
import { recordSecondaryUnloadOnLedger } from "./secondaryDispatchAvailability.service.js";
import {
  recordShedActivity,
  SHED_ACTIVITY_ACTIONS,
} from "./shedActivity.service.js";
import { updateOrderWithLedgerSync } from "../controllers/dispatch.controller.js";
import { syncAllOrdersVehicleLoadedFlag } from "./dispatchPostLoadFinalize.service.js";

const BATCH_SELECT_FIELDS =
  "batchNumber dateAdded primaryPlantReadyDays secondaryPlantReadyDays secondaryR2PlantReadyDays secondaryR3PlantReadyDays isActive plantCmsId plantSubtypeId";

export { DISPATCH_SHED_ALLOWED_STATUSES };

export function assertDispatchShedOpsAllowed(dispatchDoc) {
  if (!dispatchDoc) throw new AppError("Vehicle dispatch not found", 404);
  if (!DISPATCH_SHED_ALLOWED_STATUSES.includes(dispatchDoc.transportStatus)) {
    throw new AppError(
      "Vehicle must be PENDING, IN_TRANSIT, or LOADED for shed operations",
      400
    );
  }
}

/** Aggregate secondary outward lines loaded onto a vehicle (optionally filtered by order). */
export async function collectLoadedOutwardLinesForDispatch(
  dispatchId,
  linkedOrderId,
  { includeBatchNumbers = true } = {}
) {
  if (!mongoose.isValidObjectId(String(dispatchId))) {
    return { lines: [], totalPlants: 0 };
  }
  const oid = new mongoose.Types.ObjectId(String(dispatchId));
  const orderFilter = linkedOrderId
    ? String(linkedOrderId)
    : null;

  const pos = await PlantOutward.aggregate([
    { $match: { "secondaryOutward.linkedDispatchId": oid } },
    {
      $project: {
        batchId: 1,
        secondaryOutward: {
          $filter: {
            input: "$secondaryOutward",
            as: "so",
            cond: { $eq: ["$$so.linkedDispatchId", oid] },
          },
        },
        secondaryInward: {
          $map: {
            input: { $ifNull: ["$secondaryInward", []] },
            as: "si",
            in: {
              _id: "$$si._id",
              secondaryInwardDate: "$$si.secondaryInwardDate",
              linkedBookingSlotId: "$$si.linkedBookingSlotId",
            },
          },
        },
      },
    },
  ]);
  const batchIds = includeBatchNumbers
    ? [
        ...new Set(
          pos.map((p) => String(p.batchId || "")).filter((id) => mongoose.isValidObjectId(id))
        ),
      ]
    : [];
  const batchDocs = batchIds.length
    ? await DispatchBatch.find({ _id: { $in: batchIds } }).select("batchNumber").lean()
    : [];
  const batchNumberOf = new Map(
    batchDocs.map((b) => [String(b._id), b.batchNumber != null ? String(b.batchNumber) : ""])
  );

  const lines = [];
  let totalPlants = 0;

  for (const po of pos) {
    const batchId = po.batchId;
    const batchNumber = batchNumberOf.get(String(batchId)) || "";
    const inwardById = new Map(
      (po.secondaryInward || []).map((si) => [String(si._id), si])
    );

    for (const so of po.secondaryOutward || []) {
      if (String(so.linkedDispatchId) !== String(dispatchId)) continue;
      const plants = Math.max(0, Number(so.totalQuantity) || 0);
      if (plants < 1) continue;
      if (orderFilter && String(so.linkedOrderId || "") !== orderFilter) continue;

      const srcInward = so.sourceSecondaryInwardId
        ? inwardById.get(String(so.sourceSecondaryInwardId))
        : null;

      lines.push({
        batchId: String(batchId),
        batchNumber,
        plantOutwardId: String(po._id),
        secondaryOutwardId: String(so._id),
        secondaryInwardId: so.sourceSecondaryInwardId
          ? String(so.sourceSecondaryInwardId)
          : null,
        stockSource: so.stockSource || "SECONDARY_INWARD",
        sowReadySlotId: so.sowReadySlotId ? String(so.sowReadySlotId) : null,
        sowReadyPlantReadyDate: so.sowReadyPlantReadyDate || null,
        sowingBatchId: so.sowingBatchId ? String(so.sowingBatchId) : null,
        sowingDate: so.sowingDate || null,
        sowBucket: so.sowBucket || null,
        linkedOrderId: so.linkedOrderId ? String(so.linkedOrderId) : null,
        plants,
        size: so.size,
        cavity: so.cavity,
        numberOfTrays: so.numberOfTrays,
        plantRowIndex: so.linkedDispatchPlantRowIndex,
        pollyhouse: so.pollyhouse,
        secondaryInwardDate: srcInward?.secondaryInwardDate ?? null,
        linkedBookingSlotId: srcInward?.linkedBookingSlotId
          ? String(srcInward.linkedBookingSlotId)
          : null,
        dispatchFulfillmentSequence: so.dispatchFulfillmentSequence,
        loadedAt: so.secondaryOutwardDate,
      });
      totalPlants += plants;
    }
  }

  lines.sort(
    (a, b) =>
      (a.dispatchFulfillmentSequence || 0) - (b.dispatchFulfillmentSequence || 0)
  );

  return { lines, totalPlants };
}

export function normalizeOutwardUnloadSelections(raw) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  for (const sel of raw) {
    const oid = String(sel?.secondaryOutwardId || "").trim();
    const plants = Math.max(0, Math.floor(Number(sel?.plants) || 0));
    if (!oid || plants < 1) continue;
    const prev =
      byId.get(oid) || {
        secondaryOutwardId: oid,
        batchId: sel?.batchId != null ? String(sel.batchId) : "",
        plants: 0,
      };
    prev.plants += plants;
    if (!prev.batchId && sel?.batchId != null) prev.batchId = String(sel.batchId);
    byId.set(oid, prev);
  }
  return [...byId.values()];
}

async function executeOneSecondaryUnloadLine({
  session,
  batchId,
  secondaryOutwardId,
  plantsToUnload,
  linkedDispatchDoc,
  performedBy,
}) {
  const plantOutward = await PlantOutward.findOne({ batchId }).session(session);
  if (!plantOutward) {
    throw new AppError("No plant outward found with this batch ID", 404);
  }

  const outward = plantOutward.secondaryOutward.id(secondaryOutwardId);
  if (!outward) {
    throw new AppError("Secondary outward entry not found", 404);
  }
  if (String(outward.linkedDispatchId) !== String(linkedDispatchDoc._id)) {
    throw new AppError("Outward line is not linked to this vehicle dispatch", 400);
  }

  const currentPlants = Math.max(0, Number(outward.totalQuantity) || 0);
  const unloadQty = Math.max(0, Math.floor(Number(plantsToUnload) || 0));
  if (unloadQty < 1) {
    throw new AppError("Unload quantity must be at least 1", 400);
  }
  if (unloadQty > currentPlants) {
    throw new AppError(
      `Cannot unload ${unloadQty} — only ${currentPlants} on this line`,
      400
    );
  }

  const isSowReady =
    outward.stockSource === "SOW_READY" || Boolean(outward.sowReadySlotId);
  const sourceInwardId = outward.sourceSecondaryInwardId;
  const sowReadySlotId = outward.sowReadySlotId
    ? String(outward.sowReadySlotId)
    : null;

  if (!isSowReady && !sourceInwardId) {
    throw new AppError("Outward line missing source secondary inward", 400);
  }

  const cav = Math.max(1, Math.floor(Number(outward.cavity) || 126));
  const fullTrays = Math.floor(unloadQty / cav);
  const partialPlants = unloadQty - fullTrays * cav;
  const traysReturned = fullTrays + (partialPlants > 0 ? 1 : 0);
  const fullUnload = unloadQty >= currentPlants;

  /** Papaya / sowingAllowed: restore the sowing batch even when the ready slot id was not stored. */
  if (isSowReady) {
    const sowOutward = {
      _id: outward._id,
      sowingBatchId: outward.sowingBatchId,
      sowBucket: outward.sowBucket,
      sowAvailableDec: outward.sowAvailableDec,
      sowReservedDec: outward.sowReservedDec,
      sowReadySlotId: outward.sowReadySlotId,
      linkedOrderId: outward.linkedOrderId,
    };
    const hasSowingBatch = Boolean(sowOutward.sowingBatchId);
    if (!sowReadySlotId && !hasSowingBatch) {
      throw new AppError("Sow-ready outward missing sowReadySlotId", 400);
    }

    if (fullUnload) {
      await PlantOutward.updateOne(
        { batchId, "secondaryOutward._id": secondaryOutwardId },
        { $pull: { secondaryOutward: { _id: secondaryOutwardId } } },
        { session }
      );
    } else {
      const remaining = currentPlants - unloadQty;
      const remFullTrays = Math.floor(remaining / cav);
      const remPartial = remaining - remFullTrays * cav;
      const remTrays = remFullTrays + (remPartial > 0 ? 1 : 0);
      await PlantOutward.updateOne(
        { batchId, "secondaryOutward._id": secondaryOutwardId },
        {
          $set: {
            "secondaryOutward.$.totalQuantity": remaining,
            "secondaryOutward.$.numberOfPlants": remaining,
            "secondaryOutward.$.availableQuantity": remaining,
            "secondaryOutward.$.numberOfTrays": remTrays,
            "secondaryOutward.$.numberOfFullTrays": remFullTrays,
            "secondaryOutward.$.partialTrayPlants": remPartial,
          },
        },
        { session }
      );
    }

    let slotRestore = 0;
    if (sowOutward.sowBucket || sowOutward.sowingBatchId) {
      const restoreResult = await restoreSowBatchDispatch({
        session,
        outward: sowOutward,
        plants: unloadQty,
        dispatchId: linkedDispatchDoc._id,
        performedBy,
      });
      slotRestore = restoreResult?.restored ?? 0;
      if (!fullUnload && restoreResult?.restored) {
        await PlantOutward.updateOne(
          { batchId, "secondaryOutward._id": secondaryOutwardId },
          {
            $set: {
              "secondaryOutward.$.sowAvailableDec": Math.max(
                0,
                (Number(sowOutward.sowAvailableDec) || 0) - restoreResult.fromAvail
              ),
              "secondaryOutward.$.sowReservedDec": Math.max(
                0,
                (Number(sowOutward.sowReservedDec) || 0) - restoreResult.fromReserved
              ),
            },
          },
          { session }
        );
      }
    } else {
      const restoreResult = await restoreSowReadySlotAvailable({
        session,
        slotId: sowReadySlotId,
        quantity: unloadQty,
        performedBy,
        remark: `Sow-ready vehicle unload (+${unloadQty})`,
      });
      slotRestore = restoreResult?.restored ?? 0;
    }

    return {
      batchId,
      secondaryOutwardId,
      secondaryInwardId: null,
      sowReadySlotId,
      stockSource: "SOW_READY",
      plants: unloadQty,
      trays: traysReturned,
      slotRestore,
      linkedOrderId: outward.linkedOrderId ? String(outward.linkedOrderId) : null,
      fullyRemoved: fullUnload,
    };
  }

  const secondaryInward = plantOutward.secondaryInward.id(sourceInwardId);
  if (!secondaryInward) {
    throw new AppError("Source secondary inward entry not found", 404);
  }

  const batchDoc = await DispatchBatch.findById(plantOutward.batchId)
    .select(BATCH_SELECT_FIELDS)
    .session(session)
    .lean();

  const siPlain =
    typeof secondaryInward.toObject === "function"
      ? secondaryInward.toObject()
      : secondaryInward;

  const newInwardAvail = secondaryInward.availableQuantity + unloadQty;
  const inwardTotal = Math.max(
    Number(secondaryInward.totalQuantity) || 0,
    newInwardAvail
  );
  let newInwardStatus = "partially_transferred";
  if (newInwardAvail >= inwardTotal) newInwardStatus = "available";
  else if (newInwardAvail <= 0) newInwardStatus = "fully_transferred";

  const transferHistory = {
    transferDate: new Date(),
    quantityTransferred: unloadQty,
    remarks: "Vehicle unload — returned to shed",
  };

  if (fullUnload) {
    await PlantOutward.updateOne(
      { batchId, "secondaryInward._id": sourceInwardId },
      {
        $pull: { secondaryOutward: { _id: secondaryOutwardId } },
        $set: {
          "secondaryInward.$.availableQuantity": newInwardAvail,
          "secondaryInward.$.transferStatus": newInwardStatus,
        },
        $push: { "secondaryInward.$.transferHistory": transferHistory },
      },
      { session }
    );
  } else {
    const remaining = currentPlants - unloadQty;
    const remFullTrays = Math.floor(remaining / cav);
    const remPartial = remaining - remFullTrays * cav;
    const remTrays = remFullTrays + (remPartial > 0 ? 1 : 0);

    await PlantOutward.updateOne(
      {
        batchId,
        "secondaryInward._id": sourceInwardId,
        "secondaryOutward._id": secondaryOutwardId,
      },
      {
        $set: {
          "secondaryInward.$.availableQuantity": newInwardAvail,
          "secondaryInward.$.transferStatus": newInwardStatus,
          "secondaryOutward.$.totalQuantity": remaining,
          "secondaryOutward.$.numberOfPlants": remaining,
          "secondaryOutward.$.numberOfTrays": remTrays,
          "secondaryOutward.$.numberOfFullTrays": remFullTrays,
          "secondaryOutward.$.partialTrayPlants": remPartial,
        },
        $push: { "secondaryInward.$.transferHistory": transferHistory },
      },
      { session }
    );
  }

  let slotRestore = 0;
  try {
    const restoreResult = await restoreSecondaryInwardSlotStock({
      session,
      batchId,
      secondaryInwardId: sourceInwardId,
      batchLean: batchDoc,
      siPlain,
      quantity: unloadQty,
      performedBy,
    });
    slotRestore = restoreResult?.restored ?? 0;
  } catch (slotErr) {
    console.warn(
      "[secondaryVehicleUnload] slot restore:",
      slotErr?.message || slotErr
    );
  }

  await recordSecondaryUnloadOnLedger(session, {
    dispatchBatchId: batchId,
    plantOutwardId: plantOutward._id,
    secondaryInwardId: sourceInwardId,
    secondaryOutwardId,
    quantity: unloadQty,
    performedBy,
    metadata: {
      dispatchId: linkedDispatchDoc._id,
      slotRestore,
    },
  });

  await recordShedActivity({
    batchId,
    stage: "secondary_inward",
    subdocId: sourceInwardId,
    action: SHED_ACTIVITY_ACTIONS.SECONDARY_OUTWARD,
    activityName: `अनलोड · ${unloadQty} रोप परत`,
    performedBy,
    quantity: unloadQty,
    metadata: {
      secondaryOutwardId,
      linkedDispatchId: linkedDispatchDoc._id,
      slotRestore,
      unload: true,
    },
    session,
  });

  return {
    batchId,
    secondaryOutwardId,
    secondaryInwardId: String(sourceInwardId),
    plants: unloadQty,
    trays: traysReturned,
    slotRestore,
    linkedOrderId: outward.linkedOrderId ? String(outward.linkedOrderId) : null,
    fullyRemoved: fullUnload,
  };
}

export async function reduceDispatchOrderShedLoaded({
  session,
  dispatchDoc,
  orderId,
  plantsUnloaded,
}) {
  if (!orderId || plantsUnloaded < 1) return null;
  const oid = String(orderId);
  const details = dispatchDoc.orderDispatchDetails || [];
  const idx = details.findIndex((d) => String(d.orderId) === oid);
  if (idx < 0) return null;

  const row = details[idx];
  const prev = Math.max(0, Number(row.shedLoadedQuantity) || 0);
  const next = Math.max(0, prev - plantsUnloaded);
  const dispatchQty = Math.max(0, Number(row.dispatchQuantity) || 0);

  dispatchDoc.orderDispatchDetails[idx].shedLoadedQuantity = next;
  if (next < 1) {
    dispatchDoc.orderDispatchDetails[idx].shedLoadedFromSecondary = false;
    dispatchDoc.orderDispatchDetails[idx].shedLoadedBatches = [];
  }

  await dispatchDoc.save({ session, validateBeforeSave: true });

  return {
    orderId: oid,
    shedLoadedQuantity: next,
    dispatchQuantity: dispatchQty,
    fullyLoaded: dispatchQty > 0 && next >= dispatchQty,
  };
}

const orderRemainingPlantsValue = (doc) => {
  const rem = doc?.remainingPlants;
  if (rem != null && Number.isFinite(Number(rem))) return Number(rem);
  return Number(doc?.numberOfPlants || 0) + Number(doc?.additionalPlants || 0);
};

async function revertOrderAfterUnload({
  session,
  orderId,
  plantsUnloaded,
  linkedDispatchDoc,
  performedBy,
}) {
  if (!orderId || plantsUnloaded < 1) return null;

  const orderDoc = await Order.findById(orderId).session(session);
  if (!orderDoc) return null;

  const currentRemaining = orderRemainingPlantsValue(orderDoc);
  const newRemaining = currentRemaining + plantsUnloaded;
  let newStatus = orderDoc.orderStatus;

  if (orderDoc.orderStatus === "DISPATCHED") {
    newStatus = "DISPATCH_PROCESS";
  } else if (
    orderDoc.orderStatus === "DISPATCH_PROCESS" ||
    orderDoc.orderStatus === "READY_FOR_DISPATCH"
  ) {
    newStatus = "DISPATCH_PROCESS";
  }

  await updateOrderWithLedgerSync({
    orderId,
    existingDoc: orderDoc,
    session,
    userId: performedBy,
    contextLabel: "secondary_vehicle_unload",
    updateOperation: {
      $set: {
        remainingPlants: newRemaining,
        orderStatus: newStatus,
      },
      $push: {
        dispatchHistory: {
          date: new Date(),
          quantity: -plantsUnloaded,
          remainingAfterDispatch: newRemaining,
          processedBy:
            performedBy && mongoose.isValidObjectId(String(performedBy))
              ? performedBy
              : undefined,
          driverName: linkedDispatchDoc?.driverName || "",
          vehicleName: linkedDispatchDoc?.vehicleName || "",
          dispatchId: linkedDispatchDoc._id,
          source: "SECONDARY_SHED_UNLOAD",
          remarks: "Plants returned to secondary shed from vehicle",
        },
      },
    },
  });

  return { orderId: String(orderId), remainingPlants: newRemaining, orderStatus: newStatus };
}

export async function executeSecondaryVehicleUnload({
  dispatchId,
  linkedOrderId,
  outwardSelections,
  plantRowIndex = 0,
  performedBy,
  /** Skip re-fetch when caller already loaded the active dispatch. */
  dispatchDoc: preloadedDispatch = null,
  /** Skip re-aggregate when caller already collected outward lines. */
  loadedLines: preloadedLines = null,
}) {
  const dispatchDoc =
    preloadedDispatch && String(preloadedDispatch._id || "") === String(dispatchId || preloadedDispatch._id || "")
      ? preloadedDispatch
      : await findDispatchActiveByIdOrTransport(dispatchId);
  assertDispatchShedOpsAllowed(dispatchDoc);

  const selections = normalizeOutwardUnloadSelections(outwardSelections);
  if (!selections.length) {
    throw new AppError("At least one outward line with plants is required", 400);
  }

  if (linkedOrderId) {
    const onVehicle = unionDispatchOrderObjectIds(dispatchDoc).some(
      (oid) => String(oid) === String(linkedOrderId)
    );
    if (!onVehicle) {
      throw new AppError("linkedOrderId must be on the linked vehicle dispatch", 400);
    }
  }

  const loadedLines = Array.isArray(preloadedLines)
    ? preloadedLines
    : (
        await collectLoadedOutwardLinesForDispatch(
          dispatchDoc._id,
          linkedOrderId || undefined
        )
      ).lines;
  const lineByOutwardId = new Map(
    loadedLines.map((l) => [l.secondaryOutwardId, l])
  );

  for (const sel of selections) {
    const line = lineByOutwardId.get(sel.secondaryOutwardId);
    if (!line) {
      throw new AppError(`Outward line ${sel.secondaryOutwardId} not on this vehicle`, 400);
    }
    if (sel.plants > line.plants) {
      throw new AppError(
        `Cannot unload ${sel.plants} from line — only ${line.plants} loaded`,
        400
      );
    }
    if (!sel.batchId) sel.batchId = line.batchId;
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const freshDispatch = await Dispatch.findById(dispatchDoc._id).session(session);
    if (!freshDispatch) throw new AppError("Vehicle dispatch not found", 404);

    const results = [];
    let totalUnloaded = 0;
    let slotRestoreTotal = 0;

    for (const sel of selections) {
      const lineResult = await executeOneSecondaryUnloadLine({
        session,
        batchId: sel.batchId,
        secondaryOutwardId: sel.secondaryOutwardId,
        plantsToUnload: sel.plants,
        linkedDispatchDoc: freshDispatch,
        performedBy,
      });
      results.push(lineResult);
      totalUnloaded += lineResult.plants;
      slotRestoreTotal += lineResult.slotRestore || 0;
    }

    const plantsByOrder = new Map();
    for (const lineResult of results) {
      const orderId = String(lineResult.linkedOrderId || "").trim();
      if (!orderId) continue;
      plantsByOrder.set(orderId, (plantsByOrder.get(orderId) || 0) + (Number(lineResult.plants) || 0));
    }
    if (linkedOrderId && !plantsByOrder.size) {
      plantsByOrder.set(String(linkedOrderId), totalUnloaded);
    }

    const orderUnloaded = [];
    for (const [orderId, plants] of plantsByOrder) {
      const detail = (freshDispatch.orderDispatchDetails || []).find(
        (row) => String(row.orderId) === String(orderId)
      );
      const freeBonus = Math.floor(Number(detail?.freePlantsLoaded) || 0);
      const freeBatchId = detail?.freePlantsBatchId ? String(detail.freePlantsBatchId) : "";
      const reduced = await reduceDispatchOrderShedLoaded({
        session,
        dispatchDoc: freshDispatch,
        orderId,
        plantsUnloaded: plants,
      });
      if (reduced && reduced.shedLoadedQuantity < 1 && freeBonus > 0 && freeBatchId) {
        await returnPlantsToSowingEntry({
          session,
          batchId: freeBatchId,
          qty: freeBonus,
          orderId,
        });
        if (detail) {
          detail.freePlantsLoaded = 0;
          detail.freePlantsBatchId = undefined;
        }
        await freshDispatch.save({ session, validateBeforeSave: true });
      }
      await revertOrderAfterUnload({
        session,
        orderId,
        plantsUnloaded: plants,
        linkedDispatchDoc: freshDispatch,
        performedBy,
      });
      if (reduced) orderUnloaded.push(reduced);
    }
    const resolvedOrderId = orderUnloaded.length === 1 ? orderUnloaded[0].orderId : linkedOrderId || null;
    await syncAllOrdersVehicleLoadedFlag({ session, dispatchDoc: freshDispatch });

    const newStatus = await syncDispatchTransportStatusAfterShedChange({
      session,
      dispatchDoc: freshDispatch,
      plantRowIndex,
    });

    await session.commitTransaction();

    return {
      allocations: results,
      totalUnloaded,
      slotRestoreTotal,
      orderUnloaded: orderUnloaded.length === 1 ? orderUnloaded[0] : orderUnloaded.length ? orderUnloaded : null,
      linkedOrderId: resolvedOrderId,
      transportStatus: newStatus,
    };
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
}
