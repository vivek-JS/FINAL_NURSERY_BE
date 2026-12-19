import generateResponse from "../utility/responseFormat.js";
import catchAsync from "../utility/catchAsync.js";
import AppError from "../utility/appError.js";
import Dispatch from "../models/dispatch.model.js";
import {
  buildDispatchCreatedAtFilter,
  buildDispatchListMatch,
  CLOSED_TRANSPORT_STATUSES,
  constrainDispatchIds,
} from "../utility/dispatchListQuery.js";
import {
  DISPATCH_LIST_SELECT,
  DISPATCH_LIST_SUMMARY_SELECT,
  ensureDispatchListIndexes,
  filterDispatchIdsWithOpenDue,
  hydrateDispatchesForList,
} from "../services/dispatchListHydrate.service.js";
import { ensureHotPathIndexes } from "../services/ensureHotPathIndexes.service.js";
import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import AgriSalesOrder from "../models/agriSalesOrder.model.js";
import ReadyDispatchGroup from "../models/readyDispatchGroup.model.js";
import PlantSlot from "../models/slots.model.js";
import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";
import Tray from "../models/tray.model.js";
import { calculateDispatchCrates } from "../services/dispatchTargetBuilder.service.js";
import { crateTotalsMatchBilledQuantity } from "../utility/packCratesFromOrder.js";
import Vehicle from "../models/vehicleModel.model.js";
import VehicleDriver from "../models/vehicleDriver.model.js";
import VehicleOwner from "../models/vehicleOwner.model.js";
import DriverPayment from "../models/driverPayment.model.js";
import Trip from "../models/trip.model.js";
import { allocateTripNumber } from "../utility/tripNumber.js";
import { saveTentative, finalizeSlip } from "../services/freightSlip.service.js";
import FreightSlip from "../models/freightSlip.model.js";
import { ensureDriverPayment } from "../services/driverPayment.service.js";
import {
  bookablePlantsTotal,
  orderRemainingOrBookable,
  orderStatusFromRemaining,
  orderStatusAfterDispatchCancel,
  assertDispatchQuantityAllowed,
  buildDispatchCancelRevertSet,
  canDispatchBeyondRemaining,
  dispatchExtraQtyForRequest,
} from "../utility/dispatchOrderStatus.util.js";
import { voidDcWhenDispatchLeavesOrder } from "../services/voidDeliveryChallan.service.js";
import {
  syncFarmerPlantLedgerForOrderUpdate,
  roundMoney,
  resolveFundingDealerId,
} from "../utils/farmerPlantOrderLedgerHelper.js";
import { releaseDealerQuotaPartial } from "./quota.controller.js";
import DealerWallet from "../models/dealerWallet.js";
import { appendStatusChangeToUpdate } from "../utils/orderStatusAuditHelper.js";
import Shade from "../models/shadeSchema.model.js";
import {
  AT_SHED_LOAD_SHADE,
  AT_SHED_LOAD_SHADE_NAME,
  isRealMongoObjectId,
  resolveQuickAddShadeInput,
} from "../utility/quickAddShade.js";
import {
  applyWalletForDispatchNewPayments,
  buildDispatchCompletePaymentSubdocs,
  formatOrderWalletDescriptionContext,
  sumCollectedFromNewPaymentSubdocs,
} from "../utils/dispatchCompleteOrderPayments.js";
import { normalizeFreightInput, resolveFarmerFreightShare } from "../utils/orderFreight.js";
import {
  ensureOfficialInvoiceSetFields,
  normalizeInvoiceNumberOverrides,
  applyInvoiceNumberOverrides,
} from "../services/officialInvoice.service.js";
import {
  getPendingLinkedAgriLoads,
  hasPendingLinkedAgriLoadForOrder,
  isLinkedAgriLoadSatisfied,
} from "../services/linkedAgriLoadGuard.service.js";
import { uploadToS3 } from "../services/uploadService.js";
import {
  buildDeliveryChallanPdfBuffer,
  buildCompleteInvoicePdfBuffer,
} from "../services/dispatchPdfDocuments.service.js";
import { scheduleDispatchPdfGeneration } from "../services/dispatchPdfAutoGenerate.service.js";
import { ensureDispatchOrdersDcNumbers } from "../services/ensureOrderDcForChallan.service.js";
import {
  getOrderUpdateUserContext,
  resolveUserForOrderUpdatePermissions,
} from "../utils/orderUpdatePermissions.js";
import {
  buildOrderEditHistoryFromDocDiff,
  mergeEditHistoryIntoFilteredBody,
  fireOrderEditWhatsAppAlerts,
} from "../utils/orderEditHistoryBuilder.js";
import {
  emitDispatchCompletedEvent,
  emitPlantOrderUpdateEvents,
} from "../utils/orderEventDualWrite.js";
import { rebuildDispatchTargets } from "../services/dispatchTargetBuilder.service.js";
import { applyCreateDispatchOrderUpdates } from "../services/createDispatchOrderBulkUpdate.service.js";
import { syncDispatchTransportStatusAfterShedChange } from "../services/secondaryVehicleLoad.service.js";
import { schedulePendingDispatchWhatsAppForVehicle } from "../services/dispatchPostLoadFinalize.service.js";
import { applyPostDispatchDeliveryDateSync } from "../utility/syncDeliveryDateToDispatchDay.js";
import { resolveCompleteDispatchBatch } from "../services/completeDispatchBatch.service.js";
import { applyCompleteDispatchShedDeduction } from "../services/completeDispatchShedDeduction.service.js";
import { applyCompleteFormShedReturns } from "../services/secondaryVehicleReturn.service.js";

export const updateOrderWithLedgerSync = async ({
  orderId,
  updateOperation,
  session,
  userId,
  existingDoc,
  contextLabel = "dispatch_order_update",
  ledgerSyncOptions = {},
  /** Extra options for `findByIdAndUpdate` (e.g. `arrayFilters`). */
  mongooseUpdateOptions = {},
  /** Collect { previousOrder, updatedOrder, entries } for post-commit WhatsApp alerts */
  editAlertQueue = null,
  req = null,
  skipPlantGap = false,
}) => {
  const resolvedEditAlertQueue =
    editAlertQueue ?? req?._orderEditAlertQueue ?? null;
  const previousOrder =
    existingDoc || (await Order.findById(orderId).session(session));
  if (!previousOrder) {
    throw new AppError(`Order not found: ${orderId}`, 404);
  }

  if (!updateOperation.$set) updateOperation.$set = {};
  await applyPostDispatchDeliveryDateSync({
    previousOrder,
    nextStatus: updateOperation.$set.orderStatus ?? previousOrder.orderStatus,
    setFields: updateOperation.$set,
    updateOperation,
    session,
    userId,
  });

  const opWithAudit = appendStatusChangeToUpdate(
    updateOperation,
    previousOrder.orderStatus,
    {
      userId,
      reason: contextLabel ? `dispatch:${contextLabel}` : "dispatch:order_update",
    }
  );

  const setFields = opWithAudit.$set || {};
  const unsetFields = opWithAudit.$unset || {};
  const previousPlain = previousOrder?.toObject?.() ?? previousOrder;
  const syntheticNext = { ...previousPlain, ...setFields };
  // Treat $unset as cleared so edit-history still records the change.
  for (const key of Object.keys(unsetFields)) {
    syntheticNext[key] = "";
  }
  const dispatchHistoryEntries = buildOrderEditHistoryFromDocDiff(
    previousPlain,
    syntheticNext,
    {
      userId,
      reasonPrefix: contextLabel ? `dispatch:${contextLabel}` : "dispatch",
    }
  );
  if (dispatchHistoryEntries.length > 0) {
    mergeEditHistoryIntoFilteredBody(opWithAudit, dispatchHistoryEntries);
  }

  const updatedOrder = await Order.findByIdAndUpdate(orderId, opWithAudit, {
    new: true,
    runValidators: true,
    session,
    ...(skipPlantGap ? { skipPlantGap: true } : {}),
    ...mongooseUpdateOptions,
  });

  if (!updatedOrder) {
    throw new AppError(`Failed to update order: ${orderId}`, 500);
  }

  try {
    await syncFarmerPlantLedgerForOrderUpdate(
      previousOrder,
      updatedOrder,
      userId,
      session,
      { strict: true, ...ledgerSyncOptions }
    );
  } catch (ledgerErr) {
    console.error("Dispatch order ledger sync failed", {
      contextLabel,
      orderId: String(updatedOrder?._id || orderId),
      error: ledgerErr?.message || ledgerErr,
    });
    throw new AppError(
      `Order update reverted because ledger sync failed (${contextLabel}). Please retry.`,
      500
    );
  }

  console.log("Dispatch order ledger sync completed", {
    contextLabel,
    orderId: String(updatedOrder?._id || orderId),
    oldRate: Number(previousOrder?.rate || 0),
    newRate: Number(updatedOrder?.rate || 0),
    oldQuantity:
      Number(previousOrder?.numberOfPlants || 0) +
      Number(previousOrder?.additionalPlants || 0),
    newQuantity:
      Number(updatedOrder?.numberOfPlants || 0) +
      Number(updatedOrder?.additionalPlants || 0),
    oldStatus: previousOrder?.orderStatus,
    newStatus: updatedOrder?.orderStatus,
  });

  if (dispatchHistoryEntries.length > 0 && resolvedEditAlertQueue) {
    resolvedEditAlertQueue.push({
      previousOrder: previousPlain,
      updatedOrder,
      entries: dispatchHistoryEntries,
    });
  }

  const dispatchPush = opWithAudit.$push?.dispatchHistory;
  const dispatchEntry =
    dispatchPush && typeof dispatchPush === "object" && !dispatchPush.$each
      ? dispatchPush
      : null;

  emitPlantOrderUpdateEvents({
    orderId: updatedOrder._id,
    editHistoryEntries: dispatchHistoryEntries,
    userId,
    actorName: req?.user?.name,
  }).catch((e) => console.error("[OrderEvent] dispatch edit emit:", e?.message || e));

  if (dispatchEntry) {
    emitDispatchCompletedEvent(updatedOrder._id, dispatchEntry, {
      userId,
      actorName: req?.user?.name,
    }).catch((e) => console.error("[OrderEvent] dispatch complete emit:", e?.message || e));
  }

  return updatedOrder;
};

const isDispatchedTransition = (previousStatus, nextStatus) =>
  String(previousStatus || "").toUpperCase() !== "DISPATCHED" &&
  String(nextStatus || "").toUpperCase() === "DISPATCHED";

const queueDispatchedOrderAlert = ({
  queue,
  previousOrder,
  updatedOrder,
  changedBy,
  allowedOrderIds = null,
}) => {
  if (!queue || !previousOrder || !updatedOrder) return;
  if (!isDispatchedTransition(previousOrder?.orderStatus, updatedOrder?.orderStatus)) return;
  const oid = String(updatedOrder?._id || previousOrder?._id || "").trim();
  if (!oid || queue.has(oid)) return;
  if (allowedOrderIds && !allowedOrderIds.has(oid)) return;
  const plain = updatedOrder?.toObject ? updatedOrder.toObject() : updatedOrder;
  queue.set(oid, {
    order: plain,
    changedBy: changedBy || "Unknown",
  });
};

const fireQueuedDispatchedOrderAlerts = (queue) => {
  if (!queue || queue.size === 0) return;
  const items = Array.from(queue.values());
  (async () => {
    try {
      const { sendOrderDispatchedAlert } = await import("../services/whatsappAlertService.js");
      for (const item of items) {
        await sendOrderDispatchedAlert(item.order, item.changedBy);
      }
    } catch (e) {
      console.error("whatsapp-alert dispatch DISPATCHED transition:", e?.message || e);
    }
  })();
};
// Helper to validate quantities
const sumCratePlantCount = (crates) =>
  (Array.isArray(crates) ? crates : []).reduce(
    (sum, crate) => sum + Number(crate.plantCount ?? crate.quantity ?? 0),
    0
  );

const validateQuantities = (plantsDetails) => {
  for (const plant of plantsDetails || []) {
    const pickupDetails = Array.isArray(plant.pickupDetails) ? plant.pickupDetails : [];
    const crates = Array.isArray(plant.crates) ? plant.crates : [];
    const plantQty = Number(plant.quantity) || 0;

    const pickupTotal = pickupDetails.reduce(
      (sum, detail) => sum + Number(detail.quantity || 0),
      0
    );

    // Shed pickup lines with real qty must match plant total
    if (pickupDetails.length > 0 && pickupTotal > 0) {
      if (pickupTotal !== plantQty) {
        throw new AppError(
          `Pickup details total (${pickupTotal}) doesn't match plant quantity (${plantQty}) for ${plant.name}`,
          400
        );
      }
      continue;
    }

    // Office dispatch — crate plantCount includes free plants on full crates.
    // plant.quantity stays the billed order qty.
    if (plantQty > 0 && !crateTotalsMatchBilledQuantity(plantQty, crates)) {
      const cratePlantTotal = sumCratePlantCount(crates);
      throw new AppError(
        `Crate plant total (${cratePlantTotal}) doesn't match plant quantity (${plantQty}) for ${plant.name}`,
        400
      );
    }
  }
};

/** Highest numeric transportId. Used only when the newest row is not numeric. */
const maxNumericTransportId = async () => {
  const [row] = await Dispatch.aggregate([
    {
      $group: {
        _id: null,
        maxId: {
          $max: {
            $convert: {
              input: "$transportId",
              to: "long",
              onError: 0,
              onNull: 0,
            },
          },
        },
      },
    },
  ]);
  const maxId = Number(row?.maxId);
  return Number.isFinite(maxId) && maxId > 0 ? maxId : 0;
};

/**
 * Next transportId from recent dispatches (indexed createdAt), not a full collection load.
 * Instant rows use INSTANT-* ids, so the single newest row is often not numeric.
 * Unique index on transportId rejects a race; a few exists() probes walk past collisions.
 */
const generateTransportId = async () => {
  const recent = await Dispatch.find({ isDeleted: false })
    .sort({ createdAt: -1 })
    .select("transportId")
    .limit(40)
    .lean();

  let base = 0;
  for (const row of recent) {
    const id = String(row?.transportId || "").trim();
    if (!/^\d+$/.test(id)) continue;
    const n = Number(id);
    if (n > base) base = n;
  }
  if (!base) {
    base = await maxNumericTransportId();
  }

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = String(base + 1 + attempt);
    const taken = await Dispatch.exists({ transportId: candidate });
    if (!taken) return candidate;
  }

  base = await maxNumericTransportId();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = String(base + 1 + attempt);
    const taken = await Dispatch.exists({ transportId: candidate });
    if (!taken) return candidate;
  }

  throw new AppError("Unable to generate unique transport ID after multiple attempts", 500);
};

/** Defer DISPATCHED + DC while linked Ram Agri inputs are still PENDING_LOAD. */
const resolveDispatchedStatusWithAgriGuard = async ({
  orderId,
  proposedStatus,
  newRemaining,
  session,
}) => {
  const normalizedStatus = String(proposedStatus || "").toUpperCase();
  if (normalizedStatus !== "DISPATCHED" || newRemaining !== 0) {
    return { orderStatus: proposedStatus, canAssignDc: false };
  }
  if (await hasPendingLinkedAgriLoadForOrder(orderId, session)) {
    return { orderStatus: "DISPATCH_PROCESS", canAssignDc: false };
  }
  return { orderStatus: proposedStatus, canAssignDc: true };
};

const linkedAgriLoadSatisfiedForNursery = isLinkedAgriLoadSatisfied;

const markLinkedAgriLoadedForDispatch = async ({
  orderIds = [],
  user = null,
  dispatchRequest = {},
  dispatchId = null,
  session = null,
}) => {
  const normalizedOrderIds = (Array.isArray(orderIds) ? orderIds : [])
    .filter((id) => mongoose.isValidObjectId(String(id)))
    .map((id) => new mongoose.Types.ObjectId(String(id)));
  if (!normalizedOrderIds.length) return;

  const linkedOrders = await AgriSalesOrder.find({
    linkedNurseryOrderId: { $in: normalizedOrderIds },
    orderStatus: { $nin: ["CANCELLED", "REJECTED"] },
  }).session(session);

  if (!linkedOrders.length) return;

  const performedBy = user?._id || user?.id || null;
  const performedByName = user?.name || "Unknown";

  for (const linkedOrder of linkedOrders) {
    if (linkedAgriLoadSatisfiedForNursery(linkedOrder)) continue;
    linkedOrder.agriLoadStatus = "LOADED";
    linkedOrder.loadedAt = new Date();
    linkedOrder.loadedBy = performedBy;
    if (!Array.isArray(linkedOrder.activityLog)) linkedOrder.activityLog = [];
    linkedOrder.activityLog.push({
      action: "DISPATCH_UPDATED",
      description: `Auto-marked LOADED from plant dispatch${dispatchId ? ` #${dispatchId}` : ""}.`,
      performedBy,
      performedByName,
      metadata: {
        agriLoadStatus: "LOADED",
        loadedAt: linkedOrder.loadedAt,
        source: "PLANT_DISPATCH",
        dispatchId: dispatchId || null,
        driverName: dispatchRequest?.driverName || "",
        driverMobile: dispatchRequest?.driverMobile || "",
        vehicleName: dispatchRequest?.vehicleName || "",
      },
    });
    await linkedOrder.save({ session });
  }
};

