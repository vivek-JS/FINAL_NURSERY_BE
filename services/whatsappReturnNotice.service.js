import mongoose from "mongoose";
import WhatsAppReturnNotice from "../models/whatsappReturnNotice.model.js";
import AppError from "../utility/appError.js";

const BIG_RETURN_QTY = 2000;

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

export function buildReturnNoticeMessage({ variety, plant, qty }) {
  const crop = String(variety || plant || "रोपे").trim() || "रोपे";
  return `काल ${crop} ${fmt(qty)} परत आले · याची बुकिंग लवकर घ्या · रोपे मोठी होतील`;
}

/**
 * Create a ram-live floating notice when return qty is large (≥ 2000).
 */
export async function maybeCreateBigReturnNotice({
  qty,
  plant = "",
  variety = "",
  transportId = "",
  dispatchId = null,
  orderId = null,
  publicOrderCode = "",
  restoredTo = "sowing",
  rawMessage = "",
}) {
  const n = Math.max(0, Math.floor(Number(qty) || 0));
  if (n < BIG_RETURN_QTY) return null;
  const doc = await WhatsAppReturnNotice.create({
    status: "active",
    transportId: String(transportId || "").trim(),
    dispatchId:
      dispatchId && mongoose.isValidObjectId(String(dispatchId)) ? dispatchId : null,
    orderId: orderId && mongoose.isValidObjectId(String(orderId)) ? orderId : null,
    publicOrderCode: publicOrderCode != null ? String(publicOrderCode) : "",
    plant: String(plant || "").trim(),
    variety: String(variety || "").trim(),
    qty: n,
    restoredTo: String(restoredTo || "sowing"),
    messageMarathi: buildReturnNoticeMessage({ variety, plant, qty: n }),
    rawMessage: String(rawMessage || "").trim().slice(0, 500),
  });
  return doc.toObject();
}

export async function listActiveReturnNotices({ limit = 10 } = {}) {
  const lim = Math.min(30, Math.max(1, Math.floor(Number(limit) || 10)));
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const rows = await WhatsAppReturnNotice.find({
    status: "active",
    createdAt: { $gte: since },
  })
    .sort({ createdAt: -1 })
    .limit(lim)
    .lean();
  return { rows };
}

export async function dismissReturnNotice(id, userId = null) {
  if (!mongoose.isValidObjectId(String(id))) throw new AppError("Invalid notice id", 400);
  const doc = await WhatsAppReturnNotice.findById(id);
  if (!doc) throw new AppError("Notice not found", 404);
  if (doc.status === "dismissed") return doc.toObject();
  doc.status = "dismissed";
  doc.dismissedAt = new Date();
  if (userId && mongoose.isValidObjectId(String(userId))) doc.dismissedBy = userId;
  await doc.save();
  return doc.toObject();
}
