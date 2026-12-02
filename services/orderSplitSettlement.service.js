/**
 * After a plant-order split: shrink the parent booking in the farmer and central
 * ledgers, open the child booking, and move collected advance onto the larger order.
 */
import mongoose from "mongoose";
import Order from "../models/order.model.js";
import FarmerPlantOrderLedgerEntry from "../models/farmerPlantOrderLedger.model.js";
import { applyPaymentTimingToPayment } from "../utils/paymentTiming.js";
import { stampPaymentUpdatedBy } from "../utils/paymentAudit.js";
import { syncDirectOrderPaymentTransferLedgers } from "./orderPaymentTransferLedger.service.js";
import {
  ensureFarmerPlantOrderDebit,
  getPlantOrderLineTotal,
  recomputeOrderPaymentCompletion,
  roundMoney,
  syncFarmerPlantLedgerForOrderUpdate,
} from "../utils/farmerPlantOrderLedgerHelper.js";

function collectedPayments(order) {
  return (order?.payment || []).filter(
    (payment) =>
      payment?.paymentStatus === "COLLECTED" &&
      !payment.isWalletPayment &&
      !payment.mainPaymentId &&
      roundMoney(Math.abs(Number(payment.paidAmount || 0))) > 0
  );
}

async function moveOnePayment(sourceOrder, targetOrder, sourcePayment, userId, session, note) {
  const transferId = new mongoose.Types.ObjectId();
  const amount = roundMoney(Math.abs(Number(sourcePayment.paidAmount || 0)));
  const prevSourceStatus = sourcePayment.paymentStatus;
  const targetNumericId = targetOrder.orderId ?? "";
  const sourceNumericId = sourceOrder.orderId ?? "";
  const transferNote = `[Split: advance moved to larger order #${targetNumericId}${note ? ` — ${note}` : ""}]`;
  const prevRemark = sourcePayment.remark ? String(sourcePayment.remark).trim() : "";
  sourcePayment.remark = prevRemark ? `${prevRemark}\n${transferNote}` : transferNote;
  sourcePayment.orderPaymentTransferId = transferId;
  sourcePayment.paymentStatus = "REJECTED";
  await sourceOrder.save({ session });

  const incomingNote = `[Split: advance from smaller order #${sourceNumericId}]`;
  const newPaymentPayload = {
    paidAmount: amount,
    paymentStatus: "PENDING",
    paymentDate: sourcePayment.paymentDate || new Date(),
    bankName: sourcePayment.bankName || "",
    receiptPhoto: Array.isArray(sourcePayment.receiptPhoto) ? [...sourcePayment.receiptPhoto] : [],
    modeOfPayment: sourcePayment.modeOfPayment || "Cash",
    remark: incomingNote,
    chequeNumber: sourcePayment.chequeNumber || undefined,
    transactionId: sourcePayment.transactionId || undefined,
    utrNumber: sourcePayment.utrNumber || undefined,
    customerName: sourcePayment.customerName || undefined,
    isWalletPayment: false,
    transferredFromOrderId: sourceOrder._id,
    transferredFromPaymentId: sourcePayment._id,
    orderPaymentTransferId: transferId,
  };
  applyPaymentTimingToPayment(newPaymentPayload, targetOrder);
  targetOrder.payment.push(newPaymentPayload);
  await targetOrder.save({ session });
  const newPayment = targetOrder.payment[targetOrder.payment.length - 1];
  newPayment.paymentStatus = "COLLECTED";
  stampPaymentUpdatedBy(newPayment, { _id: userId });
  recomputeOrderPaymentCompletion(sourceOrder);
  recomputeOrderPaymentCompletion(targetOrder);
  await sourceOrder.save({ session });
  await targetOrder.save({ session });

  await syncDirectOrderPaymentTransferLedgers(
    {
      sourceOrder,
      sourcePayment,
      targetOrder,
      targetPayment: newPayment,
      transferId,
      userId,
      prevSourceStatus,
    },
    { session }
  );
}

export async function moveAdvanceToLargerOrder(sourceOrder, targetOrder, userId, session, note) {
  const sourceQty = Number(sourceOrder?.numberOfPlants || 0);
  const targetQty = Number(targetOrder?.numberOfPlants || 0);
  if (!(targetQty > sourceQty)) return 0;

  let moved = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    const source = await Order.findById(sourceOrder._id).session(session);
    const target = await Order.findById(targetOrder._id).session(session);
    const payment = collectedPayments(source)[0];
    if (!payment) break;
    await moveOnePayment(source, target, payment, userId, session, note);
    moved += 1;
  }
  return moved;
}

async function bookingNet(orderId, session) {
  const query = FarmerPlantOrderLedgerEntry.find({
    orderId,
    refType: { $in: ["ORDER", "ADJUSTMENT"] },
  }).select("debit credit");
  if (session) query.session(session);
  const rows = await query.lean();
  return roundMoney(
    rows.reduce((sum, row) => sum + (Number(row.debit) || 0) - (Number(row.credit) || 0), 0)
  );
}

/**
 * Parent quantity has already been reduced. Writes the booking decrease, the child
 * booking, then shifts collected payments when the child is the larger order.
 */
export async function settleSplitOrders({ parentBefore, parentAfter, child, userId, session }) {
  await syncFarmerPlantLedgerForOrderUpdate(parentBefore, parentAfter, userId, session);
  await ensureFarmerPlantOrderDebit(child, { userId, session });
  const moved = await moveAdvanceToLargerOrder(
    parentAfter,
    child,
    userId,
    session,
    `split ${child.numberOfPlants} plants`
  );
  return { moved };
}

/**
 * One-time correction when a past split left the full booking and the advance
 * on the smaller order. Idempotent: a second run finds nothing left to post.
 */
export async function repairSplitPair(parentId, childId, userId) {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const parent = await Order.findById(parentId).session(session);
    const child = await Order.findById(childId).session(session);
    if (!parent || !child) throw new Error("Split pair not found");

    const parentTotal = getPlantOrderLineTotal(parent);
    const excess = roundMoney((await bookingNet(parent._id, session)) - parentTotal);
    let posted = 0;
    if (excess > 0.5) {
      const before = parent.toObject();
      const plants = Number(before.numberOfPlants || 0);
      const rate = Number(before.rate || 0) || 1;
      before.numberOfPlants = plants + excess / rate;
      await syncFarmerPlantLedgerForOrderUpdate(before, parent.toObject(), userId, session);
      posted = excess;
    }

    const freshParent = await Order.findById(parent._id).session(session);
    const freshChild = await Order.findById(child._id).session(session);
    const moved = await moveAdvanceToLargerOrder(
      freshParent,
      freshChild,
      userId,
      session,
      "advance follows the larger order"
    );
    await session.commitTransaction();
    return {
      parentOrderId: parent.orderId,
      childOrderId: child.orderId,
      bookingCredit: posted,
      paymentsMoved: moved,
    };
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}
