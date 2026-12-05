import mongoose from "mongoose";
import Dispatch from "../models/dispatch.model.js";
import AppError from "../utility/appError.js";
import { uploadToS3 } from "./uploadService.js";
import { buildDeliveryChallanPdfBuffer } from "./dispatchPdfDocuments.service.js";
import { generateAndSaveOrderDeliveryChallanPdf } from "./orderDeliveryChallanPdf.service.js";
import Order from "../models/order.model.js";

const ORDER_POPULATE = [
  {
    path: "farmer",
    select:
      "name mobileNumber village taluka talukaName district districtName state stateName aadharNumber aadhaarNumber",
  },
  { path: "dealer", select: "name phoneNumber location jobTitle" },
  { path: "salesPerson", select: "name phoneNumber location jobTitle" },
  { path: "plantName", select: "name variety type subtypes sowingAllowed" },
  { path: "cavity", select: "name cavity numberPerCrate" },
  { path: "bookingSlot", select: "startDay endDay month" },
];

async function findOpenDispatch(id) {
  const key = String(id || "").trim();
  if (!key) return null;
  const or = [{ transportId: key }];
  if (mongoose.isValidObjectId(key)) or.unshift({ _id: key });
  return Dispatch.findOne({ $or: or, isDeleted: { $ne: true } });
}

async function loadForDc(dispatchId) {
  return Dispatch.findById(dispatchId)
    .populate({ path: "orderIds", populate: ORDER_POPULATE })
    .lean();
}

/**
 * Mark the vehicle cancelled and rewrite its delivery challan with a cancelled stamp.
 * Orders stay on the vehicle so the cancelled trip remains in the list.
 */
export async function cancelDispatchAndRegenDc(id, userId, reason = "Vehicle cancelled") {
  const dispatch = await findOpenDispatch(id);
  if (!dispatch) throw new AppError("Dispatch not found", 404);
  if (String(dispatch.transportStatus || "").toUpperCase() === "DELIVERED") {
    throw new AppError("A delivered dispatch cannot be cancelled", 400);
  }

  const prevUrl = String(dispatch.deliveryChallanPdfUrl || "").trim();
  const now = new Date();
  const cancelReason = String(reason || "Vehicle cancelled").trim() || "Vehicle cancelled";
  dispatch.transportStatus = "CANCELLED";
  dispatch.dcCancelReason = cancelReason;
  await dispatch.save();

  const loaded = await loadForDc(dispatch._id);
  if (!loaded) throw new AppError("Dispatch not found", 404);
  const buf = await buildDeliveryChallanPdfBuffer(loaded);
  const url = await uploadToS3(buf, `delivery-challan-${dispatch._id}-${Date.now()}.pdf`, {
    folder: `dispatch-pdfs/${dispatch._id}`,
  });

  const $set = {
    transportStatus: "CANCELLED",
    dcCancelReason: cancelReason,
    deliveryChallanPdfUrl: url,
    deliveryChallanPdfGeneratedAt: now,
  };
  const update = { $set };
  if (prevUrl && prevUrl !== url) {
    update.$push = {
      deliveryChallanPdfHistory: {
        url: prevUrl,
        generatedAt: dispatch.deliveryChallanPdfGeneratedAt || null,
        replacedAt: now,
        generatedBy: userId || undefined,
      },
    };
  }
  const saved = await Dispatch.findByIdAndUpdate(dispatch._id, update, { new: true })
    .select("transportId transportStatus deliveryChallanPdfUrl deliveryChallanPdfGeneratedAt")
    .lean();

  await rewriteOrderPdfsCancelled(dispatch._id, userId);

  try {
    const { scheduleAdminDispatchWhatsApp } = await import("../utility/adminLoadWhatsApp.js");
    scheduleAdminDispatchWhatsApp(dispatch.toObject?.() || dispatch, { cancelled: true });
  } catch (err) {
    console.error("[cancelDispatch] admin whatsapp:", err?.message || err);
  }

  return {
    _id: saved?._id || dispatch._id,
    transportId: saved?.transportId || dispatch.transportId,
    transportStatus: "CANCELLED",
    dcCancelReason: cancelReason,
    deliveryChallanPdfUrl: saved?.deliveryChallanPdfUrl || url,
    deliveryChallanPdfGeneratedAt: saved?.deliveryChallanPdfGeneratedAt || now,
  };
}

async function rewriteOrderPdfsCancelled(dispatchId, userId) {
  const dispatch = await Dispatch.findById(dispatchId).select("orderIds").lean();
  const ids = [...new Set((dispatch?.orderIds || []).map((id) => String(id)).filter(Boolean))];
  for (const orderId of ids) {
    try {
      await generateAndSaveOrderDeliveryChallanPdf(orderId, {
        asCancelled: true,
        assignNumber: false,
        generatedBy: userId || null,
      });
    } catch (error) {
      console.error(
        `[cancelDispatch] order PDF ${orderId}:`,
        error?.message || error
      );
    }
  }
}

async function dispatchForOrder(order) {
  if (order?.currentDispatchId) {
    const current = await Dispatch.findOne({
      _id: order.currentDispatchId,
      isDeleted: { $ne: true },
    });
    if (current) return current;
  }
  return Dispatch.findOne({ orderIds: order._id, isDeleted: { $ne: true } }).sort({ createdAt: -1 });
}

/**
 * Cancel the vehicle for this delivery challan and reprint the order PDF with the same number.
 */
export async function cancelLedgerDeliveryChallan(orderId, userId) {
  const order = await Order.findById(orderId)
    .select(
      "orderId currentDispatchId officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber deliveryChallanInvoiceNumber deliveryChallanPdfUrl"
    )
    .lean();
  if (!order) throw new AppError("Order not found", 404);
  const number = String(
    order.officialDeliveryChallanNumber ||
      order.officialNonBillableDeliveryChallanNumber ||
      order.deliveryChallanInvoiceNumber ||
      ""
  ).trim();
  if (!number) throw new AppError("This order has no delivery challan number", 400);

  const dispatch = await dispatchForOrder(order);
  if (!dispatch) throw new AppError("No dispatch found for this delivery challan", 404);
  if (String(dispatch.transportStatus || "").toUpperCase() === "DELIVERED") {
    throw new AppError("A delivered dispatch cannot be cancelled", 400);
  }

  const alreadyCancelled = String(dispatch.transportStatus || "").toUpperCase() === "CANCELLED";
  const saved = alreadyCancelled
    ? null
    : await cancelDispatchAndRegenDc(dispatch._id, userId, "Cancel button");

  const fresh = await Order.findById(order._id).select("deliveryChallanPdfUrl").lean();
  let deliveryChallanPdfUrl = String(
    fresh?.deliveryChallanPdfUrl || saved?.deliveryChallanPdfUrl || ""
  ).trim();
  if (!deliveryChallanPdfUrl) {
    try {
      const pdf = await generateAndSaveOrderDeliveryChallanPdf(order._id, {
        force: false,
        assignNumber: false,
        generatedBy: userId || null,
      });
      deliveryChallanPdfUrl = String(pdf?.deliveryChallanPdfUrl || "").trim();
    } catch (error) {
      if (!saved) throw error;
    }
  }

  return {
    orderMongoId: String(order._id),
    number,
    dispatchId: String(dispatch._id),
    transportId: saved?.transportId || dispatch.transportId,
    transportStatus: "CANCELLED",
    dcCancelReason: saved?.dcCancelReason || dispatch.dcCancelReason || "Cancel button",
    deliveryChallanPdfUrl,
    alreadyCancelled,
  };
}