const createDispatch = catchAsync(async (req, res, next) => {
  const startedAt = Date.now();
  let session = null;
  let committed = false;

  req._orderEditAlertQueue = [];
  const voiceFeedbackOrderIds = [];
  const dispatchedAlertQueue = new Map();

  try {
    const dispatchRequest = { ...req.body };
    const expectedNurseryGlobal =
      dispatchRequest.expectedNursery != null &&
      String(dispatchRequest.expectedNursery).trim() !== ""
        ? String(dispatchRequest.expectedNursery).trim()
        : "";
    if (dispatchRequest.expectedNursery !== undefined) {
      delete dispatchRequest.expectedNursery;
    }
    // Always keep linked Ram Agri loading as an explicit/manual step.
    // Plant dispatch must not auto-flip agriLoadStatus to LOADED.
    const autoMarkLinkedAgriLoaded = false;
    if (dispatchRequest.autoMarkLinkedAgriLoaded !== undefined) {
      delete dispatchRequest.autoMarkLinkedAgriLoaded;
    }
    const readyDispatchGroupId = dispatchRequest.readyDispatchGroupId;
    if (readyDispatchGroupId !== undefined) {
      delete dispatchRequest.readyDispatchGroupId;
    }
    const freightSlipInput =
      dispatchRequest.freightSlip && typeof dispatchRequest.freightSlip === "object"
        ? dispatchRequest.freightSlip
        : null;
    delete dispatchRequest.freightSlip;
    delete dispatchRequest.freightSlipId;

    const groupIdOk =
      readyDispatchGroupId &&
      mongoose.isValidObjectId(String(readyDispatchGroupId));

    // Reads that do not need the transaction. Transport id used to load every dispatch row.
    const [fleetGroup, pendingLinkedAgriOrders, transportId] = await Promise.all([
      groupIdOk
        ? ReadyDispatchGroup.findById(readyDispatchGroupId).lean()
        : Promise.resolve(null),
      getPendingLinkedAgriLoads(dispatchRequest.orderIds),
      generateTransportId(),
    ]);

    if (fleetGroup) {
      if (!dispatchRequest.vehicleId && fleetGroup.vehicleId) {
        dispatchRequest.vehicleId = fleetGroup.vehicleId;
      }
      if (!dispatchRequest.driverId && fleetGroup.driverId) {
        dispatchRequest.driverId = fleetGroup.driverId;
      }
      if (!dispatchRequest.ownerId && fleetGroup.ownerId) {
        dispatchRequest.ownerId = fleetGroup.ownerId;
      }
      dispatchRequest.vehicleName =
        dispatchRequest.vehicleName || fleetGroup.vehicleName || "";
      dispatchRequest.vehicleNumber =
        dispatchRequest.vehicleNumber || fleetGroup.vehicleNumber || "";
      dispatchRequest.driverName =
        dispatchRequest.driverName || fleetGroup.driverName || "";
      dispatchRequest.driverMobile =
        dispatchRequest.driverMobile || fleetGroup.driverMobile || "";
      dispatchRequest.routeId =
        dispatchRequest.routeId || fleetGroup.routeId || "";
      dispatchRequest.routeNotes =
        dispatchRequest.routeNotes || fleetGroup.routeNotes || "";
      dispatchRequest.driverRemark =
        dispatchRequest.driverRemark || fleetGroup.driverRemark || "";
      dispatchRequest.vehicleRemark =
        dispatchRequest.vehicleRemark || fleetGroup.vehicleRemark || "";
      if (!dispatchRequest.name?.trim()) {
        dispatchRequest.name =
          fleetGroup.notes?.trim() || fleetGroup.groupCode || "";
      }
    }

    const [vehicle, driver] = await Promise.all([
      dispatchRequest.vehicleId &&
      mongoose.isValidObjectId(String(dispatchRequest.vehicleId))
        ? Vehicle.findById(dispatchRequest.vehicleId)
            .select("name number ownerId driverName driverMobile")
            .lean()
        : Promise.resolve(null),
      dispatchRequest.driverId &&
      mongoose.isValidObjectId(String(dispatchRequest.driverId))
        ? VehicleDriver.findById(dispatchRequest.driverId)
            .select("name mobile")
            .lean()
        : Promise.resolve(null),
    ]);

    if (vehicle) {
      dispatchRequest.vehicleName = dispatchRequest.vehicleName || vehicle.name || "";
      dispatchRequest.vehicleNumber = dispatchRequest.vehicleNumber || vehicle.number || "";
      if (!dispatchRequest.ownerId && vehicle.ownerId) {
        dispatchRequest.ownerId = vehicle.ownerId;
      }
      if (!dispatchRequest.driverName) {
        dispatchRequest.driverName = vehicle.driverName || "";
        dispatchRequest.driverMobile = dispatchRequest.driverMobile || vehicle.driverMobile || "";
      }
    }
    if (driver) {
      dispatchRequest.driverName = dispatchRequest.driverName || driver.name || "";
      dispatchRequest.driverMobile = dispatchRequest.driverMobile || driver.mobile || "";
    }

    dispatchRequest.transportId = transportId;

    session = await mongoose.startSession();
    session.startTransaction();

    const requestedDetails = Array.isArray(dispatchRequest.orderDispatchDetails)
      ? dispatchRequest.orderDispatchDetails
      : [];
    const orderIdStrings = [
      ...new Set(
        [...(dispatchRequest.orderIds || []), ...requestedDetails.map((d) => d.orderId)]
          .filter(Boolean)
          .map(String)
      ),
    ];
    const loadedOrders = orderIdStrings.length
      ? await Order.find({ _id: { $in: orderIdStrings } })
          .populate({
            path: "plantName",
            select: "name subtypes.name freePlantsPerCrate",
          })
          .session(session)
          .lean()
      : [];

    // BE recalculates crate/plant targets; office shade assignments kept from client.
    await rebuildDispatchTargets({
      dispatchRequest,
      session,
      orders: loadedOrders,
    });
    validateQuantities(dispatchRequest.plantsDetails);

    const dispatch = await Dispatch.create([dispatchRequest], { session });

    const splitDetails = Array.isArray(dispatchRequest.orderDispatchDetails)
      ? dispatchRequest.orderDispatchDetails
      : [];
    const orderById = new Map(loadedOrders.map((order) => [String(order._id), order]));

    // One bulkWrite for every order. Same qty, status, and history as the per-order path.
    if (splitDetails.length > 0) {
      await applyCreateDispatchOrderUpdates({
        rows: splitDetails,
        orderById,
        dispatchId: dispatch[0]._id,
        expectedNursery: expectedNurseryGlobal,
        driverName: dispatchRequest.driverName || "",
        vehicleName: dispatchRequest.vehicleName || "",
        req,
        session,
      });
    } else {
      // Legacy behavior: update all orders to DISPATCH_PROCESS (filter fixes previous status)
      await Order.updateMany(
        { _id: { $in: dispatchRequest.orderIds }, orderStatus: "FARM_READY" },
        {
          $set: {
            orderStatus: "DISPATCH_PROCESS",
            currentDispatchId: dispatch[0]._id,
            ...(expectedNurseryGlobal ? { expectedNursery: expectedNurseryGlobal } : {}),
          },
          $push: {
            statusChanges: {
              previousStatus: "FARM_READY",
              newStatus: "DISPATCH_PROCESS",
              ...(req.user?._id && { changedBy: req.user._id }),
              reason: "dispatch:create_dispatch_legacy_farm_ready_bulk",
            },
          },
        },
        { session }
      );
    }

    if (
      readyDispatchGroupId &&
      mongoose.isValidObjectId(String(readyDispatchGroupId))
    ) {
      await ReadyDispatchGroup.findByIdAndUpdate(
        readyDispatchGroupId,
        {
          $set: {
            convertedDispatchId: dispatch[0]._id,
            status: "DISPATCHED",
          },
        },
        { session }
      );
    }

    if (autoMarkLinkedAgriLoaded && pendingLinkedAgriOrders.length > 0) {
      await markLinkedAgriLoadedForDispatch({
        orderIds: dispatchRequest.orderIds,
        user: req.user,
        dispatchRequest,
        dispatchId: dispatch[0]._id,
        session,
      });
    }

    let freightSlip = null;
    if (freightSlipInput) {
      freightSlip = await saveTentative({
        dispatchId: dispatch[0]._id,
        input: freightSlipInput,
        user: req.user,
        source: "WEB",
        session,
      });
    }

    await session.commitTransaction();
    committed = true;
    fireOrderEditWhatsAppAlerts(
      req._orderEditAlertQueue,
      req.user?.name || req.user?.email || "Unknown"
    );
    delete req._orderEditAlertQueue;

    if (voiceFeedbackOrderIds.length > 0) {
      (async () => {
        try {
          const { ensureFeedbackCallForOrder } = await import("../services/feedbackCallScheduling.js");
          for (const oid of voiceFeedbackOrderIds) {
            const o = await Order.findById(oid).lean();
            if (o) await ensureFeedbackCallForOrder(o, { isInstantDispatch: false });
          }
        } catch (e) {
          console.error("voice-feedback dispatch createDispatch:", e?.message || e);
        }
      })();
    }

    // WhatsApp dispatch alert — fire-and-forget, never blocks the API response
    (async () => {
      try {
        const { sendLinkedAgriAlert } = await import("../services/whatsappAlertService.js");

        const dispatchDocForAlert = dispatch[0]?.toObject ? dispatch[0].toObject() : dispatch[0];
        const resolvedVehicleName =
          dispatchRequest.vehicleName || dispatchDocForAlert?.vehicleName || "";
        const resolvedVehicleNumber =
          dispatchRequest.vehicleNumber || dispatchDocForAlert?.vehicleNumber || "";
        const resolvedDriverName =
          dispatchRequest.driverName || dispatchDocForAlert?.driverName || "";
        const resolvedDriverMobile =
          dispatchRequest.driverMobile || dispatchDocForAlert?.driverMobile || "";

        // Linked Ram Agri inputs are manual: send one-click "mark loaded" alert while pending.
        if (pendingLinkedAgriOrders.length > 0) {
          const { mapLinkedAgriOrdersForAlert } = await import("../services/whatsappAlertService.js");
          const products = [
            ...new Set(
              pendingLinkedAgriOrders
                .map((o) => o?.productName || o?.lineItems?.[0]?.name || "")
                .filter(Boolean)
            ),
          ];
          await sendLinkedAgriAlert({
            linkedCount: pendingLinkedAgriOrders.length,
            products,
            linkedOrders: mapLinkedAgriOrdersForAlert(pendingLinkedAgriOrders),
            vehicleName: resolvedVehicleName,
            vehicleNumber: resolvedVehicleNumber,
            driverName: resolvedDriverName,
            loadedBy: req.user?.name || req.user?.email || "Unknown",
            actorPhone: req.user?.phoneNumber || "",
          });
        }
      } catch (e) {
        console.error("whatsapp-alert dispatch createDispatch:", e?.message || e);
      }
    })();

    const dispatchDoc = dispatch[0]?.toObject ? dispatch[0].toObject() : dispatch[0];
    const stillPendingLinkedAgri =
      pendingLinkedAgriOrders.length > 0 && !autoMarkLinkedAgriLoaded;
    const warningOrderRefs = Array.from(
      new Set(
        (stillPendingLinkedAgri ? pendingLinkedAgriOrders : [])
          .map((o) => String(o?.linkedNurseryOrderCode || o?.linkedNurseryOrderId || "").trim())
          .filter(Boolean)
      )
    );
    const responsePayload = {
      ...dispatchDoc,
      createDurationMs: Date.now() - startedAt,
      ...(freightSlip ? { freightSlipId: freightSlip._id, freightSlip } : {}),
      linkedAgriLoadWarning:
        stillPendingLinkedAgri
          ? {
              isPending: true,
              pendingCount: pendingLinkedAgriOrders.length,
              linkedNurseryOrderRefs: warningOrderRefs,
              message:
                "Dispatch created. Linked Agri Inputs are still pending load from Ram Agri dispatch flow; resolve from Agri Inputs dashboard.",
            }
          : {
              isPending: false,
              pendingCount: 0,
              linkedNurseryOrderRefs: [],
            },
    };

    import("../utility/dispatchFleetNotify.js")
      .then(({ notifyDispatchCreated }) => notifyDispatchCreated(dispatchDoc, freightSlip))
      .catch((e) => console.error("dispatch notify createDispatch:", e?.message || e));

    console.log("[createDispatch]", {
      ms: responsePayload.createDurationMs,
      orders: (dispatchRequest.orderIds || []).length,
      transportId: dispatchRequest.transportId,
    });

    res.status(201).json(
      generateResponse(
        "Success",
        "Dispatch created successfully and orders updated",
        responsePayload
      )
    );
  } catch (error) {
    if (session && !committed) {
      try {
        await session.abortTransaction();
      } catch (abortErr) {
        console.error("createDispatch abort:", abortErr?.message || abortErr);
      }
    }
    next(error);
  } finally {
    if (session) session.endSession();
  }
});

const computeCurrentDispatchIdAfterHistoryChange = (historyArray, dispatchOid) => {
  const hist = Array.isArray(historyArray)
    ? historyArray.filter(
        (e) => e?.dispatchId && String(e.dispatchId) !== String(dispatchOid)
      )
    : [];
  if (!hist.length) return null;
  const latest = hist.reduce((best, cur) => {
    const bd = new Date(best?.date || 0).getTime();
    const cd = new Date(cur?.date || 0).getTime();
    return cd >= bd ? cur : best;
  });
  return latest?.dispatchId || null;
};

/** Revert order after dispatch cancel/delete — status FARM_READY when fully restored. */
const applyDispatchCancelOrderRevert = async ({
  order,
  orderId,
  restoredRemaining,
  dispatchOid,
  nextCurrent,
  session,
  userId,
  req,
  contextLabel,
  pullDispatchId = null,
  ordersWritten = null,
}) => {
  const { setFields, unsetFields } = await buildDispatchCancelRevertSet(
    order,
    restoredRemaining,
    session,
    userId
  );
  await voidDcWhenDispatchLeavesOrder({
    order,
    nextStatus: setFields.orderStatus,
    dispatchId: dispatchOid,
    userId,
    session,
    reason: contextLabel ? `dispatch:${contextLabel}` : "dispatch:cancel",
  });
  setFields.currentDispatchId = nextCurrent ?? null;
  if (
    ordersWritten &&
    String(order.vehicleLoadedDispatchId || "") === String(dispatchOid)
  ) {
    setFields.vehicleLoaded = false;
  }

  const updateOperation = { $set: setFields };
  if (unsetFields && Object.keys(unsetFields).length > 0) {
    updateOperation.$unset = { ...(updateOperation.$unset || {}), ...unsetFields };
  }
  if (pullDispatchId) {
    updateOperation.$pull = { dispatchHistory: { dispatchId: pullDispatchId } };
  }

  await updateOrderWithLedgerSync({
    orderId,
    existingDoc: order,
    session,
    userId,
    req,
    contextLabel,
    updateOperation,
  });
  ordersWritten?.add(String(orderId));
};

const normalizePlantsDetailsBody = (plantsDetailsRaw) => {
  if (!Array.isArray(plantsDetailsRaw)) return null;
  return plantsDetailsRaw.map((plant) => ({
    ...plant,
    totalPlants: plant.pickupDetails.reduce(
      (sum, detail) => sum + detail.quantity,
      0
    ),
    pickupDetails: plant.pickupDetails.map((pickup) => ({
      ...pickup,
      cavity:
        typeof pickup.cavity === "string"
          ? new mongoose.Types.ObjectId(pickup.cavity)
          : pickup.cavity,
    })),
    crates: plant.crates.map((crate) => ({
      ...crate,
      cavity:
        typeof crate.cavity === "string"
          ? new mongoose.Types.ObjectId(crate.cavity)
          : crate.cavity,
      cavityName: crate.cavityName,
      crateCount: crate.crateDetails.reduce(
        (sum, detail) => sum + detail.crateCount,
        0
      ),
      plantCount: crate.crateDetails.reduce(
        (sum, detail) => sum + detail.plantCount,
        0
      ),
      crateDetails: crate.crateDetails,
    })),
  }));
};

const normalizeCellToOrderIdString = (cell) => {
  if (cell == null) return "";
  if (typeof cell === "object" && cell._id != null) return String(cell._id);
  return String(cell);
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Shown when :id does not resolve to an active dispatch document. */
const DISPATCH_LOOKUP_NOT_FOUND =
  "No active dispatch matches this id. Use the dispatch _id or transportId from the vehicles list, or an order id on that vehicle. Removed vehicles are not available.";

/**
 * Resolve a dispatch by Mongo `_id`, `transportId`, or an order `_id` on that vehicle
 * (clients sometimes pass order id). Excludes soft-deleted rows — same scope as GET list.
 */
const findDispatchDocumentFlexible = async (idParam, session = null) => {
  let raw = String(idParam ?? "").trim();
  if (!raw) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* ignore */
  }

  const withSession = (q) => (session ? q.session(session) : q);
  const active = { isDeleted: { $ne: true } };

  let doc = await withSession(Dispatch.findById(raw));
  if (doc?.isDeleted) doc = null;
  if (doc) return doc;

  doc = await withSession(Dispatch.findOne({ transportId: raw, ...active }));
  if (doc) return doc;

  doc = await withSession(
    Dispatch.findOne({
      transportId: new RegExp(`^${escapeRegex(raw)}$`, "i"),
      ...active,
    })
  );
  if (doc) return doc;

  doc = await withSession(Dispatch.findOne({ routeId: raw, ...active }));
  if (doc) return doc;

  if (mongoose.isValidObjectId(raw)) {
    const oid = new mongoose.Types.ObjectId(raw);
    doc = await withSession(
      Dispatch.findOne({
        ...active,
        $or: [{ orderIds: oid }, { afterDispatchedOrderIds: oid }],
      })
    );
  }

  return doc || null;
};

// Update dispatch controller — keeps Order docs in sync (remaining, history, status, ledger).
/** Keep slip, trip, order history, and an unpaid driver bill on the new driver/vehicle. */
async function syncDispatchFleetIdentity(updated, session, skipOrderIds = null) {
  const dispatchOid = updated._id;
  const driverName = updated.driverName || "";
  const driverMobile = updated.driverMobile || "";
  const vehicleName = updated.vehicleName || "";
  const vehicleNumber = updated.vehicleNumber || "";
  const vehicleId = updated.vehicleId || null;
  const driverId = updated.driverId || null;
  const ownerId = updated.ownerId || null;

  await FreightSlip.updateMany(
    { dispatchId: dispatchOid },
    { $set: { driverName, driverMobile, vehicleName, vehicleNumber } },
    { session }
  );

  const tripSet = {
    driverName,
    driverContact: driverMobile,
    vehicleName,
    vehicleNumber,
  };
  if (vehicleId) tripSet.vehicleId = vehicleId;
  await Trip.updateMany({ dispatchId: dispatchOid }, { $set: tripSet }, { session });

  const orderIds = (updated.orderIds || [])
    .map((id) => (id && id._id ? id._id : id))
    .filter((id) => id && !skipOrderIds?.has(String(id)));
  if (orderIds.length) {
    await Order.updateMany(
      { _id: { $in: orderIds } },
      {
        $set: {
          "dispatchHistory.$[leg].driverName": driverName,
          "dispatchHistory.$[leg].vehicleName": vehicleName,
        },
      },
      { arrayFilters: [{ "leg.dispatchId": dispatchOid }], session }
    );
  }

  const payment = await DriverPayment.findOne({ dispatchId: dispatchOid }).session(session);
  const paid = Number(payment?.paidAmount) || 0;
  const hasReceipts = Array.isArray(payment?.payments) && payment.payments.length > 0;
  if (!payment || paid > 0 || hasReceipts) return;

  let ownerName = "";
  if (ownerId) {
    const owner = await VehicleOwner.findById(ownerId).select("name").session(session).lean();
    ownerName = owner?.name || "";
  }
  payment.vehicleId = vehicleId;
  payment.vehicleName = vehicleName;
  payment.vehicleNumber = vehicleNumber;
  payment.ownerId = ownerId;
  payment.ownerName = ownerName;
  payment.driverId = driverId;
  payment.driverName = driverName;
  payment.driverMobile = driverMobile;
  await payment.save({ session });
}

const TERMINAL_ORDER_STATUSES = new Set([
  "COMPLETED",
  "PARTIALLY_COMPLETED",
  "CANCELLED",
  "REJECTED",
]);

/** MongoDB will not retry a write inside a transaction. The caller has to. */
const isRetryableMongoWriteConflict = (error) => {
  const labels = error?.errorLabels || error?.errorResponse?.errorLabels || [];
  if (labels.includes("TransientTransactionError")) return true;
  const code = Number(error?.code ?? error?.errorResponse?.code);
  if (code === 112 || code === 251) return true;
  const message = String(error?.message || error?.errorResponse?.errmsg || "");
  return message.includes("Write conflict") || message.includes("yielding is disabled");
};

const expectedNurseryAssign = (order, patch) => {
  if (!patch) return {};
  if (TERMINAL_ORDER_STATUSES.has(String(order?.orderStatus || ""))) return {};
  return { expectedNursery: patch };
};

/** Same flag the shed sync would write, or null when the order already matches. */
const vehicleLoadedAssign = (order, dispatchOid, dispatchQuantity, shedLoadedQuantity) => {
  const need = Math.max(0, Number(dispatchQuantity) || 0);
  const loaded = Math.max(0, Number(shedLoadedQuantity) || 0);
  const isLoaded = need > 0 && loaded >= need;
  const already =
    Boolean(order?.vehicleLoaded) === isLoaded &&
    (!isLoaded ||
      (Number(order?.vehicleLoadedQuantity) === loaded &&
        String(order?.vehicleLoadedDispatchId || "") === String(dispatchOid)));
  if (already) return null;
  if (isLoaded) {
    return {
      vehicleLoaded: true,
      vehicleLoadedQuantity: loaded,
      vehicleLoadedDispatchId: dispatchOid,
      vehicleLoadedAt: new Date(),
    };
  }
  return { vehicleLoaded: false };
};

