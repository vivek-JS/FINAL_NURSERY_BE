import mongoose from "mongoose";
import Order from "../../models/order.model.js";
import { isOfficeOrSuper } from "../../controllers/orderSowFromExcess.controller.js";
import { ExcessCoverError } from "../../services/orderExcessBatchCover.service.js";
import { coverOrderFromMortality, previewMortalityCover } from "./coverFromMortality.service.js";

async function assertCanCover(req, orderId) {
  if (!mongoose.Types.ObjectId.isValid(String(orderId || ""))) {
    const err = new ExcessCoverError("ORDER_NOT_FOUND", "Valid order id is required", 400);
    throw err;
  }
  const order = await Order.findById(orderId).select("salesPerson").lean();
  if (!order) throw new ExcessCoverError("ORDER_NOT_FOUND", "Order not found", 404);
  const isOwner = String(order.salesPerson || "") === String(req.user?._id || "");
  if (!isOfficeOrSuper(req.user) && !isOwner) {
    throw new ExcessCoverError(
      "FORBIDDEN",
      "Only Office Admin, Super Admin or the order's salesperson can cover this order",
      403
    );
  }
}

function sendError(res, err) {
  const code = err instanceof ExcessCoverError ? err.statusCode || 400 : 500;
  return res.status(code >= 400 && code < 600 ? code : 500).json({
    success: false,
    code: err?.code || null,
    message: err?.message || "Could not cover from mortality",
  });
}

/** GET /sowing/order/:orderId/mortality-cover */
export async function getMortalityCover(req, res) {
  try {
    await assertCanCover(req, req.params.orderId);
    const data = await previewMortalityCover(req.params.orderId);
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, err);
  }
}

/** POST /sowing/order/:orderId/cover-from-mortality  { entryId } */
export async function postCoverFromMortality(req, res) {
  try {
    await assertCanCover(req, req.params.orderId);
    const result = await coverOrderFromMortality({
      orderId: req.params.orderId,
      entryId: req.body?.entryId,
      userId: req.user?._id,
    });
    return res.json({
      success: true,
      message: `Order #${result.orderNumber} completed from mortality (${Number(result.take || 0).toLocaleString("en-IN")} plants)`,
      data: result,
    });
  } catch (err) {
    return sendError(res, err);
  }
}
