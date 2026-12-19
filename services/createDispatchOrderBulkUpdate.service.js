import Order from "../models/order.model.js";
import AppError from "../utility/appError.js";
import { getSlotWindowsByIds } from "../utility/findDeliverySlot.js";
import {
  applyPostDispatchDeliveryDateSync,
  shouldApplyDeliveryDateSync,
} from "../utility/syncDeliveryDateToDispatchDay.js";
import {
  assertDispatchQuantityAllowed,
  canDispatchBeyondRemaining,
  orderStatusFromRemaining,
} from "../utility/dispatchOrderStatus.util.js";
import { appendStatusChangeToUpdate } from "../utils/orderStatusAuditHelper.js";
import {
  buildOrderEditHistoryFromDocDiff,
  mergeEditHistoryIntoFilteredBody,
} from "../utils/orderEditHistoryBuilder.js";
import { syncFarmerPlantLedgerForOrderUpdate } from "../utils/farmerPlantOrderLedgerHelper.js";
import {
  emitDispatchCompletedEvent,
  emitPlantOrderUpdateEvents,
} from "../utils/orderEventDualWrite.js";
import { freightFieldsFromDispatchRow } from "../utils/orderFreight.js";

const CONTEXT = "create_dispatch_split_update";

/**
 * Apply every order on a new dispatch in one bulkWrite.
 * Ledger repair scans stay off. Extra-plant quantity still writes the farmer delta.
 */
export async function applyCreateDispatchOrderUpdates({
  rows,
  orderById,
  dispatchId,
  expectedNursery = "",
  driverName = "",
  vehicleName = "",
  req,
  session,
}) {
  const dispatchedAt = new Date();
  const userId = req?.user?._id || null;
  const prepared = [];
  const slotIds = [];

  for (const row of rows) {
    const order = orderById.get(String(row.orderId));
    if (!order) {
      throw new AppError(`Order not found: ${row.orderId}`, 404);
    }

    const { currentRemaining } = assertDispatchQuantityAllowed(
      order,
      row.dispatchQuantity,
      req
    );
    const dispatchQty = Number(row.dispatchQuantity) || 0;
    const extraPlants =
      canDispatchBeyondRemaining(req) && dispatchQty > currentRemaining
        ? dispatchQty - currentRemaining
        : 0;
    const newRemainingPlants = currentRemaining - dispatchQty;
    const newStatus = orderStatusFromRemaining(order, newRemainingPlants);

    if (
      shouldApplyDeliveryDateSync({
        previousStatus: order.orderStatus,
        nextStatus: newStatus,
        previousDeliveryDate: order.deliveryDate,
        dispatchAt: dispatchedAt,
      }) &&
      order.quotaSource !== "dealer" &&
      order.bookingSlot
    ) {
      slotIds.push(order.bookingSlot);
    }

    prepared.push({
      order,
      row,
      extraPlants,
      newRemainingPlants,
      newStatus,
    });
  }

  const slotWindowById = slotIds.length ? await getSlotWindowsByIds(slotIds) : null;
  const ops = [];
  const ledgerJobs = [];
  const pendingEvents = [];
  const alertQueue = req?._orderEditAlertQueue;

  for (const item of prepared) {
    const { order, row, extraPlants, newRemainingPlants, newStatus } = item;
    const dispatchHistoryEntry = {
      date: dispatchedAt,
      quantity: row.dispatchQuantity,
      dispatchId,
      remainingAfterDispatch: newRemainingPlants,
      processedBy: userId,
      driverName,
      vehicleName,
    };
    const freightFields = freightFieldsFromDispatchRow(row, {
      userId,
      order: {
        ...order,
        additionalPlants: Number(order.additionalPlants || 0) + extraPlants,
      },
    });
    const setFields = {
      remainingPlants: newRemainingPlants,
      orderStatus: newStatus,
      currentDispatchId: dispatchId,
      ...(expectedNursery ? { expectedNursery } : {}),
      ...(extraPlants > 0
        ? { additionalPlants: Number(order.additionalPlants || 0) + extraPlants }
        : {}),
      ...(freightFields || {}),
    };
    const updateOperation = {
      $set: setFields,
      $push: { dispatchHistory: dispatchHistoryEntry },
    };

    await applyPostDispatchDeliveryDateSync({
      previousOrder: order,
      nextStatus: newStatus,
      setFields,
      updateOperation,
      session,
      userId,
      slotWindowById,
    });

    const opWithAudit = appendStatusChangeToUpdate(updateOperation, order.orderStatus, {
      userId,
      reason: `dispatch:${CONTEXT}`,
    });
    const previousPlain = order?.toObject?.() ?? order;
    const syntheticNext = { ...previousPlain, ...setFields };
    for (const key of Object.keys(opWithAudit.$unset || {})) {
      syntheticNext[key] = "";
    }
    const historyEntries = buildOrderEditHistoryFromDocDiff(previousPlain, syntheticNext, {
      userId,
      reasonPrefix: `dispatch:${CONTEXT}`,
    });
    if (historyEntries.length > 0) {
      mergeEditHistoryIntoFilteredBody(opWithAudit, historyEntries);
      alertQueue?.push({
        previousOrder: previousPlain,
        updatedOrder: syntheticNext,
        entries: historyEntries,
      });
    }

    ops.push({
      updateOne: {
        filter: { _id: order._id },
        update: opWithAudit,
      },
    });

    if (extraPlants > 0) {
      ledgerJobs.push({ previousOrder: order, updatedOrder: syntheticNext });
    }

    pendingEvents.push({
      orderId: order._id,
      historyEntries,
      dispatchHistoryEntry,
    });
  }

  if (!ops.length) return { updatedCount: 0 };

  const result = await Order.bulkWrite(ops, { session, ordered: true });
  const matched = result.matchedCount ?? result.nMatched ?? 0;
  if (matched !== ops.length) {
    throw new AppError("Failed to update one or more dispatch orders", 500);
  }

  for (const job of ledgerJobs) {
    await syncFarmerPlantLedgerForOrderUpdate(
      job.previousOrder,
      job.updatedOrder,
      userId,
      session,
      { strict: true, skipRepairScans: true }
    );
  }

  for (const event of pendingEvents) {
    emitPlantOrderUpdateEvents({
      orderId: event.orderId,
      editHistoryEntries: event.historyEntries,
      userId,
      actorName: req?.user?.name,
    }).catch((e) => console.error("[OrderEvent] dispatch edit emit:", e?.message || e));
    emitDispatchCompletedEvent(event.orderId, event.dispatchHistoryEntry, {
      userId,
      actorName: req?.user?.name,
    }).catch((e) => console.error("[OrderEvent] dispatch complete emit:", e?.message || e));
  }

  return { updatedCount: ops.length };
}