const updateDispatch = catchAsync(async (req, res, next) => {
  const { id } = req.params;

  const rawBody = { ...req.body };
  if (rawBody.transportId) {
    delete rawBody.transportId;
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  const session = await mongoose.startSession();
  session.startTransaction();
  const dispatchedAlertQueue = new Map();
  req._orderEditAlertQueue = [];
  let committed = false;

  try {
    const existing = await findDispatchDocumentFlexible(id, session);
    if (!existing) {
      throw new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404);
    }
    const dispatchOid = existing._id;
    const pendingLinkedAgriOrders = await getPendingLinkedAgriLoads(existing.orderIds || []);
    const pendingLinkedNurseryOrderIds = new Set(
      pendingLinkedAgriOrders
        .map((o) => String(o?.linkedNurseryOrderId || "").trim())
        .filter(Boolean)
    );

    if (existing.transportStatus === "DELIVERED") {
      const risky = ["orderIds", "orderDispatchDetails", "plantsDetails", "afterDispatchedOrderIds"];
      const touched = risky.filter((k) => rawBody[k] !== undefined);
      if (touched.length) {
        throw new AppError(
          "Cannot change orders or plant loads on a delivered dispatch. Only metadata (name / driver / vehicle) is allowed.",
          400
        );
      }
    }

    const raw = { ...rawBody };
    if (raw.plantsDetails) {
      raw.plantsDetails = normalizePlantsDetailsBody(raw.plantsDetails);
      validateQuantities(raw.plantsDetails);
    }
    const ordersWritten = new Set();
    const expectedNurseryPatch =
      raw.expectedNursery != null && String(raw.expectedNursery).trim() !== ""
        ? String(raw.expectedNursery).trim()
        : "";

    const oldOrderIds = (existing.orderIds || []).map((x) => String(x));

    const oldDetailsByOrder = new Map();
    (existing.orderDispatchDetails || []).forEach((row) => {
      if (row?.orderId) {
        oldDetailsByOrder.set(String(row.orderId), Number(row.dispatchQuantity) || 0);
      }
    });

    if (!oldDetailsByOrder.size && oldOrderIds.length) {
      for (const oidStr of oldOrderIds) {
        const o = await Order.findById(oidStr).session(session);
        if (!o) continue;
        const entry = (o.dispatchHistory || []).find(
          (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
        );
        if (entry) {
          oldDetailsByOrder.set(oidStr, Number(entry.quantity) || 0);
        }
      }
    }

    const inferredFromDetails = Array.isArray(raw.orderDispatchDetails)
      ? [
          ...new Set(
            raw.orderDispatchDetails
              .map((r) => (r?.orderId != null ? String(r.orderId) : ""))
              .filter((s) => mongoose.isValidObjectId(s))
          ),
        ]
      : [];

    const normalizedFromBody = Array.isArray(raw.orderIds)
      ? raw.orderIds
          .map(normalizeCellToOrderIdString)
          .filter((s) => mongoose.isValidObjectId(s))
      : null;

    const effectiveNewIds =
      normalizedFromBody !== null
        ? normalizedFromBody
        : inferredFromDetails.length
        ? inferredFromDetails
        : [...oldOrderIds];

    const newDetailsByOrder = new Map();
    const orderTotalByOrder = new Map();
    if (Array.isArray(raw.orderDispatchDetails)) {
      raw.orderDispatchDetails.forEach((row) => {
        if (row?.orderId != null) {
          newDetailsByOrder.set(
            String(row.orderId),
            Number(row.dispatchQuantity) || 0
          );
          if (row.orderTotal != null && row.orderTotal !== "") {
            const total = Math.floor(Number(row.orderTotal));
            if (Number.isFinite(total) && total >= 1) {
              orderTotalByOrder.set(String(row.orderId), total);
            }
          }
        }
      });
    }

    const newIdSet = new Set(effectiveNewIds);
    const oldIdSet = new Set(oldOrderIds);

    // --- Empty roster: delete dispatch and revert all orders tied to it ---
    if (!effectiveNewIds.length) {
      const revertIds = [...new Set([...oldOrderIds])];
      for (const oidStr of revertIds) {
        const order = await Order.findById(oidStr).session(session);
        if (!order) continue;
        const entry = (order.dispatchHistory || []).find(
          (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
        );
        if (entry) {
          const restored =
            orderRemainingOrBookable(order) + (Number(entry.quantity) || 0);
          const histAfter = (order.dispatchHistory || []).filter(
            (h) =>
              !h?.dispatchId || String(h.dispatchId) !== String(dispatchOid)
          );
          const nextCurrent =
            String(order.currentDispatchId || "") === String(dispatchOid)
              ? computeCurrentDispatchIdAfterHistoryChange(histAfter, dispatchOid)
              : order.currentDispatchId;

          await applyDispatchCancelOrderRevert({
            order,
            orderId: oidStr,
            restoredRemaining: restored,
            dispatchOid,
            nextCurrent,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "update_dispatch_delete_all_revert",
            pullDispatchId: dispatchOid,
            ordersWritten,
          });
        } else if (String(order.currentDispatchId || "") === String(dispatchOid)) {
          await applyDispatchCancelOrderRevert({
            order,
            orderId: oidStr,
            restoredRemaining: orderRemainingOrBookable(order),
            dispatchOid,
            nextCurrent: null,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "update_dispatch_delete_all_clear_current",
            ordersWritten,
          });
        }
      }

      await Dispatch.deleteOne({ _id: dispatchOid }).session(session);
      await session.commitTransaction();
      committed = true;
      return res.status(200).json(
        generateResponse("Success", "Dispatch removed (no orders left)", {
          deleted: true,
          dispatchId: String(dispatchOid),
        })
      );
    }

    // Load every order this save will keep BEFORE any write. Rebuild must
    // reuse these docs: querying an order again after updating it in the
    // same transaction throws "Write conflict ... yielding is disabled".
    const ordersKept = effectiveNewIds.length
      ? await Order.find({ _id: { $in: effectiveNewIds } })
          .populate({
            path: "plantName",
            select: "name subtypes.name freePlantsPerCrate",
          })
          .session(session)
      : [];
    const orderKeptById = new Map(ordersKept.map((order) => [String(order._id), order]));
    const rebuildOrderById = new Map();
    const rememberOrderForRebuild = (before, updated) => {
      if (!updated?._id) return;
      const plain = typeof updated.toObject === "function" ? updated.toObject() : { ...updated };
      if (before?.plantName) plain.plantName = before.plantName;
      if (plain.cavity == null && before?.cavity != null) plain.cavity = before.cavity;
      rebuildOrderById.set(String(plain._id), plain);
    };

    // --- Removed orders ---
    for (const oldId of oldOrderIds) {
      if (newIdSet.has(oldId)) continue;
      const order = await Order.findById(oldId).session(session);
      if (!order) continue;
      const entry = (order.dispatchHistory || []).find(
        (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
      );
      const fallbackQty = oldDetailsByOrder.get(oldId) || 0;
      const qty = entry ? Number(entry.quantity) || 0 : fallbackQty;

      if (!entry && !qty) {
        if (String(order.currentDispatchId || "") === String(dispatchOid)) {
          await applyDispatchCancelOrderRevert({
            order,
            orderId: oldId,
            restoredRemaining: orderRemainingOrBookable(order),
            dispatchOid,
            nextCurrent: null,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "update_dispatch_remove_order_no_hist",
            ordersWritten,
          });
        }
        continue;
      }

      const restored = orderRemainingOrBookable(order) + qty;
      const histAfter = (order.dispatchHistory || []).filter(
        (h) => !h?.dispatchId || String(h.dispatchId) !== String(dispatchOid)
      );
      const nextCurrent =
        String(order.currentDispatchId || "") === String(dispatchOid)
          ? computeCurrentDispatchIdAfterHistoryChange(histAfter, dispatchOid)
          : order.currentDispatchId;

      await applyDispatchCancelOrderRevert({
        order,
        orderId: oldId,
        restoredRemaining: restored,
        dispatchOid,
        nextCurrent,
        session,
        userId: req.user?._id,
        req,
        contextLabel: "update_dispatch_remove_order",
        pullDispatchId: entry ? dispatchOid : null,
        ordersWritten,
      });
    }

    // --- New orders added on edit ---
    const newOrderById = orderKeptById;

    for (const newId of effectiveNewIds) {
      if (oldIdSet.has(newId)) continue;
      const newQty = newDetailsByOrder.get(newId);
      if (!newQty || newQty <= 0) {
        throw new AppError(
          `dispatchQuantity is required for newly added order ${newId}`,
          400
        );
      }
      const order = newOrderById.get(String(newId));
      if (!order) throw new AppError(`Order not found: ${newId}`, 404);
      const { currentRemaining } = assertDispatchQuantityAllowed(order, newQty, req);
      const newRemaining = currentRemaining - newQty;
      let extraPlants = 0;
      if (canDispatchBeyondRemaining(req) && newQty > currentRemaining) {
        extraPlants = newQty - currentRemaining;
      }
      let newStatus = orderStatusFromRemaining(order, newRemaining);
      const agriDcGuard = await resolveDispatchedStatusWithAgriGuard({
        orderId: newId,
        proposedStatus: newStatus,
        newRemaining,
        session,
      });
      newStatus = agriDcGuard.orderStatus;
      const preAssignedInv = String(order.deliveryChallanInvoiceNumber || "").trim();
      const officialSet = {};
      const legInvoice = preAssignedInv;
      const dispatchHistoryEntry = {
        date: new Date(),
        quantity: newQty,
        dispatchId: dispatchOid,
        remainingAfterDispatch: newRemaining,
        processedBy: req.user ? req.user._id : null,
        driverName: raw.driverName ?? existing.driverName ?? "",
        vehicleName: raw.vehicleName ?? existing.vehicleName ?? "",
        ...(legInvoice ? { invoiceNumber: legInvoice } : {}),
      };
      const setUpdateDispatchAdd = {
        remainingPlants: newRemaining,
        orderStatus: newStatus,
        currentDispatchId: dispatchOid,
        ...officialSet,
      };
      if (extraPlants > 0) {
        setUpdateDispatchAdd.additionalPlants =
          Number(order.additionalPlants || 0) + extraPlants;
      }
      Object.assign(
        setUpdateDispatchAdd,
        expectedNurseryAssign(order, expectedNurseryPatch),
        vehicleLoadedAssign(order, dispatchOid, newQty, 0) || {}
      );
      const updatedOrder = await updateOrderWithLedgerSync({
        orderId: newId,
        existingDoc: order,
        session,
        userId: req.user?._id,
          req,
        contextLabel: "update_dispatch_add_order",
        skipPlantGap: true,
        updateOperation: {
          $set: setUpdateDispatchAdd,
          $push: { dispatchHistory: dispatchHistoryEntry },
        },
      });
      queueDispatchedOrderAlert({
        queue: dispatchedAlertQueue,
        previousOrder: order,
        updatedOrder,
        changedBy: req.user?.name || req.user?.email || "Unknown",
        allowedOrderIds: pendingLinkedNurseryOrderIds,
      });
      ordersWritten.add(String(newId));
      rememberOrderForRebuild(order, updatedOrder);
    }

    // --- Kept orders: quantity adjustments for this dispatch ---
    for (const oidStr of effectiveNewIds) {
      if (!oldIdSet.has(oidStr)) continue;
      const newQty = newDetailsByOrder.get(oidStr);
      if (newQty == null) continue;
      const oldQty = oldDetailsByOrder.get(oidStr) ?? 0;
      const delta = newQty - oldQty;
      const requestedTotal = orderTotalByOrder.get(oidStr);
      const currentTotal = bookablePlantsTotal(orderKeptById.get(oidStr) || {});
      const totalChanges = requestedTotal != null && requestedTotal !== currentTotal;
      if (delta === 0 && !totalChanges) continue;

      const order = orderKeptById.get(oidStr);
      if (!order) throw new AppError(`Order not found: ${oidStr}`, 404);
      const entry = (order.dispatchHistory || []).find(
        (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
      );
      if (!entry) {
        throw new AppError(
          `Cannot adjust dispatch quantity: no dispatch history for order ${oidStr} on this dispatch`,
          400
        );
      }

      const currentRemaining = orderRemainingOrBookable(order);
      let extraPlants = 0;
      let newRemaining = currentRemaining - delta;
      let nextBooked = null;
      let nextAdditional = null;
      let droppedDispatchIds = [];

      if (requestedTotal != null) {
        if (newQty > requestedTotal) {
          throw new AppError(
            `Dispatch quantity ${newQty} is above order total ${requestedTotal} for order ${order.orderId}. Nothing was saved.`,
            400
          );
        }
        const otherDispatches = await Dispatch.find({
          _id: { $ne: dispatchOid },
          orderIds: order._id,
        }).session(session);
        let excess = newQty - requestedTotal;
        const otherLegs = otherDispatches.map((other) => {
          const row = (other.orderDispatchDetails || []).find(
            (d) => String(d.orderId) === oidStr
          );
          const qty = Math.max(0, Number(row?.dispatchQuantity) || 0);
          excess += qty;
          return {
            other,
            qty,
            loaded: Math.max(0, Number(row?.shedLoadedQuantity) || 0),
          };
        });
        otherLegs.sort((a, b) => a.loaded - b.loaded || a.qty - b.qty);
        for (const leg of otherLegs) {
          if (excess <= 0) break;
          const free = leg.qty - leg.loaded;
          if (free <= 0) continue;
          const cut = Math.min(free, excess);
          const nextQty = leg.qty - cut;
          excess -= cut;
          if (nextQty <= 0) {
            const stillThere = (leg.other.orderIds || []).some((id) => String(id) !== oidStr);
            if (!stillThere) {
              await Dispatch.deleteOne({ _id: leg.other._id }).session(session);
            } else {
              await Dispatch.updateOne(
                { _id: leg.other._id },
                {
                  $pull: {
                    orderIds: order._id,
                    orderDispatchDetails: { orderId: order._id },
                  },
                },
                { session }
              );
            }
            droppedDispatchIds.push(String(leg.other._id));
          } else {
            const updatedOther = await Dispatch.updateOne(
              { _id: leg.other._id, "orderDispatchDetails.orderId": order._id },
              { $set: { "orderDispatchDetails.$.dispatchQuantity": nextQty } },
              { session }
            );
            if (!updatedOther.modifiedCount) {
              throw new AppError(
                `Could not reduce order ${order.orderId} on the other vehicle. Nothing was saved.`,
                500
              );
            }
          }
        }
        if (excess > 0) {
          throw new AppError(
            `Cannot set order ${order.orderId} total to ${requestedTotal}. ${excess} plants are already loaded on another vehicle.`,
            400
          );
        }
        let booked = Math.max(0, Number(order.numberOfPlants) || 0);
        let extra = Math.max(0, Number(order.additionalPlants) || 0);
        const current = booked + extra;
        if (requestedTotal < current) {
          const cut = current - requestedTotal;
          const fromExtra = Math.min(extra, cut);
          extra -= fromExtra;
          booked = Math.max(0, booked - (cut - fromExtra));
        } else if (requestedTotal > current) {
          extra += requestedTotal - current;
        }
        if (booked + extra !== requestedTotal) {
          throw new AppError(
            `Order total did not reach ${requestedTotal} for order ${order.orderId}. Nothing was saved.`,
            500
          );
        }
        nextBooked = booked;
        nextAdditional = extra;
        newRemaining = requestedTotal - newQty;
      } else {
        const maxNewQty = oldQty + currentRemaining + dispatchExtraQtyForRequest(req);
        if (newQty > maxNewQty) {
          throw new AppError(
            `Dispatch quantity (${newQty}) exceeds allowed plants (${maxNewQty}) for order ${order.orderId}`,
            400
          );
        }
        if (canDispatchBeyondRemaining(req) && newQty > oldQty + currentRemaining) {
          extraPlants = newQty - (oldQty + currentRemaining);
        }
      }

      const existingLine = (existing.orderDispatchDetails || []).find(
        (d) => String(d.orderId) === oidStr
      );
      const shedLoaded = Math.max(0, Number(existingLine?.shedLoadedQuantity) || 0);

      const statusOrder =
        nextBooked == null
          ? order
          : {
              orderId: order.orderId,
              numberOfPlants: nextBooked,
              additionalPlants: nextAdditional,
            };
      let newStatus = orderStatusFromRemaining(statusOrder, newRemaining);
      const agriDcGuard = await resolveDispatchedStatusWithAgriGuard({
        orderId: oidStr,
        proposedStatus: newStatus,
        newRemaining,
        session,
      });
      newStatus = agriDcGuard.orderStatus;

      const nextHist = (order.dispatchHistory || []).filter((h) => {
        const id = String(h?.dispatchId || "");
        return !id || !droppedDispatchIds.includes(id);
      }).map((h) => {
        const plain = h?.toObject ? h.toObject() : { ...h };
        if (String(plain.dispatchId) !== String(dispatchOid)) return plain;
        const inv =
          plain.invoiceNumber ||
          String(order.deliveryChallanInvoiceNumber || "").trim() ||
          "";
        return {
          ...plain,
          quantity: newQty,
          remainingAfterDispatch: newRemaining,
          driverName:
            raw.driverName ?? existing.driverName ?? plain.driverName ?? "",
          vehicleName:
            raw.vehicleName ?? existing.vehicleName ?? plain.vehicleName ?? "",
          ...(inv ? { invoiceNumber: inv } : {}),
        };
      });

      const nextCurrent =
        String(order.currentDispatchId || "") === String(dispatchOid)
          ? dispatchOid
          : order.currentDispatchId;

      const setPayload = {
        dispatchHistory: nextHist,
        remainingPlants: newRemaining,
        orderStatus: newStatus,
        currentDispatchId: nextCurrent,
      };
      if (nextBooked != null) {
        setPayload.numberOfPlants = nextBooked;
        setPayload.additionalPlants = nextAdditional;
      } else if (extraPlants > 0) {
        setPayload.additionalPlants = Number(order.additionalPlants || 0) + extraPlants;
      }
      Object.assign(
        setPayload,
        expectedNurseryAssign(order, expectedNurseryPatch),
        vehicleLoadedAssign(order, dispatchOid, newQty, shedLoaded) || {}
      );

      const updatedOrder = await updateOrderWithLedgerSync({
        orderId: oidStr,
        existingDoc: order,
        session,
        userId: req.user?._id,
          req,
        contextLabel: "update_dispatch_qty_change",
        skipPlantGap: true,
        updateOperation: {
          $set: setPayload,
        },
      });
      if (requestedTotal != null && bookablePlantsTotal(updatedOrder) !== requestedTotal) {
        throw new AppError(
          `Order total did not save for order ${order.orderId}. Dispatch was not changed.`,
          500
        );
      }
      queueDispatchedOrderAlert({
        queue: dispatchedAlertQueue,
        previousOrder: order,
        updatedOrder,
        changedBy: req.user?.name || req.user?.email || "Unknown",
        allowedOrderIds: pendingLinkedNurseryOrderIds,
      });
      ordersWritten.add(String(oidStr));
      rememberOrderForRebuild(order, updatedOrder);
    }

    let nextOrderDispatchDetails =
      raw.orderDispatchDetails != null
        ? raw.orderDispatchDetails.filter((d) => newIdSet.has(String(d.orderId)))
        : (existing.orderDispatchDetails || []).filter((d) =>
            newIdSet.has(String(d.orderId))
          );

    const officeEditNow = new Date();
    let dispatchLastOfficeEditedAt = existing.lastOfficeEditedAt || null;
    const officeQtyDeltas = [];
    const addedLineGaps = [];

    nextOrderDispatchDetails = nextOrderDispatchDetails.map((row) => {
      const oid = String(row.orderId);
      const oldRow = (existing.orderDispatchDetails || []).find(
        (d) => String(d.orderId) === oid
      );
      const oldQty = oldDetailsByOrder.get(oid) ?? Number(oldRow?.dispatchQuantity) ?? 0;
      const newQty = Number(row.dispatchQuantity) || 0;
      const isNewOnDispatch = !oldIdSet.has(oid);
      const originalQty =
        oldRow?.originalDispatchQuantity != null &&
        Number.isFinite(Number(oldRow.originalDispatchQuantity))
          ? Number(oldRow.originalDispatchQuantity)
          : isNewOnDispatch
            ? newQty
            : oldQty || newQty;

      let lastOfficeQtyDelta = Number(oldRow?.lastOfficeQtyDelta) || 0;
      let lastOfficeEditedAt = oldRow?.lastOfficeEditedAt || null;

      if (!isNewOnDispatch && newQty !== oldQty) {
        lastOfficeQtyDelta = newQty - oldQty;
        lastOfficeEditedAt = officeEditNow;
        officeQtyDeltas.push({
          orderId: oid,
          orderCode: row.orderId?.orderId || row.publicOrderCode || oid.slice(-4),
          delta: lastOfficeQtyDelta,
          oldQty,
          newQty,
        });
        if (
          !dispatchLastOfficeEditedAt ||
          lastOfficeEditedAt > dispatchLastOfficeEditedAt
        ) {
          dispatchLastOfficeEditedAt = lastOfficeEditedAt;
        }
      } else if (isNewOnDispatch) {
        lastOfficeQtyDelta = 0;
        if (newQty > 0) addedLineGaps.push({ orderId: oid, delta: newQty });
      }

      const shedLoadedQuantity = Math.max(0, Number(oldRow?.shedLoadedQuantity) || 0);
      // वाढवा / कमी करा only when shed already loaded and office changed qty.
      // Never need−loaded (that stamped empty D slips with the full plant count).
      const qtyChanged = !isNewOnDispatch && newQty !== oldQty;
      let pendingPlantDelta = 0;
      let plantGapOnLine = false;
      if (shedLoadedQuantity > 0 && qtyChanged) {
        pendingPlantDelta = newQty - oldQty;
        plantGapOnLine = true;
      } else if (shedLoadedQuantity > 0 && isNewOnDispatch && newQty > 0) {
        pendingPlantDelta = newQty;
        plantGapOnLine = true;
      } else if (shedLoadedQuantity > 0 && !qtyChanged && !isNewOnDispatch) {
        pendingPlantDelta = Math.floor(Number(oldRow?.pendingPlantDelta) || 0);
        plantGapOnLine = Boolean(oldRow?.plantGapOnLine) && pendingPlantDelta !== 0;
      }
      return {
        ...row,
        orderId: row.orderId,
        originalDispatchQuantity: originalQty,
        lastOfficeQtyDelta,
        ...(lastOfficeEditedAt ? { lastOfficeEditedAt } : {}),
        shedLoadedQuantity,
        pendingPlantDelta,
        plantGapOnLine,
        ...(oldRow?.shedLoadedFromSecondary != null
          ? { shedLoadedFromSecondary: oldRow.shedLoadedFromSecondary }
          : {}),
        ...(oldRow?.shedLoadedAt ? { shedLoadedAt: oldRow.shedLoadedAt } : {}),
        ...(Array.isArray(oldRow?.shedLoadedBatches) && oldRow.shedLoadedBatches.length
          ? { shedLoadedBatches: oldRow.shedLoadedBatches }
          : {}),
      };
    });

    // Office plant adjust sends orderDispatchDetails only. Rebuild crates and plant
    // totals from those quantities — keeping the old plantsDetails left the vehicle
    // looking fully loaded after a quantity increase.
    let rebuiltPlantsDetails = raw.plantsDetails
      ? normalizePlantsDetailsBody(raw.plantsDetails)
      : null;

    if (Array.isArray(raw.orderDispatchDetails) && nextOrderDispatchDetails.length) {
      const dispatchRequest = {
        ...(existing.toObject ? existing.toObject() : { ...existing }),
        orderIds: effectiveNewIds.map((s) => new mongoose.Types.ObjectId(s)),
        orderDispatchDetails: nextOrderDispatchDetails,
        plantsDetails: rebuiltPlantsDetails || [],
        driverName: raw.driverName ?? existing.driverName,
        driverMobile: raw.driverMobile ?? existing.driverMobile,
        vehicleName: raw.vehicleName ?? existing.vehicleName,
      };
      const preloadedOrders = effectiveNewIds
        .map((id) => {
          if (rebuildOrderById.has(id)) return rebuildOrderById.get(id);
          const kept = orderKeptById.get(id);
          if (!kept) return null;
          return typeof kept.toObject === "function" ? kept.toObject() : kept;
        })
        .filter(Boolean);
      await rebuildDispatchTargets({
        dispatchRequest,
        session,
        orders: preloadedOrders,
      });
      nextOrderDispatchDetails = dispatchRequest.orderDispatchDetails;
      rebuiltPlantsDetails = dispatchRequest.plantsDetails;
      validateQuantities(rebuiltPlantsDetails);
    }

    if (
      raw.driverName !== undefined ||
      raw.driverMobile !== undefined ||
      raw.vehicleName !== undefined
    ) {
      nextOrderDispatchDetails = nextOrderDispatchDetails.map((row) => {
        const plain = typeof row?.toObject === "function" ? row.toObject() : { ...row };
        return {
          ...plain,
          ...(raw.driverName !== undefined ? { driverName: raw.driverName } : {}),
          ...(raw.driverMobile !== undefined ? { driverMobile: raw.driverMobile } : {}),
          ...(raw.vehicleName !== undefined ? { vehicleName: raw.vehicleName } : {}),
        };
      });
    }

    const setPayload = {
      orderIds: effectiveNewIds.map((s) => new mongoose.Types.ObjectId(s)),
      orderDispatchDetails: nextOrderDispatchDetails,
      ...(dispatchLastOfficeEditedAt
        ? { lastOfficeEditedAt: dispatchLastOfficeEditedAt }
        : {}),
      ...(raw.name !== undefined ? { name: raw.name } : {}),
      ...(raw.driverName !== undefined ? { driverName: raw.driverName } : {}),
      ...(raw.driverMobile !== undefined ? { driverMobile: raw.driverMobile } : {}),
      ...(raw.vehicleName !== undefined ? { vehicleName: raw.vehicleName } : {}),
      ...(raw.vehicleNumber !== undefined ? { vehicleNumber: raw.vehicleNumber } : {}),
      ...(raw.vehicleId !== undefined ? { vehicleId: raw.vehicleId } : {}),
      ...(raw.driverId !== undefined ? { driverId: raw.driverId } : {}),
      ...(raw.ownerId !== undefined ? { ownerId: raw.ownerId } : {}),
      ...(raw.routeNotes !== undefined ? { routeNotes: raw.routeNotes } : {}),
      ...(raw.routeId !== undefined ? { routeId: raw.routeId } : {}),
      ...(raw.driverRemark !== undefined ? { driverRemark: raw.driverRemark } : {}),
      ...(raw.vehicleRemark !== undefined ? { vehicleRemark: raw.vehicleRemark } : {}),
      ...(rebuiltPlantsDetails ? { plantsDetails: rebuiltPlantsDetails } : {}),
      ...(raw.afterDispatchedOrderIds !== undefined
        ? { afterDispatchedOrderIds: raw.afterDispatchedOrderIds }
        : {}),
    };

    const hasShedLoad = (nextOrderDispatchDetails || []).some(
      (r) => (Number(r.shedLoadedQuantity) || 0) > 0
    );
    if (hasShedLoad) {
      const statusDoc = {
        ...(typeof existing.toObject === "function" ? existing.toObject() : { ...existing }),
        plantsDetails: rebuiltPlantsDetails || existing.plantsDetails,
        orderDispatchDetails: nextOrderDispatchDetails,
        transportStatus: existing.transportStatus,
      };
      const nextTransportStatus = await syncDispatchTransportStatusAfterShedChange({
        session,
        dispatchDoc: statusDoc,
        plantRowIndex: 0,
        persist: false,
      });
      if (nextTransportStatus && nextTransportStatus !== existing.transportStatus) {
        setPayload.transportStatus = nextTransportStatus;
      }
    }

    const updated = await Dispatch.findByIdAndUpdate(
      dispatchOid,
      { $set: setPayload },
      { new: true, runValidators: true, session }
    );

    if (!updated) {
      throw new AppError("Failed to update dispatch", 500);
    }

    for (const [oid, requestedTotal] of orderTotalByOrder) {
      const wantedQty = Number(newDetailsByOrder.get(oid));
      const line = (updated.orderDispatchDetails || []).find(
        (d) => String(d.orderId) === oid
      );
      const savedOrder = rebuildOrderById.get(oid) || orderKeptById.get(oid);
      const savedTotal = bookablePlantsTotal(savedOrder);
      if (!line || Number(line.dispatchQuantity) !== wantedQty || savedTotal !== requestedTotal) {
        throw new AppError(
          `Plant save failed for order ${savedOrder?.orderId || oid}. Order total and vehicle quantity were both left unchanged.`,
          500
        );
      }
    }

    const fleetTouched =
      raw.driverId !== undefined ||
      raw.vehicleId !== undefined ||
      raw.ownerId !== undefined ||
      raw.driverName !== undefined ||
      raw.vehicleName !== undefined;
    if (fleetTouched) {
      await syncDispatchFleetIdentity(
        updated,
        session,
        new Set(effectiveNewIds.map(String))
      );
    }
    const removedOrderIds = oldOrderIds.filter((oid) => !newIdSet.has(String(oid)));
    const removedStillFlagged = removedOrderIds.filter((oid) => !ordersWritten.has(String(oid)));
    if (removedStillFlagged.length) {
      await Order.updateMany(
        { _id: { $in: removedStillFlagged }, vehicleLoadedDispatchId: dispatchOid },
        { $set: { vehicleLoaded: false } },
        { session }
      );
    }

    const driverNameForLegs = raw.driverName ?? updated.driverName ?? "";
    const vehicleNameForLegs = raw.vehicleName ?? updated.vehicleName ?? "";
    const fleetNamesTouched = raw.driverName !== undefined || raw.vehicleName !== undefined;
    const untouchedIds = effectiveNewIds.filter((oid) => !ordersWritten.has(String(oid)));
    if (untouchedIds.length) {
      const untouchedOrders = await Order.find({ _id: { $in: untouchedIds } })
        .select(
          "orderStatus expectedNursery dispatchHistory vehicleLoaded vehicleLoadedQuantity vehicleLoadedDispatchId"
        )
        .session(session);
      for (const order of untouchedOrders) {
        const oid = String(order._id);
        const row = (updated.orderDispatchDetails || []).find(
          (d) => String(d.orderId) === oid
        );
        const set = {
          ...expectedNurseryAssign(order, expectedNurseryPatch),
        };
        const loadedFields = vehicleLoadedAssign(
          order,
          dispatchOid,
          row?.dispatchQuantity,
          row?.shedLoadedQuantity
        );
        if (loadedFields) Object.assign(set, loadedFields);
        let patchFleetNames = false;
        if (fleetNamesTouched) {
          const leg = (order.dispatchHistory || []).find(
            (h) => String(h?.dispatchId) === String(dispatchOid)
          );
          if (
            leg &&
            (String(leg.driverName || "") !== String(driverNameForLegs) ||
              String(leg.vehicleName || "") !== String(vehicleNameForLegs))
          ) {
            patchFleetNames = true;
            set["dispatchHistory.$[leg].driverName"] = driverNameForLegs;
            set["dispatchHistory.$[leg].vehicleName"] = vehicleNameForLegs;
          }
        }
        if (!Object.keys(set).length) continue;
        await Order.updateOne(
          { _id: order._id },
          { $set: set },
          patchFleetNames
            ? { session, arrayFilters: [{ "leg.dispatchId": dispatchOid }] }
            : { session }
        );
      }
    }

    await session.commitTransaction();
    committed = true;

    const removedOrderCount = oldOrderIds.filter((oid) => !newIdSet.has(String(oid))).length;
    const plantQtyChanged =
      officeQtyDeltas.length > 0 || addedLineGaps.length > 0 || removedOrderCount > 0;
    if (plantQtyChanged) {
      fireQueuedDispatchedOrderAlerts(dispatchedAlertQueue);
      fireOrderEditWhatsAppAlerts(
        req._orderEditAlertQueue,
        req.user?.name || req.user?.email || "Unknown"
      );
      schedulePendingDispatchWhatsAppForVehicle(updated._id, {
        changedBy: req.user?.name || req.user?.email || "Unknown",
      });
    }
    delete req._orderEditAlertQueue;

    if (officeQtyDeltas.length > 0) {
      try {
        const { scheduleDispatchQtyChangeWhatsApp } = await import(
          "../services/orderDispatchWhatsApp.service.js"
        );
        scheduleDispatchQtyChangeWhatsApp(officeQtyDeltas);
      } catch (e) {
        console.error("scheduleDispatchQtyChangeWhatsApp:", e?.message || e);
      }
    }

    const plantGapRows = hasShedLoad
      ? [
          ...addedLineGaps,
          ...officeQtyDeltas.map((row) => ({ orderId: row.orderId, delta: row.delta })),
        ]
      : [];
    if (plantGapRows.length) {
      try {
        const { scheduleDispatchPlantGapAlerts } = await import(
          "../services/dispatchPlantGap.service.js"
        );
        scheduleDispatchPlantGapAlerts(updated._id, plantGapRows);
      } catch (e) {
        console.error("scheduleDispatchPlantGapAlerts:", e?.message || e);
      }
    }

    if (hasShedLoad && officeQtyDeltas.length > 0) {
      try {
        const { notifyDispatchLoadEdited } = await import("../utility/dispatchFleetNotify.js");
        notifyDispatchLoadEdited(updated.toObject?.() || updated, {
          qtyDeltas: officeQtyDeltas,
          changedBy: req.user?.name || req.user?.email || "Unknown",
          editedAt: officeEditNow,
        });
      } catch (e) {
        console.error("notifyDispatchLoadEdited:", e?.message || e);
      }
    }

    const response = generateResponse(
      "Success",
      "Dispatch updated successfully",
      {
        ...updated.toObject(),
        deleted: false,
      }
    );
    return res.status(200).json(response);
  } catch (error) {
    if (!committed && session.inTransaction()) {
      await session.abortTransaction();
    }
    if (!committed && attempt < maxAttempts && isRetryableMongoWriteConflict(error)) {
      continue;
    }
    return next(error);
  } finally {
    session.endSession();
  }
  }
});

const buildPlantDispatchLabel = (plantCmsDoc, subtypeId) => {
  if (!plantCmsDoc || !plantCmsDoc.name) return "Plant";
  const st = plantCmsDoc.subtypes?.find(
    (s) => String(s?._id) === String(subtypeId)
  );
  const sub = st?.name?.trim();
  return sub ? `${plantCmsDoc.name} -> ${sub}` : plantCmsDoc.name;
};

const mergeCrateRow = (existingCrates, incoming) => {
  if (!incoming || !incoming.cavity) {
    existingCrates.push(incoming);
    return;
  }
  const idx = existingCrates.findIndex(
    (c) => String(c.cavity) === String(incoming.cavity)
  );
  if (idx < 0) {
    existingCrates.push({ ...incoming });
    return;
  }
  const cur = existingCrates[idx];
  cur.crateCount = Number(cur.crateCount || 0) + Number(incoming.crateCount || 0);
  cur.plantCount = Number(cur.plantCount || 0) + Number(incoming.plantCount || 0);
  cur.crateDetails = [
    ...(Array.isArray(cur.crateDetails) ? cur.crateDetails : []),
    ...(Array.isArray(incoming.crateDetails) ? incoming.crateDetails : []),
  ];
};

const mergePlantsDetailsForQuickAdd = (
  plantsDetails,
  {
    plantId,
    subTypeId,
    displayName,
    qty,
    tray,
    shadeId,
    shadeName,
    newCrates,
  }
) => {
  const list = JSON.parse(JSON.stringify(plantsDetails || []));
  const shadeValue = isRealMongoObjectId(shadeId)
    ? String(shadeId)
    : AT_SHED_LOAD_SHADE;
  const pickupLine = {
    shade: shadeValue,
    shadeName: shadeName || (shadeValue === AT_SHED_LOAD_SHADE ? AT_SHED_LOAD_SHADE_NAME : ""),
    quantity: Number(qty),
    cavity: new mongoose.Types.ObjectId(String(tray._id)),
    cavityName: tray.name || "",
  };

  const matchIdx = list.findIndex(
    (p) =>
      String(p.plantId) === String(plantId) &&
      String(p.subTypeId) === String(subTypeId)
  );

  const cratesToMerge = Array.isArray(newCrates) ? newCrates : [];

  if (matchIdx >= 0) {
    const p = list[matchIdx];
    p.pickupDetails = Array.isArray(p.pickupDetails) ? p.pickupDetails : [];
    p.pickupDetails.push(pickupLine);
    const pickupTotal = p.pickupDetails.reduce(
      (s, d) => s + Number(d.quantity || 0),
      0
    );
    p.quantity = pickupTotal;
    p.totalPlants = pickupTotal;
    p.crates = Array.isArray(p.crates) ? p.crates : [];
    cratesToMerge.forEach((nc) => mergeCrateRow(p.crates, nc));
  } else {
    list.push({
      name: displayName,
      id: String(plantId),
      plantId,
      subTypeId,
      quantity: Number(qty),
      totalPlants: Number(qty),
      pickupDetails: [pickupLine],
      crates: cratesToMerge.length ? [...cratesToMerge] : [],
      driverName: "",
      driverMobile: "",
      vehicleName: "",
    });
  }

  return list;
};

/**
 * When removing one order from a dispatch, reduce plantsDetails aggregates so PATCH payloads stay consistent.
 */
const prunePlantsDetailsForRemovedOrder = (plantsDetails, removalRow, orderLean) => {
  const list = JSON.parse(JSON.stringify(plantsDetails || []));
  if (!removalRow || !orderLean) return list;
  const qty = Math.max(0, Number(removalRow.dispatchQuantity || 0));
  if (qty <= 0) return list;
  const plantId = orderLean.plantName?._id || orderLean.plantName;
  const subTypeId = orderLean.plantSubtype;
  if (!plantId || !subTypeId) return list;
  const idx = list.findIndex(
    (p) => String(p.plantId) === String(plantId) && String(p.subTypeId) === String(subTypeId)
  );
  if (idx < 0) return list;
  const p = list[idx];
  const prevQ = Number(p.quantity || 0);
  const nextQ = Math.max(0, prevQ - qty);
  p.quantity = nextQ;
  p.totalPlants = nextQ;
  let left = qty;
  const pickups = Array.isArray(p.pickupDetails) ? p.pickupDetails : [];
  for (let i = pickups.length - 1; i >= 0 && left > 0; i--) {
    const cur = Number(pickups[i].quantity || 0);
    const take = Math.min(left, cur);
    pickups[i].quantity = cur - take;
    left -= take;
  }
  p.pickupDetails = pickups.filter((x) => Number(x.quantity) > 0);
  const remCrates = Array.isArray(removalRow.crates) ? removalRow.crates : [];
  if (remCrates.length && Array.isArray(p.crates)) {
    for (const rc of remCrates) {
      const cidx = p.crates.findIndex((c) => String(c.cavity) === String(rc.cavity));
      if (cidx < 0) continue;
      const c = p.crates[cidx];
      c.plantCount = Math.max(0, Number(c.plantCount || 0) - Number(rc.plantCount || 0));
      c.crateCount = Math.max(0, Number(c.crateCount || 0) - Number(rc.crateCount || 0));
    }
    p.crates = p.crates.filter((c) => Number(c.plantCount) > 0 || Number(c.crateCount) > 0);
  }
  if (nextQ <= 0 || !p.pickupDetails.length) {
    list.splice(idx, 1);
  }
  return list;
};

/** Remove one order from an in-flight dispatch (e.g. farmer refused); restores order to ready queue when appropriate. */
const detachOrderFromDispatch = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const { orderId } = req.body || {};
  if (!orderId || !mongoose.isValidObjectId(String(orderId))) {
    return next(new AppError("orderId is required", 400));
  }
  const targetOrderStr = String(orderId);

  const session = await mongoose.startSession();
  session.startTransaction();
  req._orderEditAlertQueue = [];
  try {
    const existing = await findDispatchDocumentFlexible(id, session);
    if (!existing) {
      throw new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404);
    }
    const dispatchOid = existing._id;
    const oldOrderIds = (existing.orderIds || []).map((x) => String(x));
    if (!oldOrderIds.includes(targetOrderStr)) {
      throw new AppError("Order is not on this dispatch", 400);
    }

    const oldDetailsByOrder = new Map();
    (existing.orderDispatchDetails || []).forEach((row) => {
      if (row?.orderId) {
        oldDetailsByOrder.set(String(row.orderId), Number(row.dispatchQuantity) || 0);
      }
    });

    const removalRow = (existing.orderDispatchDetails || []).find(
      (r) => r?.orderId && String(r.orderId) === targetOrderStr
    );

    const orderLean = await Order.findById(targetOrderStr)
      .populate({ path: "plantName", select: "name subtypes" })
      .session(session)
      .lean();
    if (!orderLean) {
      throw new AppError("Order not found", 404);
    }

    const newIdSet = new Set(oldOrderIds.filter((oid) => oid !== targetOrderStr));

    if (newIdSet.size === 0) {
      const revertIds = [...new Set([...oldOrderIds])];
      for (const oidStr of revertIds) {
        const ord = await Order.findById(oidStr).session(session);
        if (!ord) continue;
        const entry = (ord.dispatchHistory || []).find(
          (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
        );
        if (entry) {
          const restored =
            orderRemainingOrBookable(ord) + (Number(entry.quantity) || 0);
          const histAfter = (ord.dispatchHistory || []).filter(
            (h) => !h?.dispatchId || String(h.dispatchId) !== String(dispatchOid)
          );
          const nextCurrent =
            String(ord.currentDispatchId || "") === String(dispatchOid)
              ? computeCurrentDispatchIdAfterHistoryChange(histAfter, dispatchOid)
              : ord.currentDispatchId;
          await applyDispatchCancelOrderRevert({
            order: ord,
            orderId: oidStr,
            restoredRemaining: restored,
            dispatchOid,
            nextCurrent,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "detach_last_order_revert",
            pullDispatchId: dispatchOid,
          });
        } else if (String(ord.currentDispatchId || "") === String(dispatchOid)) {
          await applyDispatchCancelOrderRevert({
            order: ord,
            orderId: oidStr,
            restoredRemaining: orderRemainingOrBookable(ord),
            dispatchOid,
            nextCurrent: null,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "detach_last_order_clear",
          });
        }
      }
      await Dispatch.deleteOne({ _id: dispatchOid }).session(session);
      await session.commitTransaction();
      fireOrderEditWhatsAppAlerts(
        req._orderEditAlertQueue,
        req.user?.name || req.user?.email || "Unknown"
      );
      delete req._orderEditAlertQueue;
      return res.status(200).json(
        generateResponse("Success", "Dispatch removed (no orders left)", {
          deleted: true,
          dispatchId: String(dispatchOid),
        })
      );
    }

    // Reuse removal loop for this single id (same as updateDispatch)
    for (const oldId of oldOrderIds) {
      if (newIdSet.has(oldId)) continue;
      if (oldId !== targetOrderStr) continue;
      const o = await Order.findById(oldId).session(session);
      if (!o) continue;
      const entry = (o.dispatchHistory || []).find(
        (h) => h?.dispatchId && String(h.dispatchId) === String(dispatchOid)
      );
      const fallbackQty = oldDetailsByOrder.get(oldId) || 0;
      const q = entry ? Number(entry.quantity) || 0 : fallbackQty;

      if (!entry && !q) {
        if (String(o.currentDispatchId || "") === String(dispatchOid)) {
          await applyDispatchCancelOrderRevert({
            order: o,
            orderId: oldId,
            restoredRemaining: orderRemainingOrBookable(o),
            dispatchOid,
            nextCurrent: null,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "detach_order_no_hist",
          });
        }
        continue;
      }

      const restored = orderRemainingOrBookable(o) + q;
      const histAfter = (o.dispatchHistory || []).filter(
        (h) => !h?.dispatchId || String(h.dispatchId) !== String(dispatchOid)
      );
      const nextCurrent =
        String(o.currentDispatchId || "") === String(dispatchOid)
          ? computeCurrentDispatchIdAfterHistoryChange(histAfter, dispatchOid)
          : o.currentDispatchId;

      await applyDispatchCancelOrderRevert({
        order: o,
        orderId: oldId,
        restoredRemaining: restored,
        dispatchOid,
        nextCurrent,
        session,
        userId: req.user?._id,
        req,
        contextLabel: "detach_order_from_dispatch",
        pullDispatchId: entry ? dispatchOid : null,
      });
    }

    const nextOrderDispatchDetails = (existing.orderDispatchDetails || []).filter(
      (d) => d?.orderId && String(d.orderId) !== targetOrderStr
    );

    const prunedPlants = prunePlantsDetailsForRemovedOrder(
      existing.plantsDetails,
      removalRow || {
        dispatchQuantity: oldDetailsByOrder.get(targetOrderStr) || 0,
        crates: [],
      },
      orderLean
    );
    const finalPlants =
      Array.isArray(prunedPlants) && prunedPlants.length > 0
        ? prunedPlants
        : existing.plantsDetails || [];

    const updated = await Dispatch.findByIdAndUpdate(
      dispatchOid,
      {
        $set: {
          orderIds: [...newIdSet].map((s) => new mongoose.Types.ObjectId(s)),
          orderDispatchDetails: nextOrderDispatchDetails,
          plantsDetails: finalPlants,
        },
      },
      { new: true, runValidators: true, session }
    );

    await Order.updateOne(
      { _id: targetOrderStr, vehicleLoadedDispatchId: dispatchOid },
      { $set: { vehicleLoaded: false } },
      { session }
    );

    await session.commitTransaction();
    fireOrderEditWhatsAppAlerts(
      req._orderEditAlertQueue,
      req.user?.name || req.user?.email || "Unknown"
    );
    delete req._orderEditAlertQueue;
    return res.status(200).json(
      generateResponse("Success", "Order removed from dispatch", updated, undefined)
    );
  } catch (err) {
    await session.abortTransaction();
    return next(err);
  } finally {
    session.endSession();
  }
});

// Dedicated endpoint to add a post-dispatch (quick) order to an existing dispatch vehicle.
// Uses $push internally so it is safe behind express-mongo-sanitize.
const addOrderToDispatch = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const {
    orderId,
    dispatchQuantity,
    crates: cratesFromRequest = [],
    cavityId: cavityIdRaw,
    trayId: trayIdRaw,
    shadeId: shadeIdRaw,
    shadeName: shadeNameBody,
  } = req.body;

  if (!orderId) {
    return next(new AppError("orderId is required", 400));
  }

  const qty = Number(dispatchQuantity) || 0;
  if (qty <= 0) {
    return next(new AppError("dispatchQuantity must be greater than 0", 400));
  }

  const explicitCavityId = cavityIdRaw || trayIdRaw;
  if (!explicitCavityId || !isRealMongoObjectId(explicitCavityId)) {
    return next(new AppError("cavityId (tray _id) is required for quick add to dispatch", 400));
  }
  const shadeInput = resolveQuickAddShadeInput(shadeIdRaw);

  const session = await mongoose.startSession();
  session.startTransaction();
  const dispatchedAlertQueue = new Map();
  req._orderEditAlertQueue = [];

  try {
    const existingDispatchDoc = await findDispatchDocumentFlexible(id, session);
    if (!existingDispatchDoc) {
      throw new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404);
    }
    const existingDispatch = existingDispatchDoc.toObject
      ? existingDispatchDoc.toObject()
      : existingDispatchDoc;
    const dispatchOid = existingDispatchDoc._id;

    const order = await Order.findById(orderId).session(session);
    const pendingLinkedAgriForOrder = await getPendingLinkedAgriLoads([orderId]);
    const pendingLinkedNurseryOrderIds = new Set(
      pendingLinkedAgriForOrder
        .map((o) => String(o?.linkedNurseryOrderId || "").trim())
        .filter(Boolean)
    );

    if (!order) {
      throw new AppError("Order not found", 404);
    }

    const orderPopulated = await Order.findById(orderId)
      .populate({ path: "plantName", select: "name subtypes freePlantsPerCrate" })
      .session(session);

    assertDispatchQuantityAllowed(order, qty, req);
    const currentRemaining = orderRemainingOrBookable(order);
    let extraPlants = 0;
    if (canDispatchBeyondRemaining(req) && qty > currentRemaining) {
      extraPlants = qty - currentRemaining;
    }

    const trayLean = await Tray.findById(explicitCavityId)
      .select("_id name cavity numberPerCrate")
      .session(session)
      .lean();
    if (!trayLean) {
      throw new AppError("Invalid cavity (tray) id", 400);
    }

    let shadeIdForPickup = shadeInput.shadeId;
    let shadeDisplayName = shadeNameBody || shadeInput.shadeName || "";
    if (shadeInput.kind === "lookup") {
      const shadeDoc = await Shade.findById(shadeInput.shadeId).session(session).lean();
      if (!shadeDoc) {
        throw new AppError("Invalid shade id", 400);
      }
      shadeIdForPickup = String(shadeDoc._id);
      shadeDisplayName = shadeDoc.name || shadeNameBody || "";
    }

    const trayForOrder = {
      id: trayLean._id,
      name: trayLean.name || "",
      cavity: Number(trayLean.cavity || 0),
      numberPerCrate: Number(trayLean.numberPerCrate || 0),
    };

    const inferredCrates = calculateDispatchCrates({
      dispatchQuantity: qty,
      cavityId: trayForOrder.id || "",
      cavityName: trayForOrder.name || "",
      cavitySize: trayForOrder.cavity || 0,
      numberPerCrate: trayForOrder.numberPerCrate || 0,
      freePlantsPerCrate: Math.max(
        0,
        Number(orderPopulated?.plantName?.freePlantsPerCrate) || 0
      ),
    });

    const sanitizedCrates = Array.isArray(cratesFromRequest)
      ? cratesFromRequest.filter(
          (row) =>
            row &&
            (Number(row.plantCount) > 0 ||
              (Array.isArray(row.crateDetails) && row.crateDetails.length > 0))
        )
      : [];
    const fallbackCrates = [
      {
        cavity: String(trayLean._id),
        cavityName: trayLean.name || "N/A",
        crateCount: 0,
        plantCount: qty,
        crateDetails: [
          {
            crateCount: 0,
            plantCount: qty,
          },
        ],
      },
    ];
    const cratesForOrder =
      sanitizedCrates.length > 0
        ? sanitizedCrates
        : inferredCrates.length > 0
        ? inferredCrates
        : fallbackCrates;

    const plantId = orderPopulated?.plantName?._id || order.plantName;
    const subTypeId = order.plantSubtype;
    const displayName = buildPlantDispatchLabel(orderPopulated?.plantName, subTypeId);

    const mergedPlantsDetails = mergePlantsDetailsForQuickAdd(
      existingDispatch.plantsDetails,
      {
        plantId,
        subTypeId,
        displayName,
        qty,
        tray: trayLean,
        shadeId: shadeIdForPickup,
        shadeName: shadeDisplayName,
        newCrates: cratesForOrder,
      }
    );

    const newRemainingPlants = currentRemaining - qty;
    let newStatus =
      newRemainingPlants === 0
        ? "DISPATCHED"
        : newRemainingPlants < currentRemaining
        ? "DISPATCH_PROCESS"
        : order.orderStatus;

    const dispatch = await Dispatch.findByIdAndUpdate(
      dispatchOid,
      {
        $addToSet: {
          orderIds: orderId,
          afterDispatchedOrderIds: orderId,
        },
        $push: {
          orderDispatchDetails: {
            orderId,
            dispatchQuantity: qty,
            originalDispatchQuantity: qty,
            lastOfficeQtyDelta: qty,
            lastOfficeEditedAt: new Date(),
            remainingAfterDispatch: newRemainingPlants,
            additionalPlants: extraPlants,
            totalPlantsAfterAdjustments: qty,
            isPartialDispatch: newRemainingPlants > 0,
            driverName: existingDispatch.driverName || "",
            driverMobile: existingDispatch.driverMobile || "",
            vehicleName: existingDispatch.vehicleName || "",
            crates: cratesForOrder,
          },
        },
        $set: {
          plantsDetails: mergedPlantsDetails,
        },
      },
      { new: true, runValidators: false, session }
    );

    if (!dispatch) {
      throw new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404);
    }

    const preAssignedQuick = String(order.deliveryChallanInvoiceNumber || "").trim();
    const officialSet = {};
    const quickInvoiceLabel = preAssignedQuick;
    const agriDcGuard = await resolveDispatchedStatusWithAgriGuard({
      orderId,
      proposedStatus: newStatus,
      newRemaining: newRemainingPlants,
      session,
    });
    newStatus = agriDcGuard.orderStatus;

    const dispatchHistoryEntry = {
      date: new Date(),
      quantity: qty,
      dispatchId: dispatchOid,
      remainingAfterDispatch: newRemainingPlants,
      processedBy: req.user ? req.user._id : null,
      driverName: existingDispatch.driverName || "",
      vehicleName: existingDispatch.vehicleName || "",
      ...(quickInvoiceLabel ? { invoiceNumber: quickInvoiceLabel } : {}),
    };

    const quickAddSet = {
      remainingPlants: newRemainingPlants,
      orderStatus: newStatus,
      currentDispatchId: dispatchOid,
      cavity: trayLean._id,
      ...officialSet,
    };
    if (extraPlants > 0) {
      quickAddSet.additionalPlants = Number(order.additionalPlants || 0) + extraPlants;
    }

    const updatedOrder = await updateOrderWithLedgerSync({
      orderId,
      existingDoc: order,
      updateOperation: {
        $set: quickAddSet,
        $push: {
          dispatchHistory: dispatchHistoryEntry,
        },
      },
            session,
            userId: req.user?._id,
            req,
            contextLabel: "quick_add_to_dispatch",
    });
    queueDispatchedOrderAlert({
      queue: dispatchedAlertQueue,
      previousOrder: order,
      updatedOrder,
      changedBy: req.user?.name || req.user?.email || "Unknown",
      allowedOrderIds: pendingLinkedNurseryOrderIds,
    });

    await session.commitTransaction();
    fireQueuedDispatchedOrderAlerts(dispatchedAlertQueue);
    fireOrderEditWhatsAppAlerts(
      req._orderEditAlertQueue,
      req.user?.name || req.user?.email || "Unknown"
    );
    delete req._orderEditAlertQueue;

    const quickAddHasShedLoad = (existingDispatch.orderDispatchDetails || []).some(
      (r) => (Number(r?.shedLoadedQuantity) || 0) > 0
    );
    if (quickAddHasShedLoad) {
      try {
        const { scheduleDispatchPlantGapAlerts } = await import(
          "../services/dispatchPlantGap.service.js"
        );
        scheduleDispatchPlantGapAlerts(dispatchOid, [{ orderId, delta: qty }]);
      } catch (e) {
        console.error("scheduleDispatchPlantGapAlerts:", e?.message || e);
      }
    }

    if (newStatus === "DISPATCHED") {
      (async () => {
        try {
          const { ensureFeedbackCallForOrder } = await import("../services/feedbackCallScheduling.js");
          const o = await Order.findById(orderId).lean();
          if (o) await ensureFeedbackCallForOrder(o, { isInstantDispatch: false });
        } catch (e) {
          console.error("voice-feedback addOrderToDispatch:", e?.message || e);
        }
      })();
    }

    const response = generateResponse(
      "Success",
      "Order added to dispatch successfully",
      dispatch,
      undefined,
      {
        linkedOrder: {
          _id: orderId,
          orderStatus: newStatus,
          currentDispatchId: dispatchOid,
          remainingPlants: newRemainingPlants,
          vehicleName: existingDispatch.vehicleName || "",
          vehicleNumber: existingDispatch.vehicleNumber || "",
          driverName: existingDispatch.driverName || "",
        },
      }
    );
    res.status(200).json(response);
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
});

