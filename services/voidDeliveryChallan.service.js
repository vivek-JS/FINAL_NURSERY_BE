import mongoose from "mongoose";
import Order from "../models/order.model.js";
import { ensureOfficialDcSetFields } from "./officialDeliveryChallan.service.js";

const LABEL_FIELDS = [
  ["officialDeliveryChallanNumber", "official"],
  ["officialNonBillableDeliveryChallanNumber", "nonBillable"],
  ["deliveryChallanInvoiceNumber", "shared"],
];

export function dcLabelsOnOrder(order) {
  const labels = [];
  const seen = new Set();
  for (const [field, kind] of LABEL_FIELDS) {
    const number = String(order?.[field] || "").trim();
    if (!number || seen.has(`${kind}:${number}`)) continue;
    seen.add(`${kind}:${number}`);
    labels.push({ field, kind, number });
  }
  return labels;
}

/** Numbers still printed on another DISPATCHED order stay live. The rest are cancelled. */
export function partitionDcLabels(labels, liveNumbers) {
  const live = liveNumbers instanceof Set ? liveNumbers : new Set(liveNumbers || []);
  const cancel = [];
  const release = [];
  for (const label of labels || []) {
    if (!label?.number) continue;
    (live.has(label.number) ? release : cancel).push(label);
  }
  return { cancel, release };
}

function historyEntry(label, { reason, dispatchId, userId, pdfUrl, cancelledAt }) {
  return {
    number: label.number,
    field: label.kind,
    status: "CANCELLED",
    reason: String(reason || "").slice(0, 300),
    dispatchId: dispatchId || undefined,
    cancelledAt: cancelledAt || new Date(),
    cancelledBy: userId || null,
    pdfUrl: String(pdfUrl || "").trim(),
  };
}

function rememberCleared(order, fields) {
  for (const field of fields) {
    order[field] = undefined;
    order.unmarkModified?.(field);
  }
}

async function liveHolders(number, orderId, session) {
  const query = Order.find({
    _id: { $ne: orderId },
    orderStatus: "DISPATCHED",
    $or: LABEL_FIELDS.map(([field]) => ({ [field]: number })),
  }).select(LABEL_FIELDS.map(([field]) => field).join(" "));
  if (session) query.session(session);
  return query.lean();
}

/**
 * Dispatch removal put plants back on the order, so this trip's DC is finished.
 * Archive it. The next challan takes the next sequence number.
 * A number still used by another DISPATCHED order is moved there instead of cancelled.
 */
export async function voidDcWhenDispatchLeavesOrder({
  order,
  nextStatus,
  dispatchId = null,
  userId = null,
  session = null,
  reason = "",
  cancelledAt = null,
}) {
  if (!order?._id) return { cancelled: [], released: [] };
  if (String(nextStatus || "").toUpperCase() === "DISPATCHED") {
    return { cancelled: [], released: [] };
  }

  const labels = dcLabelsOnOrder(order);
  if (!labels.length) return { cancelled: [], released: [] };

  const liveNumbers = new Set();
  const holdersByNumber = new Map();
  for (const label of labels) {
    const holders = await liveHolders(label.number, order._id, session);
    if (!holders.length) continue;
    liveNumbers.add(label.number);
    holdersByNumber.set(label.number, holders);
  }

  const { cancel, release } = partitionDcLabels(labels, liveNumbers);
  const pdfUrl = String(order.deliveryChallanPdfUrl || "").trim();
  const unset = {};
  for (const label of labels) unset[label.field] = 1;

  const update = { $unset: unset };
  if (cancel.length || pdfUrl) update.$push = {};
  if (cancel.length) {
    update.$push.deliveryChallanNumberHistory = {
      $each: cancel.map((label) =>
        historyEntry(label, { reason, dispatchId, userId, pdfUrl, cancelledAt })
      ),
    };
  }
  if (pdfUrl) {
    update.$set = { deliveryChallanPdfUrl: "" };
    update.$unset.deliveryChallanPdfGeneratedAt = 1;
    update.$push.deliveryChallanPdfHistory = {
      url: pdfUrl,
      generatedAt: order.deliveryChallanPdfGeneratedAt || null,
      replacedAt: cancelledAt || new Date(),
      generatedBy: userId || undefined,
    };
  }

  await Order.findByIdAndUpdate(order._id, update, { session: session || undefined });
  rememberCleared(order, Object.keys(unset));
  if (pdfUrl) {
    order.deliveryChallanPdfUrl = "";
    order.unmarkModified?.("deliveryChallanPdfUrl");
  }

  for (const label of release) {
    if (label.kind === "shared") continue;
    const holders = holdersByNumber.get(label.number) || [];
    const target = holders.find((holder) => !String(holder[label.field] || "").trim());
    if (!target) continue;
    const moved = await Order.updateOne(
      {
        _id: target._id,
        [label.field]: { $in: [null, ""] },
        deliveryChallanInvoiceNumber: label.number,
      },
      {
        $set: { [label.field]: label.number },
        $unset: { deliveryChallanInvoiceNumber: 1 },
      },
      { session: session || undefined }
    );
    const matched = moved?.matchedCount ?? moved?.n ?? 0;
    if (!matched) {
      await Order.updateOne(
        { _id: order._id },
        {
          $push: {
            deliveryChallanNumberHistory: historyEntry(label, {
              reason,
              dispatchId,
              userId,
              pdfUrl,
              cancelledAt,
            }),
          },
        },
        { session: session || undefined }
      );
      cancel.push(label);
    }
  }

  const cancelled = cancel.map((label) => label.number);
  const cancelledSet = new Set(cancelled);
  return {
    cancelled,
    released: release.map((label) => label.number).filter((number) => !cancelledSet.has(number)),
  };
}

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/**
 * Cancel the order's current DC and issue the next sequence number.
 * The old number stays on deliveryChallanNumberHistory. Same-vehicle copies of that
 * label move to the new number.
 */