/** Non-deleted dispatches (field may be absent on older rows). Includes instant pickups for Complete Orders. */
const DISPATCH_NOT_DELETED = { isDeleted: { $ne: true } };

/** Match dispatches by vehicle/driver fields or by farmer/order on any linked order. */
async function resolveDispatchIdsForSearch(searchTrim) {
  const q = String(searchTrim || "").trim();
  if (!q) return [];

  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nameRx = new RegExp(esc, "i");
  const idSet = new Set();

  const transportRows = await Dispatch.find({
    ...DISPATCH_NOT_DELETED,
    $or: [
      { transportId: nameRx },
      { driverName: nameRx },
      { vehicleName: nameRx },
      { vehicleNumber: nameRx },
    ],
  })
    .select("_id")
    .lean();
  transportRows.forEach((d) => idSet.add(String(d._id)));

  const orderOr = [];
  const isNumeric = /^\d+$/.test(q);
  if (isNumeric) {
    const asNum = Number(q);
    if (Number.isSafeInteger(asNum)) {
      orderOr.push({ orderId: asNum });
    }
    if (q.length === 4) {
      orderOr.push({ publicOrderCode: q });
    }
  }

  orderOr.push({ "orderFor.name": nameRx });
  orderOr.push({ "orderFor.village": nameRx });
  orderOr.push({ "orderFor.talukaName": nameRx });
  orderOr.push({ "orderFor.districtName": nameRx });

  const mobileDigits = q.replace(/\D/g, "");
  if (mobileDigits.length >= 4) {
    orderOr.push({
      $expr: {
        $regexMatch: {
          input: {
            $toString: {
              $ifNull: ["$orderFor.mobileNumber", ""],
            },
          },
          regex: mobileDigits,
        },
      },
    });
  }

  const farmerOr = [{ name: nameRx }];
  if (mobileDigits.length >= 4) {
    farmerOr.push({
      $expr: {
        $regexMatch: {
          input: { $toString: { $ifNull: ["$mobileNumber", ""] } },
          regex: mobileDigits,
        },
      },
    });
  }
  const farmers = await Farmer.find({ $or: farmerOr }).select("_id").limit(200).lean();
  if (farmers.length) {
    orderOr.push({ farmer: { $in: farmers.map((f) => f._id) } });
  }

  if (orderOr.length) {
    const orders = await Order.find({ $or: orderOr })
      .select("_id currentDispatchId")
      .limit(500)
      .lean();
    const orderMongoIds = orders.map((o) => o._id);
    for (const o of orders) {
      if (o.currentDispatchId) idSet.add(String(o.currentDispatchId));
    }
    if (orderMongoIds.length) {
      const dispatchRows = await Dispatch.find({
        ...DISPATCH_NOT_DELETED,
        $or: [
          { orderIds: { $in: orderMongoIds } },
          { afterDispatchedOrderIds: { $in: orderMongoIds } },
        ],
      })
        .select("_id")
        .lean();
      dispatchRows.forEach((d) => idSet.add(String(d._id)));
    }
  }

  return [...idSet].map((id) => new mongoose.Types.ObjectId(id));
}

async function attachAgriLoadFlagsToDispatches(dispatches, pendingOrPromise) {
  let pendingAgri = pendingOrPromise ? await pendingOrPromise : null;
  if (!pendingAgri) {
    const allOrderIds = [];
    for (const d of dispatches) {
      for (const o of d.orderIds || []) {
        if (o?._id) allOrderIds.push(o._id);
      }
    }
    pendingAgri = await getPendingLinkedAgriLoads(allOrderIds);
  }
  const byNursery = new Map();
  for (const row of pendingAgri) {
    const nid = String(row.linkedNurseryOrderId || "");
    if (!nid) continue;
    if (!byNursery.has(nid)) byNursery.set(nid, []);
    byNursery.get(nid).push({
      agriOrderNumber: row.orderNumber,
      agriOrderId: row._id,
    });
  }
  return dispatches.map((d) => {
    const blockedBy = [];
    for (const o of d.orderIds || []) {
      const oid = String(o._id || "");
      blockedBy.push(...(byNursery.get(oid) || []));
    }
    return {
      ...d,
      agriLoadBlocked: blockedBy.length > 0,
      agriLoadBlockedBy: blockedBy,
    };
  });
}

// Get dispatches controller
const getDispatches = catchAsync(async (req, res, next) => {
  try {
    const hasPaging =
      req.query.page != null ||
      req.query.limit != null ||
      String(req.query.paged || "") === "1";
    const summaryList = ["1", "true"].includes(String(req.query.summary || "").toLowerCase());
    const listSelect = summaryList ? DISPATCH_LIST_SUMMARY_SELECT : DISPATCH_LIST_SELECT;

    const searchTrim = String(req.query.search || "").trim();
    const listFilter = { isDeleted: false };
    const createdAtFilter = buildDispatchCreatedAtFilter(req.query);
    const listTime = buildDispatchListMatch(req.query);
    if (listTime.$or) listFilter.$or = listTime.$or;
    else if (createdAtFilter) listFilter.createdAt = createdAtFilter;
    const excludeCompleted = ["1", "true"].includes(
      String(req.query.excludeCompleted || "").toLowerCase()
    );
    // Dispatch-manager queue (open vehicles). Instant handovers are not a vehicle trip.
    const excludeInstant =
      ["1", "true"].includes(String(req.query.excludeInstant || "").toLowerCase()) ||
      excludeCompleted;
    const loadingTab = String(req.query.transportStatus || "").toUpperCase() === "PENDING";
    if (req.query.transportStatus) {
      listFilter.transportStatus = String(req.query.transportStatus);
    } else if (excludeCompleted) {
      listFilter.transportStatus = { $nin: CLOSED_TRANSPORT_STATUSES };
    }
    if (excludeInstant) {
      listFilter.isInstantPickup = { $ne: true };
    }
    if (searchTrim) {
      const searchIds = await resolveDispatchIdsForSearch(searchTrim);
      if (!searchIds.length) {
        const emptyPagination = hasPaging
          ? {
              total: 0,
              page: Math.max(1, parseInt(req.query.page, 10) || 1),
              limit: Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20)),
              pages: 1,
            }
          : undefined;
        return res
          .status(200)
          .json(
            generateResponse("Success", "Dispatches fetched successfully", [], undefined, {
              pagination: emptyPagination,
            })
          );
      }
      listFilter._id = { $in: searchIds };
    }

    // Loading lists stay open work only. A finalized trip can still be PENDING.
    // Scope to recent trips so this is not a full-collection distinct.
    if (excludeCompleted || loadingTab) {
      const since = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
      const doneIds = await Trip.distinct("dispatchId", {
        status: "delivered",
        dispatchId: { $exists: true, $ne: null },
        updatedAt: { $gte: since },
      });
      if (doneIds.length) constrainDispatchIds(listFilter, { $nin: doneIds });
    }

    const paymentPending = ["1", "true"].includes(
      String(req.query.paymentPending || "").toLowerCase()
    );

    ensureDispatchListIndexes();
    ensureHotPathIndexes();

    let pagination = null;
    let docs = [];
    if (paymentPending) {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = hasPaging
        ? Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20))
        : 0;
      const candidates = await Dispatch.find(listFilter)
        .sort({ createdAt: -1 })
        .select(
          "_id orderIds orderDispatchDetails.orderId orderDispatchDetails.dispatchQuantity"
        )
        .lean();
      const dueIds = await filterDispatchIdsWithOpenDue(candidates);
      const pageIds = hasPaging ? dueIds.slice((page - 1) * limit, page * limit) : dueIds;
      if (hasPaging) {
        pagination = {
          total: dueIds.length,
          page,
          limit,
          pages: Math.max(1, Math.ceil(dueIds.length / limit) || 1),
        };
      }
      if (!pageIds.length) {
        return res.status(200).json(
          generateResponse(
            "Success",
            "Dispatches fetched successfully",
            [],
            undefined,
            pagination || undefined
          )
        );
      }
      const pageDocs = await Dispatch.find({ _id: { $in: pageIds } })
        .select(listSelect)
        .lean();
      const rank = new Map(pageIds.map((id, index) => [String(id), index]));
      docs = pageDocs.sort(
        (a, b) => (rank.get(String(a._id)) ?? 0) - (rank.get(String(b._id)) ?? 0)
      );
    } else if (hasPaging) {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const [total, pageDocs] = await Promise.all([
        Dispatch.countDocuments(listFilter),
        Dispatch.find(listFilter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .select(listSelect)
          .lean(),
      ]);
      pagination = {
        total,
        page,
        limit,
        pages: Math.max(1, Math.ceil(total / limit) || 1),
      };
      docs = pageDocs;
      if (!docs.length) {
        return res.status(200).json(
          generateResponse(
            "Success",
            "Dispatches fetched successfully",
            [],
            undefined,
            pagination
          )
        );
      }
    } else {
      docs = await Dispatch.find(listFilter)
        .sort({ createdAt: -1 })
        .select(listSelect)
        .lean();
    }

    const pageOrderIds = [];
    for (const doc of docs) {
      for (const id of doc.orderIds || []) pageOrderIds.push(id);
    }
    const agriPromise = getPendingLinkedAgriLoads(pageOrderIds);
    const hydrated = await hydrateDispatchesForList(docs, { summary: summaryList });
    const ordered = await attachAgriLoadFlagsToDispatches(hydrated, agriPromise);


    res.status(200).json(
      generateResponse(
        "Success",
        "Dispatches fetched successfully",
        ordered,
        undefined,
        pagination ? { ...pagination, pagination } : undefined
      )
    );
  } catch (error) {
    console.error("Error in getDispatches:", error);
    next(error);
  }
});
// Get single dispatch controller
const getDispatch = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  console.log("hiii");
  try {
    const resolved = await findDispatchDocumentFlexible(id);
    if (!resolved) {
      return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
    }
    const dispatch = await Dispatch.findById(resolved._id)
      .populate({ path: "tripId", select: "tripNumber kmRun rent otherCharges tripRemark" })
      .populate({
        path: "orderIds",
        populate: [
          {
            path: "farmer",
            select:
              "name mobileNumber village taluka talukaName district districtName state stateName aadharNumber aadhaarNumber",
          },
          {
            path: "dealer",
            select: "name phoneNumber location jobTitle",
          },
          {
            path: "salesPerson",
            select: "name phoneNumber location jobTitle",
          },
          {
            path: "plantName",
            select: "name variety type subtypes sowingAllowed",
          },
          {
            path: "cavity",
            select: "name cavity numberPerCrate",
          },
          {
            path: "bookingSlot",
            select: "startDay endDay month",
          },
        ],
      })
      .lean(); // Using lean() for better performance

    if (!dispatch) {
      return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
    }
    const tripDoc = dispatch.tripId && typeof dispatch.tripId === "object" ? dispatch.tripId : null;

    // Separately get all relevant tray data to ensure we have the info
    const trayIds = [];

    // Collect all cavity IDs from pickupDetails
    dispatch.plantsDetails.forEach((plant) => {
      if (Array.isArray(plant.pickupDetails)) {
        plant.pickupDetails.forEach((pickup) => {
          if (pickup.cavity) {
            trayIds.push(pickup.cavity);
          }
        });
      }

      // Collect all cavity IDs from crates
      if (Array.isArray(plant.crates)) {
        plant.crates.forEach((crate) => {
          if (crate.cavity) {
            trayIds.push(crate.cavity);
          }
        });
      }
    });

    // Get unique tray IDs
    const uniqueTrayIds = [...new Set(trayIds.map((id) => id.toString()))];

    // Fetch all relevant trays in one query
    const trays = await Tray.find({ _id: { $in: uniqueTrayIds } }).lean();

    // Create a lookup map for easy access
    const trayMap = trays.reduce((map, tray) => {
      map[tray._id.toString()] = tray;
      return map;
    }, {});

    // Transform the response to ensure all fields are included
    const transformedDispatch = {
      _id: dispatch._id,
      name: dispatch.name,
      transportId: dispatch.transportId,
      driverName: dispatch.driverName,
      driverMobile: dispatch.driverMobile || "",
      vehicleName: dispatch.vehicleName,
      vehicleNumber: dispatch.vehicleNumber || "",
      ownerId: dispatch.ownerId || null,
      driverId: dispatch.driverId || null,
      vehicleId: dispatch.vehicleId || null,
      routeNotes: dispatch.routeNotes || "",
      driverRemark: dispatch.driverRemark || "",
      vehicleRemark: dispatch.vehicleRemark || "",
      isInstantPickup: Boolean(dispatch.isInstantPickup),
      isDeleted: dispatch.isDeleted || false,
      returnedPlants: dispatch.returnedPlants || 0,
      damagedPlants: dispatch.damagedPlants || 0,
      deliveryChallanPdfUrl: dispatch.deliveryChallanPdfUrl || "",
      deliveryChallanPdfGeneratedAt: dispatch.deliveryChallanPdfGeneratedAt || null,
      completeInvoicePdfUrl: dispatch.completeInvoicePdfUrl || "",
      completeInvoicePdfGeneratedAt: dispatch.completeInvoicePdfGeneratedAt || null,
      transportStatus: dispatch.transportStatus || "PENDING",
      trip: tripDoc
        ? {
            tripNumber: tripDoc.tripNumber || "",
            kmRun: tripDoc.kmRun ?? null,
            rent: tripDoc.rent ?? null,
            otherCharges: tripDoc.otherCharges ?? null,
            tripRemark: tripDoc.tripRemark || "",
          }
        : null,
      orderDispatchDetails: dispatch.orderDispatchDetails || [], // Include dispatch details
      plantsDetails: dispatch.plantsDetails.map((plant) => {
        // Calculate cavity count
        const uniqueCavities = new Set();
        if (Array.isArray(plant.pickupDetails)) {
          plant.pickupDetails.forEach((pickup) => {
            if (pickup.cavity) {
              uniqueCavities.add(pickup.cavity.toString());
            }
          });
        }

        return {
          name: plant.name,
          id: plant.id,
          plantId: plant.plantId,
          subTypeId: plant.subTypeId,
          quantity: plant.quantity,
          totalPlants: plant.totalPlants,
          cavityCount: uniqueCavities.size,
          pickupDetails: Array.isArray(plant.pickupDetails)
            ? plant.pickupDetails.map((pickup) => {
                const cavityId = pickup.cavity
                  ? pickup.cavity.toString()
                  : null;
                const tray = cavityId ? trayMap[cavityId] : null;
                console.log("tray", tray);
                return {
                  shade: pickup.shade,
                  shadeName: pickup.shadeName,
                  quantity: pickup.quantity,
                  cavity: cavityId,
                  cavityName: tray ? tray.name : pickup.cavityName || "",
                  numberPerCrate: tray ? tray.numberPerCrate : null,
                  cavitySize: tray ? tray.cavity : null,
                };
              })
            : [],
          crates: Array.isArray(plant.crates)
            ? plant.crates.map((crate) => {
                const cavityId = crate.cavity ? crate.cavity.toString() : null;
                const tray = cavityId ? trayMap[cavityId] : null;
                console.log("tray", tray);

                return {
                  cavity: cavityId,
                  cavityName: tray ? tray.name : crate.cavityName || "",
                  cavitySize: tray ? tray.cavity : null,
                  numberPerCrate: tray ? tray.numberPerCrate : null,
                  crateCount: crate.crateCount,
                  plantCount: crate.plantCount,
                  crateDetails: crate.crateDetails || [],
                };
              })
            : [],
        };
      }),
      orderIds: dispatch.orderIds.map((order) => {
        const pn = order.plantName;
        const plantNameId =
          pn && typeof pn === "object" ? pn._id : pn;
        const plantSubtypeId = order.plantSubtype;
        const subtypeDoc =
          typeof pn === "object" && pn?.subtypes && plantSubtypeId
            ? pn.subtypes.find(
                (st) => String(st._id) === String(plantSubtypeId)
              )
            : null;
        const plantDisplayName =
          typeof pn === "object" && pn?.name ? pn.name : "";
        const subtypeDisplayName = subtypeDoc?.name || "";
        const line0 = Array.isArray(order.plantLineItems)
          ? order.plantLineItems[0]
          : null;
        const resolvedPlantName =
          plantDisplayName ||
          line0?.plantNameSnapshot ||
          "";
        const resolvedSubtypeName =
          subtypeDisplayName ||
          line0?.plantSubtypeSnapshot ||
          "";
        return {
        _id: order._id,
        orderId: order.orderId,
        order: order.orderId,
        deliveryChallanInvoiceNumber: order.deliveryChallanInvoiceNumber || "",
        officialDeliveryChallanNumber: order.officialDeliveryChallanNumber || "",
        officialNonBillableDeliveryChallanNumber:
          order.officialNonBillableDeliveryChallanNumber || "",
        farmer: order.farmer,
        salesPerson: order.salesPerson,
        plantName: order.plantName,
        plantNameId,
        plantSubtype: plantSubtypeId
          ? { _id: plantSubtypeId, name: resolvedSubtypeName }
          : plantSubtypeId,
        plantSubtypeId,
        plantType: plantNameId
          ? { _id: plantNameId, name: resolvedPlantName }
          : resolvedPlantName
            ? { name: resolvedPlantName }
            : undefined,
        plantLineItems: order.plantLineItems || [],
        plantDetails: {
          name: resolvedPlantName,
          subtypeName: resolvedSubtypeName,
        },
        details: {
          plantID: plantNameId,
          plantSubtypeID: plantSubtypeId,
          plant: resolvedPlantName ? { name: resolvedPlantName } : undefined,
          plantSubtype: resolvedSubtypeName
            ? { name: resolvedSubtypeName }
            : undefined,
          farmer: order.farmer,
          orderid: order._id,
        },
        cavity: order.cavity,
        bookingSlot: order.bookingSlot,
        numberOfPlants: order.numberOfPlants,
        remainingPlants: orderRemainingOrBookable(order),
        rate: order.rate,
        payment: order.payment,
        orderStatus: order.orderStatus,
        returnedPlants: order.returnedPlants,
        damagedPlants: order.damagedPlants,
        returnReason: order.returnReason,
        returnHistory: order.returnHistory || [],
        quotaSource: order.quotaSource,
        additionalPlants: order.additionalPlants,
        dealerOrder: order.dealerOrder,
        orderBookingDate: order.orderBookingDate,
        deliveryDate: order.deliveryDate,
        notes: order.notes,
        dispatchHistory: order.dispatchHistory || [],
        freight: order.freight || null,
        freightCharges: order.freightCharges ?? 0,
        batchNumber: order.batchNumber || "",
        deliveryCompleteBatch: order.deliveryCompleteBatch || null,
        expectedNursery: order.expectedNursery || "",
        orderRemarks: order.orderRemarks || [],
        };
      }),
      createdAt: dispatch.createdAt,
      updatedAt: dispatch.updatedAt,
    };

    const response = generateResponse(
      "Success",
      "Dispatch fetched successfully",
      transformedDispatch
    );

    res.status(200).json(response);
  } catch (error) {
    console.error("Error in getDispatch:", error);
    next(error);
  }
});