export async function reissueDeliveryChallanNumber({
  orderId,
  userId = null,
  reason = "ledger:regenerate",
}) {
  if (!mongoose.isValidObjectId(String(orderId || ""))) {
    throw httpError("Order not found", 404);
  }

  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const order = await Order.findById(orderId).session(session);
    if (!order) throw httpError("Order not found", 404);

    const owned = dcLabelsOnOrder(order).filter((label) => label.kind !== "shared");
    if (!owned.length) throw httpError("This order has no delivery challan number", 400);

    const previousNumber = owned[0].number;
    const pdfUrl = String(order.deliveryChallanPdfUrl || "").trim();
    const seen = new Set();
    const archived = [];
    for (const label of owned) {
      if (seen.has(label.number)) continue;
      seen.add(label.number);
      archived.push(
        historyEntry(label, {
          reason,
          dispatchId: order.currentDispatchId,
          userId,
          pdfUrl,
        })
      );
    }

    const unset = { deliveryChallanPdfGeneratedAt: 1 };
    for (const label of owned) unset[label.field] = 1;
    if (String(order.deliveryChallanInvoiceNumber || "").trim() === previousNumber) {
      unset.deliveryChallanInvoiceNumber = 1;
    }

    const update = {
      $unset: unset,
      $set: { deliveryChallanPdfUrl: "" },
      $push: {
        deliveryChallanNumberHistory: { $each: archived },
      },
    };
    if (pdfUrl) {
      update.$push.deliveryChallanPdfHistory = {
        url: pdfUrl,
        generatedAt: order.deliveryChallanPdfGeneratedAt || null,
        replacedAt: new Date(),
        generatedBy: userId || undefined,
      };
    }

    await Order.updateOne({ _id: order._id }, update, { session });
    const fresh = await Order.findById(order._id).session(session).lean();
    const ensured = await ensureOfficialDcSetFields(fresh, session);
    const number = String(ensured?.primaryLabel || "").trim();
    if (!number || number === previousNumber) {
      throw httpError("Could not issue a new delivery challan number", 500);
    }
    await Order.updateOne({ _id: order._id }, { $set: ensured.setFields }, { session });

    if (order.currentDispatchId) {
      await Order.updateMany(
        {
          _id: { $ne: order._id },
          currentDispatchId: order.currentDispatchId,
          deliveryChallanInvoiceNumber: previousNumber,
        },
        { $set: { deliveryChallanInvoiceNumber: number } },
        { session }
      );
    }

    await session.commitTransaction();
    return { previousNumber, number };
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}