/** Lean dispatch + tray map for server-side PDFs (same populate as getDispatch). */
async function loadDispatchLeanForPdfGeneration(dispatchObjectId) {
  const dispatch = await Dispatch.findById(dispatchObjectId)
    .populate({ path: "tripId" })
    .populate({
      path: "orderIds",
      populate: [
        {
          path: "farmer",
          select:
            "name mobileNumber village taluka talukaName district districtName state stateName aadharNumber aadhaarNumber",
        },
        {
          path: "dealer",
          select: "name phoneNumber location jobTitle",
        },
        {
          path: "salesPerson",
          select: "name phoneNumber location jobTitle",
        },
        {
          path: "plantName",
          select: "name variety type subtypes sowingAllowed",
        },
        {
          path: "cavity",
          select: "name cavity numberPerCrate",
        },
        {
          path: "bookingSlot",
          select: "startDay endDay month",
        },
      ],
    })
    .lean();

  if (!dispatch) return null;

  const trayIds = [];
  (dispatch.plantsDetails || []).forEach((plant) => {
    if (Array.isArray(plant.pickupDetails)) {
      plant.pickupDetails.forEach((pickup) => {
        if (pickup.cavity) trayIds.push(pickup.cavity);
      });
    }
    if (Array.isArray(plant.crates)) {
      plant.crates.forEach((crate) => {
        if (crate.cavity) trayIds.push(crate.cavity);
      });
    }
  });
  const uniqueTrayIds = [...new Set(trayIds.map((id) => id.toString()))];
  const trays = await Tray.find({ _id: { $in: uniqueTrayIds } }).lean();
  const trayMap = trays.reduce((map, tray) => {
    map[tray._id.toString()] = tray;
    return map;
  }, {});
  return { dispatch, trayMap };
}

const regenerateDispatchPdfs = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const perm = getOrderUpdateUserContext(
    resolveUserForOrderUpdatePermissions(req) || req.user
  );
  if (!perm.canEditOrderCore) {
    return next(new AppError("You are not allowed to generate dispatch PDFs", 403));
  }

  const resolved = await findDispatchDocumentFlexible(id);
  if (!resolved) {
    return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const allowedTypes = new Set(["delivery_challan", "complete_invoice"]);
  let types = ["delivery_challan", "complete_invoice"];
  if (Array.isArray(body.types) && body.types.length > 0) {
    types = body.types
      .map((t) => String(t).trim().toLowerCase())
      .filter((t) => allowedTypes.has(t));
  }
  if (!types.length) {
    types = ["delivery_challan", "complete_invoice"];
  }

  const loaded = await loadDispatchLeanForPdfGeneration(resolved._id);
  if (!loaded) {
    return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
  }

  const { dispatch } = loaded;

  if (types.includes("complete_invoice") && String(dispatch.transportStatus || "").toUpperCase() === "CANCELLED") {
    return next(
      new AppError(
        "Invoice PDF is not available for cancelled dispatches",
        400
      )
    );
  }

  const force = Boolean(body.force);

  const dispatchObjectId = String(dispatch._id);
  const now = new Date();
  const $set = {};
  const $push = {};

  if (types.includes("delivery_challan")) {
    const prevUrl = String(dispatch.deliveryChallanPdfUrl || "").trim();
    if (prevUrl && !force) {
      // reuse existing DC PDF
    } else {
      const buf = await buildDeliveryChallanPdfBuffer(dispatch);
      const url = await uploadToS3(buf, `delivery-challan-${dispatchObjectId}-${Date.now()}.pdf`, {
        folder: `dispatch-pdfs/${dispatchObjectId}`,
      });
      $set.deliveryChallanPdfUrl = url;
      $set.deliveryChallanPdfGeneratedAt = now;
      if (prevUrl) {
        $push.deliveryChallanPdfHistory = {
          url: prevUrl,
          generatedAt: dispatch.deliveryChallanPdfGeneratedAt || null,
          replacedAt: now,
          generatedBy: req.user?._id || undefined,
        };
      }
    }
  }

  if (types.includes("complete_invoice")) {
    if (String(dispatch.transportStatus || "").toUpperCase() !== "DELIVERED") {
      return next(
        new AppError(
          "Complete the order form first to generate the invoice (dispatch must be DELIVERED)",
          400
        )
      );
    }
    const prevUrl = String(dispatch.completeInvoicePdfUrl || "").trim();
    if (prevUrl && !force) {
      // reuse existing invoice PDF
    } else {
      const invoiceAadhars =
        body.invoiceAadhars && typeof body.invoiceAadhars === "object" ? body.invoiceAadhars : {};
      const overrideMap = normalizeInvoiceNumberOverrides(body.invoiceNumberOverrides);

      // Allocate official invoice numbers (once) + apply duplicate overrides on orders
      const orders = Array.isArray(dispatch.orderIds) ? dispatch.orderIds : [];
      for (const order of orders) {
        const orderId = order?._id || order;
        if (!orderId) continue;
        const oid = String(orderId);
        const override = overrideMap.get(oid);
        if (override) {
          await applyInvoiceNumberOverrides(oid, override);
        }
        const fullOrder =
          order && typeof order === "object" && order.plantName
            ? order
            : await Order.findById(orderId).lean();
        if (!fullOrder) continue;
        // Re-read after override so mapper sees manual* fields
        const refreshed = await Order.findById(orderId)
          .select(
            "officialInvoiceNumber officialNonBillableInvoiceNumber manualInvoiceNumber manualNonBillableInvoiceNumber plantLineItems plantName plantSubtype"
          )
          .lean();
        const orderForEnsure = { ...fullOrder, ...(refreshed || {}) };
        const { setFields } = await ensureOfficialInvoiceSetFields(orderForEnsure);
        if (Object.keys(setFields).length) {
          await Order.findByIdAndUpdate(orderId, { $set: setFields });
        }
      }

      // Reload orders with invoice fields for PDF mapping
      const reloaded = await loadDispatchLeanForPdfGeneration(resolved._id);
      const dispatchForPdf = reloaded?.dispatch || dispatch;

      const buf = await buildCompleteInvoicePdfBuffer(dispatchForPdf, {
        aadharByOrderId: invoiceAadhars,
      });
      const url = await uploadToS3(buf, `complete-invoice-${dispatchObjectId}-${Date.now()}.pdf`, {
        folder: `dispatch-pdfs/${dispatchObjectId}`,
      });
      $set.completeInvoicePdfUrl = url;
      $set.completeInvoicePdfGeneratedAt = now;
      if (prevUrl) {
        $push.completeInvoicePdfHistory = {
          url: prevUrl,
          generatedAt: dispatch.completeInvoicePdfGeneratedAt || null,
          replacedAt: now,
          generatedBy: req.user?._id || undefined,
        };
      }
    }
  }

  const updateDoc = Object.keys($set).length || Object.keys($push).length ? { $set, ...(Object.keys($push).length ? { $push } : {}) } : null;

  const updated = updateDoc
    ? await Dispatch.findByIdAndUpdate(dispatch._id, updateDoc, { new: true })
        .select(
          "deliveryChallanPdfUrl deliveryChallanPdfGeneratedAt deliveryChallanPdfHistory completeInvoicePdfUrl completeInvoicePdfGeneratedAt completeInvoicePdfHistory"
        )
        .lean()
    : await Dispatch.findById(dispatch._id)
        .select(
          "deliveryChallanPdfUrl deliveryChallanPdfGeneratedAt deliveryChallanPdfHistory completeInvoicePdfUrl completeInvoicePdfGeneratedAt completeInvoicePdfHistory"
        )
        .lean();

  if (!updated) {
    return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
  }

  res.status(200).json(
    generateResponse("Success", "Dispatch PDFs generated", {
      deliveryChallanPdfUrl: updated.deliveryChallanPdfUrl || "",
      deliveryChallanPdfGeneratedAt: updated.deliveryChallanPdfGeneratedAt || null,
      deliveryChallanPdfHistory: updated.deliveryChallanPdfHistory || [],
      completeInvoicePdfUrl: updated.completeInvoicePdfUrl || "",
      completeInvoicePdfGeneratedAt: updated.completeInvoicePdfGeneratedAt || null,
      completeInvoicePdfHistory: updated.completeInvoicePdfHistory || [],
    })
  );
});

const removeTransport = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  req._orderEditAlertQueue = [];

  try {
    const { transportId } = req.params;

    // Find the dispatch document
    const dispatch = await Dispatch.findOne({ transportId }).session(session);

    if (!dispatch) {
      await session.abortTransaction();
      return res.status(404).json({
        success: false,
        message: "Transport not found",
      });
    }

    const ordersUpdated = [];

    // Update orders to restore quantities (ledger-safe)
    if (dispatch.orderDispatchDetails && dispatch.orderDispatchDetails.length > 0) {
      for (const orderDispatch of dispatch.orderDispatchDetails) {
        const order = await Order.findById(orderDispatch.orderId).session(session);

        if (!order) {
          console.log(`Order not found: ${orderDispatch.orderId}`);
          continue;
        }

        const dispatchHistoryEntry = order.dispatchHistory?.find(
          (entry) =>
            entry?.dispatchId &&
            String(entry.dispatchId) === String(dispatch._id)
        );

        if (dispatchHistoryEntry) {
          const restoredRemainingPlants =
            orderRemainingOrBookable(order) +
            (Number(dispatchHistoryEntry.quantity) || 0);
          const nextHist = (order.dispatchHistory || []).filter(
            (h) =>
              !(
                h?.dispatchId &&
                String(h.dispatchId) === String(dispatch._id)
              )
          );
          const nextCurrent =
            String(order.currentDispatchId || "") === String(dispatch._id)
              ? computeCurrentDispatchIdAfterHistoryChange(nextHist, dispatch._id)
              : order.currentDispatchId;

          await applyDispatchCancelOrderRevert({
            order,
            orderId: orderDispatch.orderId,
            restoredRemaining: restoredRemainingPlants,
            dispatchOid: dispatch._id,
            nextCurrent,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "remove_transport_restore",
            pullDispatchId: dispatch._id,
          });

          ordersUpdated.push({
            orderId: order.orderId,
            restoredQuantity: dispatchHistoryEntry.quantity,
            newRemainingPlants: restoredRemainingPlants,
          });
        } else if (String(order.currentDispatchId || "") === String(dispatch._id)) {
          await applyDispatchCancelOrderRevert({
            order,
            orderId: orderDispatch.orderId,
            restoredRemaining: orderRemainingOrBookable(order),
            dispatchOid: dispatch._id,
            nextCurrent: null,
            session,
            userId: req.user?._id,
            req,
            contextLabel: "remove_transport_no_history",
          });
        }
      }
    } else {
      const ids = dispatch.orderIds || [];
      for (const oid of ids) {
        const o = await Order.findById(oid).session(session);
        if (!o) continue;
        const patch =
          String(o.currentDispatchId || "") === String(dispatch._id)
            ? {
                currentDispatchId: null,
                orderStatus: "FARM_READY",
              }
            : {
                orderStatus: "FARM_READY",
              };
        await voidDcWhenDispatchLeavesOrder({
          order: o,
          nextStatus: patch.orderStatus,
          dispatchId: dispatch._id,
          userId: req.user?._id,
          session,
          reason: "dispatch:remove_transport_legacy_bulk",
        });
        await updateOrderWithLedgerSync({
          orderId: oid,
          existingDoc: o,
          session,
          userId: req.user?._id,
          req,
          contextLabel: "remove_transport_legacy_bulk",
          updateOperation: {
            $set: patch,
            // Schema enum rejects dispatchDayKey: null — clear with $unset.
            $unset: { dispatchDayKey: 1, dispatchTargetDate: 1 },
          },
        });
      }
    }

    const affectedOrderIds = Array.from(
      new Set(
        (dispatch.orderDispatchDetails && dispatch.orderDispatchDetails.length > 0
          ? dispatch.orderDispatchDetails.map((od) => String(od?.orderId || "").trim())
          : (dispatch.orderIds || []).map((oid) => String(oid || "").trim())
        ).filter(Boolean)
      )
    )
      .filter((id) => mongoose.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    if (affectedOrderIds.length > 0) {
      const linkedAgriRows = await AgriSalesOrder.find({
        linkedNurseryOrderId: { $in: affectedOrderIds },
        agriLoadStatus: "LOADED",
        orderStatus: { $nin: ["CANCELLED", "REJECTED"] },
      }).session(session);

      for (const row of linkedAgriRows) {
        row.agriLoadStatus = "PENDING_LOAD";
        row.loadedAt = null;
        row.loadedBy = null;
        if (!Array.isArray(row.activityLog)) row.activityLog = [];
        row.activityLog.push({
          action: "DISPATCH_UPDATED",
          description: `Reset to PENDING_LOAD because dispatch ${dispatch.transportId} was removed.`,
          performedBy: req.user?._id || req.user?.id || null,
          performedByName: req.user?.name || "System",
          metadata: {
            agriLoadStatus: "PENDING_LOAD",
            source: "DISPATCH_DELETE_ROLLBACK",
            dispatchId: dispatch._id,
            transportId: dispatch.transportId,
          },
        });
        await row.save({ session });
      }
    }

    // Delete the dispatch document
    await Dispatch.deleteOne({ _id: dispatch._id }, { session });

    await session.commitTransaction();
    fireOrderEditWhatsAppAlerts(
      req._orderEditAlertQueue,
      req.user?.name || req.user?.email || "Unknown"
    );
    delete req._orderEditAlertQueue;

    return res.status(200).json({
      success: true,
      message: "Transport removed and orders updated successfully",
      data: {
        transportId: dispatch.transportId,
        ordersUpdated,
      },
    });
  } catch (error) {
    await session.abortTransaction();
    console.error("Error in removeTransport:", error);
    return res.status(500).json({
      success: false,
      message: "Error removing transport",
      error: error.message,
    });
  } finally {
    session.endSession();
  }
};
const handleDispatchReturns = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const { orderUpdates, expectedNursery: bodyExpectedNursery, tripData } = req.body || {};

  const session = await mongoose.startSession();
  session.startTransaction();
  req._orderEditAlertQueue = [];

  try {
    const dispatch = await findDispatchDocumentFlexible(id, session);

    if (!dispatch) {
      return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
    }
    const dispatchOid = dispatch._id;

    // Calculate total returned and damaged plants for this completion submit.
    const totalReturnedPlants =
      orderUpdates?.reduce(
        (sum, order) => sum + (Number(order.returnedPlants) || 0),
        0
      ) || 0;
    const totalDamagedPlants =
      orderUpdates?.reduce(
        (sum, order) => sum + (Number(order.damagedPlants) || 0),
        0
      ) || 0;

    // Update dispatch with returned plants and transport status
    const updatedDispatch = await Dispatch.findByIdAndUpdate(
      dispatchOid,
      {
        returnedPlants: totalReturnedPlants,
        damagedPlants: totalDamagedPlants,
        transportStatus: "DELIVERED", // Update transport status to DELIVERED
      },
      { new: true, runValidators: true, session }
    );

    // Upsert Trip document with vehicle trip details if provided.
    // With a freight slip, km/charges come only from the slip's final entry.
    if (
      tripData &&
      !dispatch.freightSlipId &&
      (tripData.kmRun != null || tripData.rent != null || tripData.otherCharges != null || tripData.remark)
    ) {
      const tripSet = {
        vehicleId: dispatch.vehicleId || undefined,
        vehicleName: dispatch.vehicleName || "",
        vehicleNumber: dispatch.vehicleNumber || "",
        driverName: dispatch.driverName || "",
        driverContact: dispatch.driverMobile || "",
        dispatchId: dispatchOid,
        orderIds: dispatch.orderIds,
        status: "delivered",
        endDate: new Date(),
      };
      if (tripData.kmRun != null && tripData.kmRun !== "") tripSet.kmRun = Number(tripData.kmRun);
      if (tripData.rent != null && tripData.rent !== "") tripSet.rent = Number(tripData.rent);
      if (tripData.otherCharges != null && tripData.otherCharges !== "") tripSet.otherCharges = Number(tripData.otherCharges);
      if (tripData.remark) tripSet.tripRemark = String(tripData.remark);

      const existingTrip = await Trip.findOne({ dispatchId: dispatchOid })
        .select("tripNumber")
        .session(session);
      const tripNumber =
        existingTrip?.tripNumber ||
        (await allocateTripNumber(Trip, { transportId: dispatch.transportId }));

      const trip = await Trip.findOneAndUpdate(
        { dispatchId: dispatchOid },
        {
          $set: tripSet,
          $setOnInsert: { tripNumber },
        },
        { new: true, upsert: true, session, setDefaultsOnInsert: true }
      );
      if (!trip.tripNumber) {
        await Trip.findByIdAndUpdate(trip._id, { tripNumber }, { session });
      }
      await Dispatch.findByIdAndUpdate(dispatchOid, { tripId: trip._id }, { session });
    }

    // Create map of order updates (normalize keys — orderId may be string or ObjectId)
    const orderUpdatesMap =
      orderUpdates?.reduce((map, update) => {
        if (update?.orderId != null) {
          map[String(update.orderId)] = update;
        }
        return map;
      }, {}) || {};

    // Update all orders and their booking slots
    const orderUpdatePromises = dispatch.orderIds.map(async (orderId) => {
      // First get the order (populate for ledger descriptions / quota release)
      const order = await Order.findById(orderId)
        .populate("farmer", "name village")
        .populate("plantName", "name subtypes")
        .session(session);

      if (!order) return null;

      // Get the update data for this order
      const orderUpdate = orderUpdatesMap[String(orderId)];
      if (!orderUpdate) {
        // If no update data found for this order, return the original order
        return order;
      }

      // Get the returns for this order
      const returnsForThisOrder = Math.max(
        0,
        Number.isNaN(Number(orderUpdate.returnedPlants))
          ? 0
          : Number(orderUpdate.returnedPlants)
      );
      const damagedForThisOrder = Math.max(
        0,
        Number.isNaN(Number(orderUpdate.damagedPlants))
          ? 0
          : Number(orderUpdate.damagedPlants)
      );

      const hasAdditionalUpdate =
        orderUpdate.additionalPlants !== undefined &&
        orderUpdate.additionalPlants !== null;
      const additionalPlantsValue = hasAdditionalUpdate
        ? Math.max(
            0,
            Number.isNaN(Number(orderUpdate.additionalPlants))
              ? 0
              : Number(orderUpdate.additionalPlants)
          )
        : order.additionalPlants || 0;

      // Order total always from DB base + (payload additional when editing additional only)
      const totalOrderedPlants =
        (order.numberOfPlants || 0) + additionalPlantsValue;

      // Calculate the total returnedPlants (existing + new returns)
      const existingReturnedPlants = order.returnedPlants || 0;
      const totalReturnedPlants = existingReturnedPlants + returnsForThisOrder;
      const existingDamagedPlants = order.damagedPlants || 0;
      const totalDamagedPlants = existingDamagedPlants + damagedForThisOrder;

      if (totalReturnedPlants + totalDamagedPlants > totalOrderedPlants) {
        const orderDisplayId = order.orderId || order._id?.toString();
        throw new AppError(
          `Returned + damaged plants cannot exceed the total plants for Order #${orderDisplayId}`,
          400
        );
      }

      // Prepare update object for the order - initially empty
      const orderUpdateData = {};
      // findByIdAndUpdate does not run mongoose save hooks — keep gross booked count on the order in sync
      orderUpdateData.totalPlants = totalOrderedPlants;

      if (hasAdditionalUpdate) {
        orderUpdateData.additionalPlants = additionalPlantsValue;
        orderUpdateData.totalPlants = totalOrderedPlants;

        if (orderUpdate.additionalPlantsChangeReason) {
          orderUpdateData.additionalPlantsChangeReason =
            orderUpdate.additionalPlantsChangeReason;
        }
        if (orderUpdate.additionalPlantsChangeNotes) {
          orderUpdateData.additionalPlantsChangeNotes =
            orderUpdate.additionalPlantsChangeNotes;
        }
        if (orderUpdate.additionalPlantsChangedBy) {
          orderUpdateData.additionalPlantsChangedBy =
            orderUpdate.additionalPlantsChangedBy;
        }

        await Dispatch.updateOne(
          { _id: dispatch._id, "orderDispatchDetails.orderId": order._id },
          {
            $set: {
              "orderDispatchDetails.$.additionalPlants": additionalPlantsValue,
              "orderDispatchDetails.$.totalPlantsAfterAdjustments":
                totalOrderedPlants,
            },
          },
          { session }
        );
      }

      // Check if action properties exist with updated format from frontend
      const completeOrder = orderUpdate.actions?.completeOrder === true;
      const finalStatusFromActions = orderUpdate.actions?.finalStatus;
      const nurseryRemaining = orderRemainingOrBookable(order);

      // Prefer explicit finalStatus from UI (e.g. READY_FOR_DISPATCH when remainingPlants > 0)
      let orderStatusToSet = null;
      if (finalStatusFromActions) {
        orderStatusToSet = finalStatusFromActions;
      } else if (completeOrder) {
        orderStatusToSet = "COMPLETED";
      } else if (returnsForThisOrder > 0) {
        orderStatusToSet = "PARTIALLY_COMPLETED";
      }

      // Stale UI (remainingPlants shown as bookable total when DB has 0) must not revert to queue.
      if (
        nurseryRemaining === 0 &&
        returnsForThisOrder === 0 &&
        (completeOrder || orderStatusToSet === "READY_FOR_DISPATCH")
      ) {
        orderStatusToSet = "COMPLETED";
      }

      if (orderStatusToSet) {
        orderUpdateData.orderStatus = orderStatusToSet;
      }

      let returnHistoryEntry = null;
      // Only update return-related fields if there are actual returns
      if (returnsForThisOrder > 0) {
        orderUpdateData.returnedPlants = totalReturnedPlants;

        if (orderUpdate.returnReason) {
          orderUpdateData.returnReason = orderUpdate.returnReason;
        }

        // Return history tracks only the quantity that came back to stock.
        returnHistoryEntry = {
          date: new Date(),
          quantity: returnsForThisOrder,
          reason: orderUpdate.returnReason || "Return from dispatch",
          dispatchId: dispatch._id,
          processedBy: req.user ? req.user._id : undefined,
        };
      }

      if (damagedForThisOrder > 0) {
        orderUpdateData.damagedPlants = totalDamagedPlants;
      }

      // remainingPlants = undispatched at nursery; returns do not increase it.
      if (hasAdditionalUpdate) {
        const prevRem = Number(order.remainingPlants) || 0;
        const prevAdd = order.additionalPlants || 0;
        const deltaAdd = additionalPlantsValue - prevAdd;
        orderUpdateData.remainingPlants = Math.max(0, prevRem + deltaAdd);
      }

      const previousFarmerFreight = resolveFarmerFreightShare(order);
      let freightForTotal = previousFarmerFreight;
      const freightPayload =
        orderUpdate.freight !== undefined && orderUpdate.freight !== null
          ? orderUpdate.freight
          : orderUpdate.freightCharges;
      if (freightPayload !== undefined && freightPayload !== null) {
        const normalizedFreight = normalizeFreightInput(freightPayload, {
          userId: req.user?._id,
        });
        if (normalizedFreight) {
          freightForTotal = normalizedFreight.freightCharges;
          orderUpdateData.freight = normalizedFreight.freight;
          orderUpdateData.freightCharges = normalizedFreight.freightCharges;
        }
      }

      const newPaymentSubdocs = buildDispatchCompletePaymentSubdocs(
        orderUpdate.newPayments,
        req.user,
        order
      );

      const collectedAmount = roundMoney(
        (order.payment || []).reduce((sum, payment) => {
          if (payment?.paymentStatus === "COLLECTED") {
            return sum + (payment.paidAmount || 0);
          }
          return sum;
        }, 0) + sumCollectedFromNewPaymentSubdocs(newPaymentSubdocs)
      );

      const recalculatedTotalAmount = roundMoney(
        (order.rate || 0) * totalOrderedPlants + freightForTotal
      );
      const isPaymentComplete = collectedAmount >= recalculatedTotalAmount;

      orderUpdateData.orderPaymentStatus = isPaymentComplete
        ? "COMPLETED"
        : "PENDING";
      orderUpdateData.paymentCompleted = isPaymentComplete;

      const globalNursery =
        bodyExpectedNursery != null && String(bodyExpectedNursery).trim() !== ""
          ? String(bodyExpectedNursery).trim()
          : null;
      const perOrderNursery =
        orderUpdate?.expectedNursery != null &&
        String(orderUpdate.expectedNursery).trim() !== ""
          ? String(orderUpdate.expectedNursery).trim()
          : null;
      const nurseryToSet = perOrderNursery || globalNursery;
      if (nurseryToSet) {
        orderUpdateData.expectedNursery = nurseryToSet;
      }

      const batchSnapshot = resolveCompleteDispatchBatch({
        dispatch,
        orderId: order._id,
        order,
        clientPayload: {
          batchNumber: orderUpdate.batchNumber,
          batchId: orderUpdate.batchId,
          pollyhouse: orderUpdate.pollyhouse,
          secondaryInwardId: orderUpdate.secondaryInwardId,
          batchSource: orderUpdate.batchSource,
          requiresPollyhouse: orderUpdate.requiresPollyhouse === true,
        },
      });
      orderUpdateData.batchNumber = batchSnapshot.batchNumber;

      const shouldApplyShedDeduction =
        completeOrder ||
        orderStatusToSet === "COMPLETED" ||
        orderUpdateData.orderStatus === "COMPLETED";

      let deliveryCompleteBatch = batchSnapshot;
      if (shouldApplyShedDeduction) {
        const deductionResult = await applyCompleteDispatchShedDeduction({
          session,
          order,
          dispatch,
          batchSnapshot,
          returnsForThisOrder,
          damagedForThisOrder,
          performedBy: req.user?._id,
        });
        deliveryCompleteBatch =
          deductionResult?.batchSnapshot ?? batchSnapshot;
      }
      orderUpdateData.deliveryCompleteBatch = deliveryCompleteBatch;

      // Split returns between dealer plant quota vs nursery slot (hybrid orders)
      const fromWallet =
        Number(order.originalQuotaAllocation?.fromWallet) ||
        Number(order.quotaUsed) ||
        0;
      const fromSlot =
        Number(order.originalQuotaAllocation?.fromSlot) || 0;
      const prevDealerReturned = Number(order.dealerQuotaReturnedPlants) || 0;
      const prevSlotReturned = Number(order.nurserySlotReturnedPlants) || 0;

      const isDealerQuotaOrder =
        order.quotaSource === "dealer" && fromWallet > 0;

      let dealerReleaseQty = 0;
      let slotReleaseQty = 0;

      // Dealer cash wallet: credit-back proportional to COLLECTED wallet-funded payments
      let walletReturnCreditAmount = 0;
      const totalWalletCollected = roundMoney(
        (order.payment || []).reduce((sum, p) => {
          if (p.paymentStatus === "COLLECTED" && p.isWalletPayment) {
            return sum + (Number(p.paidAmount) || 0);
          }
          return sum;
        }, 0)
      );
      if (
        totalReturnedPlants > 0 &&
        totalOrderedPlants > 0 &&
        totalWalletCollected > 0
      ) {
        const cumulativeTarget = roundMoney(
          totalWalletCollected * (totalReturnedPlants / totalOrderedPlants)
        );
        const prevApplied = Number(order.walletReturnCreditApplied) || 0;
        walletReturnCreditAmount = Math.max(
          0,
          Math.min(
            cumulativeTarget - prevApplied,
            roundMoney(totalWalletCollected - prevApplied)
          )
        );
      }

      // Returns always go back to quota/slot inventory. Damaged qty is recorded separately.
      if (returnsForThisOrder > 0) {
        if (isDealerQuotaOrder) {
          const dealerCap = Math.max(0, fromWallet - prevDealerReturned);
          dealerReleaseQty = Math.min(returnsForThisOrder, dealerCap);
          const slotCap = Math.max(0, fromSlot - prevSlotReturned);
          slotReleaseQty = Math.min(
            Math.max(0, returnsForThisOrder - dealerReleaseQty),
            slotCap
          );
        } else {
          slotReleaseQty = returnsForThisOrder;
        }
      }

      // Skip update if there's nothing to update (which should never happen now
      // since we always set an orderStatus)
      if (Object.keys(orderUpdateData).length === 0) {
        return order;
      }

      // Update the order
      const updateOperation = {
        $set: orderUpdateData,
      };
      const pushPayload = {};
      if (returnHistoryEntry) {
        pushPayload.returnHistory = returnHistoryEntry;
      }
      if (
        orderUpdateData.freightCharges !== undefined &&
        orderUpdateData.freightCharges !== previousFarmerFreight
      ) {
        const nextFreight = orderUpdateData.freight || {};
        pushPayload.orderEditHistory = {
          field: "freightCharges",
          previousValue: previousFarmerFreight,
          newValue: orderUpdateData.freightCharges,
          changedBy: req.user ? req.user._id : undefined,
          notes: `Freight farmer share set to ₹${orderUpdateData.freightCharges} of ₹${nextFreight.totalAmount ?? orderUpdateData.freightCharges} (company ₹${nextFreight.companyShareAmount ?? 0})`,
        };
      }
      if (newPaymentSubdocs.length > 0) {
        pushPayload.payment = { $each: newPaymentSubdocs };
      }
      if (Object.keys(pushPayload).length > 0) {
        updateOperation.$push = pushPayload;
      }
      if (
        dealerReleaseQty > 0 ||
        slotReleaseQty > 0 ||
        walletReturnCreditAmount > 0
      ) {
        updateOperation.$inc = {};
        if (dealerReleaseQty > 0) {
          updateOperation.$inc.dealerQuotaReturnedPlants = dealerReleaseQty;
        }
        if (slotReleaseQty > 0) {
          updateOperation.$inc.nurserySlotReturnedPlants = slotReleaseQty;
        }
        if (walletReturnCreditAmount > 0) {
          updateOperation.$inc.walletReturnCreditApplied = walletReturnCreditAmount;
        }
      }

      const updatedOrder = await updateOrderWithLedgerSync({
        orderId,
        existingDoc: order,
        updateOperation,
        session,
        userId: req.user?._id,
          req,
        contextLabel: "complete_dispatch_order_update",
        ledgerSyncOptions: { orderEditSource: "dispatch_complete" },
      });

      if (newPaymentSubdocs.length > 0) {
        const farmerInfo = formatOrderWalletDescriptionContext(order);
        await applyWalletForDispatchNewPayments(
          updatedOrder,
          newPaymentSubdocs,
          farmerInfo,
          req.user?._id,
          session
        );
      }

      if (walletReturnCreditAmount > 0) {
        const dealerId = await resolveFundingDealerId(updatedOrder);
        if (dealerId) {
          await DealerWallet.addPayment(
            dealerId,
            walletReturnCreditAmount,
            `Dispatch return credit-back (wallet-funded payment) — Order ${
              updatedOrder.orderId ?? order._id
            }`,
            req.user?._id,
            "ADJUSTMENT",
            updatedOrder._id,
            session,
            { source: "dispatch_return" }
          );
        }
      }

      if (dealerReleaseQty > 0) {
        const orderForRelease =
          typeof updatedOrder?.toObject === "function"
            ? updatedOrder.toObject()
            : { ...updatedOrder };
        orderForRelease.farmer = order.farmer;
        orderForRelease.plantName = order.plantName;
        await releaseDealerQuotaPartial(
          orderForRelease,
          dealerReleaseQty,
          session,
          req.user?._id
        );
      }

      // Return to nursery slot: company / regular orders, or hybrid slot portion only (not dealer-only quota)
      if (slotReleaseQty > 0 && order.bookingSlot) {
        const slotDoc = await PlantSlot.findOne(
          { "subtypeSlots.slots._id": order.bookingSlot },
          { "subtypeSlots.$": 1 }
        )
          .populate("plantId", "sowingAllowed")
          .session(session);

        const isSowingAllowed = slotDoc?.plantId?.sowingAllowed || false;
        const isReadyPlantsOrder = !!(
          order.productMappingId && order.productName
        );

        const slotInc = {
          "subtypeSlots.$[subtypeSlot].slots.$[slot].totalBookedPlants":
            -slotReleaseQty,
        };
        if (isReadyPlantsOrder) {
          slotInc[
            "subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"
          ] = -slotReleaseQty;
        } else if (!isSowingAllowed) {
          slotInc[
            "subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"
          ] = slotReleaseQty;
        }

        const { updatePlantSlotCapped } = await import(
          "../utility/shrinkPlantSlotTrails.js"
        );
        await updatePlantSlotCapped(
          { "subtypeSlots.slots._id": order.bookingSlot },
          { $inc: slotInc },
          {
            arrayFilters: [
              { "subtypeSlot.slots._id": order.bookingSlot },
              { "slot._id": order.bookingSlot },
            ],
            session,
          }
        );
      }

      return updatedOrder;
    });

    const updatedOrders = await Promise.all(orderUpdatePromises);

    // Check if any order update failed
    if (updatedOrders.includes(null)) {
      await session.abortTransaction();
      return next(new AppError("One or more orders not found", 404));
    }

    await applyCompleteFormShedReturns({
      session,
      dispatch,
      orderUpdates,
      updatedOrders,
      performedBy: req.user?._id,
    });

    const existingSlip = await FreightSlip.findOne({ dispatchId: dispatchOid }).session(session);
    if (existingSlip) {
      if (existingSlip.status !== "FINAL") {
        await finalizeSlip({
          dispatchId: dispatchOid,
          input: {},
          user: req.user,
          source: "WEB",
          session,
        });
      } else {
        await ensureDriverPayment({ dispatchId: dispatchOid, user: req.user, session });
      }
    }

    await session.commitTransaction();
    fireOrderEditWhatsAppAlerts(
      req._orderEditAlertQueue,
      req.user?.name || req.user?.email || "Unknown"
    );
    delete req._orderEditAlertQueue;

    scheduleDispatchPdfGeneration(updatedDispatch._id, ["complete_invoice"]);

    const { scheduleAfterDeliveryWhatsAppForDispatch } = await import(
      "../services/afterDeliveryWhatsapp.service.js"
    );
    scheduleAfterDeliveryWhatsAppForDispatch(String(updatedDispatch._id));

    const response = generateResponse(
      "Success",
      "Dispatch completed, delivery status updated, and returns processed successfully",
      {
        dispatch: updatedDispatch,
        updatedOrders,
      }
    );

    res.status(200).json(response);
  } catch (error) {
    await session.abortTransaction();
    next(error);
  } finally {
    session.endSession();
  }
});
/*
Example payload:
{
  "orderUpdates": [
    {
      "orderId": "6773f61461f4388d1bb59b7b",
      "returnedPlants": 100,
      "returnReason": "Quality issues with plants",
      "batchNumber": "B-2026-042",
      "batchId": "65f1234567890abcdef12345",
      "pollyhouse": "PH-3",
      "secondaryInwardId": "65f1234567890abcdef12346",
      "batchSource": "shed_stock",
      "requiresPollyhouse": false,
      "actions": { "completeOrder": true, "finalStatus": "COMPLETED" }
    }
  ]
}
When shedLoadedBatches has one row, server ignores client batch fields and uses vehicle load.
Banana orders require an existing lagwad/vehicle batch (manual unknown lots are rejected).
Other plants may omit batch or type a lot; typed lots that match stock should send shed_stock.
*/

/*
Example payload:
{
  "orderUpdates": [
    {
      "orderId": "65f1234567890abcdef12345",
      "returnedPlants": 6,
      "returnReason": "Plants damaged during transit"
    },
    {
      "orderId": "65f1234567890abcdef12346",
      "returnedPlants": 4,
      "returnReason": "Quality issues"
    }
  ]
}
*/

export { handleDispatchReturns };

// ── assignRoute ───────────────────────────────────────────────────────────────
// PATCH /dispatch/assign-route
// Pre-dispatch step: assign a vehicle + driver to a planned set of orders.
// Also optionally marks those orders as READY_FOR_DISPATCH.
// ─────────────────────────────────────────────────────────────────────────────
const buildReadyDispatchGroupCode = () =>
  `RDG-${Date.now().toString(36).toUpperCase()}-${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()}`;

const getOrderPlantCountForGroup = (order) =>
  Number(order?.totalPlants || order?.numberOfPlants || 0);

const assignRoute = catchAsync(async (req, res, next) => {
  const {
    orderIds,
    vehicleId,
    driverId,
    driverName: bodyDriverName,
    driverMobile: bodyDriverMobile,
    vehicleName: bodyVehicleName,
    vehicleNumber: bodyVehicleNumber,
    routeId,
    routeNotes,
    driverRemark: bodyDriverRemark,
    vehicleRemark: bodyVehicleRemark,
    groupName,
    markReady = false,
  } = req.body;

  if (!Array.isArray(orderIds) || orderIds.length === 0) {
    return next(new AppError("orderIds array is required", 400));
  }

  let resolvedDriverName = bodyDriverName || "";
  let resolvedDriverMobile = bodyDriverMobile || "";
  let resolvedVehicleName = bodyVehicleName || "";
  let resolvedVehicleNumber = bodyVehicleNumber || "";
  let resolvedVehicleId = null;
  let resolvedDriverId = null;
  let resolvedOwnerId = null;

  if (vehicleId && mongoose.isValidObjectId(String(vehicleId))) {
    const vehicle = await Vehicle.findById(vehicleId).lean();
    if (vehicle) {
      resolvedVehicleId = vehicle._id;
      resolvedVehicleName = resolvedVehicleName || vehicle.name || "";
      resolvedVehicleNumber = resolvedVehicleNumber || vehicle.number || "";
      if (vehicle.ownerId) resolvedOwnerId = vehicle.ownerId;
      if (!resolvedDriverName) {
        resolvedDriverName = vehicle.driverName || "";
        resolvedDriverMobile = resolvedDriverMobile || vehicle.driverMobile || "";
      }
    }
  }

  if (driverId && mongoose.isValidObjectId(String(driverId))) {
    const driver = await VehicleDriver.findById(driverId).lean();
    if (driver) {
      resolvedDriverId = driver._id;
      resolvedDriverName = resolvedDriverName || driver.name || "";
      resolvedDriverMobile = resolvedDriverMobile || driver.mobile || "";
      if (!resolvedOwnerId && driver.ownerId) resolvedOwnerId = driver.ownerId;
    }
  }

  const driverRemark = String(bodyDriverRemark ?? "").trim();
  const vehicleRemark = String(bodyVehicleRemark ?? "").trim();
  const routeNotesStr = String(routeNotes ?? "").trim();
  const routeIdStr = routeId != null ? String(routeId).trim() : "";
  const groupNotes = String(groupName ?? "").trim();

  const assignedAt = new Date();
  const assignedBy = req.user?._id || null;

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const validIds = orderIds
      .filter((id) => mongoose.isValidObjectId(String(id)))
      .map((id) => new mongoose.Types.ObjectId(String(id)));

    if (validIds.length === 0) {
      await session.abortTransaction();
      return next(new AppError("No valid order IDs provided", 400));
    }

    let readyDispatchGroup = null;
    const canMergeGroup = resolvedVehicleId || routeIdStr;
    if (canMergeGroup) {
      const mergeFilter = { status: "DRAFT" };
      if (resolvedVehicleId) mergeFilter.vehicleId = resolvedVehicleId;
      if (routeIdStr) mergeFilter.routeId = routeIdStr;
      readyDispatchGroup = await ReadyDispatchGroup.findOne(mergeFilter).session(
        session
      );
    }

    const mergedIdSet = new Set(
      (readyDispatchGroup?.orderIds || []).map((id) => String(id))
    );
    validIds.forEach((id) => mergedIdSet.add(String(id)));
    const mergedOrderIds = [...mergedIdSet].map(
      (id) => new mongoose.Types.ObjectId(id)
    );

    const allOrdersForTotal = await Order.find({
      _id: { $in: mergedOrderIds },
    })
      .select("totalPlants numberOfPlants")
      .session(session)
      .lean();
    const totalPlants = allOrdersForTotal.reduce(
      (sum, o) => sum + getOrderPlantCountForGroup(o),
      0
    );

    const groupFleetSet = {
      ownerId: resolvedOwnerId || null,
      vehicleId: resolvedVehicleId || null,
      driverId: resolvedDriverId || null,
      vehicleNumber: resolvedVehicleNumber || "",
      vehicleName: resolvedVehicleName || "",
      driverName: resolvedDriverName || "",
      driverMobile: resolvedDriverMobile || "",
      vehicleRef: resolvedVehicleNumber || resolvedVehicleName || "",
      routeId: routeIdStr,
      routeNotes: routeNotesStr,
      driverRemark,
      vehicleRemark,
      orderIds: mergedOrderIds,
      totalPlants,
      ...(groupNotes ? { notes: groupNotes } : {}),
      ...(assignedBy ? { createdBy: assignedBy } : {}),
    };

    if (readyDispatchGroup) {
      Object.assign(readyDispatchGroup, groupFleetSet);
      await readyDispatchGroup.save({ session });
    } else {
      [readyDispatchGroup] = await ReadyDispatchGroup.create(
        [
          {
            groupCode: buildReadyDispatchGroupCode(),
            status: "DRAFT",
            ...groupFleetSet,
          },
        ],
        { session }
      );
    }

    const orderSet = {
      assignedVehicle: resolvedVehicleNumber || resolvedVehicleName,
      assignedAt,
      readyDispatchGroupId: readyDispatchGroup._id,
      driverRemark,
      vehicleRemark,
      ...(routeIdStr ? { routeId: routeIdStr } : {}),
      ...(assignedBy ? { assignedBy } : {}),
    };

    await Order.updateMany(
      { _id: { $in: validIds } },
      { $set: orderSet },
      { session }
    );

    let readyCount = 0;
    if (markReady) {
      const farmReadyOrders = await Order.find(
        { _id: { $in: validIds }, orderStatus: "FARM_READY" },
        "_id orderStatus"
      )
        .session(session)
        .lean();

      for (const ord of farmReadyOrders) {
        await Order.findByIdAndUpdate(
          ord._id,
          appendStatusChangeToUpdate(
            { $set: { orderStatus: "READY_FOR_DISPATCH" } },
            ord.orderStatus,
            { userId: assignedBy, reason: "dispatch:assign_route_mark_ready" }
          ),
          { session }
        );
        readyCount++;
      }
    }

    await session.commitTransaction();

    res.status(200).json(
      generateResponse("Success", "Route assigned successfully", {
        assignedOrderCount: validIds.length,
        readyForDispatchCount: readyCount,
        vehicleName: resolvedVehicleName,
        vehicleNumber: resolvedVehicleNumber,
        driverName: resolvedDriverName,
        driverMobile: resolvedDriverMobile,
        vehicleId: resolvedVehicleId,
        driverId: resolvedDriverId,
        ownerId: resolvedOwnerId,
        routeId: routeIdStr || null,
        routeNotes: routeNotesStr,
        driverRemark,
        vehicleRemark,
        readyDispatchGroupId: readyDispatchGroup._id,
        groupCode: readyDispatchGroup.groupCode,
      })
    );
  } catch (err) {
    await session.abortTransaction();
    next(err);
  } finally {
    session.endSession();
  }
});

// ── bulkMarkReady ─────────────────────────────────────────────────────────────
// PATCH /dispatch/bulk-mark-ready
// Move a batch of orders to READY_FOR_DISPATCH (from FARM_READY or any pre-dispatch status).
// ─────────────────────────────────────────────────────────────────────────────
const bulkMarkReady = catchAsync(async (req, res, next) => {
  const { orderIds } = req.body;

  if (!Array.isArray(orderIds) || orderIds.length === 0) {
    return next(new AppError("orderIds array is required", 400));
  }

  const validIds = orderIds
    .filter((id) => mongoose.isValidObjectId(String(id)))
    .map((id) => new mongoose.Types.ObjectId(String(id)));

  if (validIds.length === 0) {
    return next(new AppError("No valid order IDs provided", 400));
  }

  const { getDispatchTargetDateFromKey } = await import("../utility/dispatchDay.js");
  const { applyEarlyDispatch } = await import("../services/earlyDispatch.service.js");
  const dispatchDayKey = "TODAY";
  const dispatchTargetDate = getDispatchTargetDateFromKey(dispatchDayKey);

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const eligibleOrders = await Order.find({
      _id: { $in: validIds },
      orderStatus: { $in: ["FARM_READY", "PROCESSING", "ACCEPTED"] },
    })
      .session(session);

    let updatedCount = 0;
    for (const ord of eligibleOrders) {
      const filteredBody = {
        orderStatus: "READY_FOR_DISPATCH",
        dispatchDayKey,
        dispatchTargetDate,
      };

      if (dispatchTargetDate) {
        await applyEarlyDispatch({
          order: ord,
          dispatchTargetDate,
          session,
          filteredBody,
          userId: req.user?._id,
        });
      }

      const { __earlyDispatchSlotHandled, ...setFields } = filteredBody;

      await Order.findByIdAndUpdate(
        ord._id,
        appendStatusChangeToUpdate(
          { $set: setFields },
          ord.orderStatus,
          { userId: req.user?._id, reason: "dispatch:bulk_mark_ready" }
        ),
        { session }
      );
      updatedCount++;
    }

    await session.commitTransaction();

    res.status(200).json(
      generateResponse("Success", "Orders marked as Ready for Dispatch", {
        requestedCount: validIds.length,
        updatedCount,
        skippedCount: validIds.length - eligibleOrders.length,
      })
    );
  } catch (err) {
    await session.abortTransaction();
    next(err);
  } finally {
    session.endSession();
  }
});

/*
Example payload:
{
  "plantsDetails": [
    {
      "id": "ROSE-001",
      "quantity": 90
    }
  ],
  "orderUpdates": [
    {
      "orderId": "65f1234567890abcdef12345",
      "returnedPlants": 6,
      "returnReason": "Plants damaged during transit"
    },
    {
      "orderId": "65f1234567890abcdef12346",
      "returnedPlants": 4,
      "returnReason": "Quality issues"
    }
  ]
}
*/
// Route definition (to be added in routes file):
// router.delete('/transport/:transportId', removeTransport);

const getGiftProductsInStock = catchAsync(async (req, res) => {
  const { listGiftProductsInStock } = await import(
    "../services/dispatchOrderGifts.service.js"
  );
  const products = await listGiftProductsInStock();
  return res.status(200).json(
    generateResponse("Success", "Gift products in stock fetched", products, undefined)
  );
});

const syncDispatchOrderGifts = catchAsync(async (req, res, next) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (!lines.length) {
    return next(new AppError("lines array is required", 400));
  }

  const userId = req.user?._id || req.user?.id;
  if (!userId) return next(new AppError("User authentication required", 401));

  const salesPersonRaw = req.body?.salesPerson;
  const salesPersonId =
    salesPersonRaw && mongoose.isValidObjectId(String(salesPersonRaw))
      ? salesPersonRaw
      : userId;

  const { syncDispatchOrderGiftLines } = await import(
    "../services/dispatchOrderGifts.service.js"
  );

  const result = await syncDispatchOrderGiftLines({
    lines,
    userId,
    salesPersonId,
    performedByName: req.user?.name || "Unknown",
  });

  return res.status(200).json(
    generateResponse("Success", "Dispatch order gifts synced", result, undefined)
  );
});

/** Allocate CMS DC numbers — called only from Dispatched Vehicles → Delivery Challan. */
const ensureDispatchDeliveryChallanNumbers = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const perm = getOrderUpdateUserContext(
    resolveUserForOrderUpdatePermissions(req) || req.user
  );
  if (!perm.canEditOrderCore) {
    return next(new AppError("You are not allowed to update delivery challan numbers", 403));
  }

  const resolved = await findDispatchDocumentFlexible(id);
  if (!resolved) {
    return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
  }

  const loaded = await loadDispatchLeanForPdfGeneration(resolved._id);
  if (!loaded?.dispatch) {
    return next(new AppError(DISPATCH_LOOKUP_NOT_FOUND, 404));
  }

  const updatedCount = await ensureDispatchOrdersDcNumbers(loaded.dispatch);
  const refreshed = await loadDispatchLeanForPdfGeneration(resolved._id);
  const dispatch = refreshed?.dispatch;

  const orders = Array.isArray(dispatch?.orderIds) ? dispatch.orderIds : [];
  const orderDcNumbers = orders.map((order) => ({
    _id: order._id,
    orderId: order.orderId,
    officialDeliveryChallanNumber: order.officialDeliveryChallanNumber || "",
    officialNonBillableDeliveryChallanNumber:
      order.officialNonBillableDeliveryChallanNumber || "",
    deliveryChallanInvoiceNumber: order.deliveryChallanInvoiceNumber || "",
  }));

  return res.status(200).json(
    generateResponse("Success", "Delivery challan numbers ensured", {
      updatedCount,
      orderDcNumbers,
      dispatchId: dispatch?._id,
    })
  );
});

export {
  createDispatch,
  updateDispatch,
  addOrderToDispatch,
  getDispatches,
  getDispatch,
  regenerateDispatchPdfs,
  ensureDispatchDeliveryChallanNumbers,
  removeTransport,
  assignRoute,
  bulkMarkReady,
  detachOrderFromDispatch,
  getGiftProductsInStock,
  syncDispatchOrderGifts,
};
