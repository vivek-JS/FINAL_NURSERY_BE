import mongoose from "mongoose";
import Order from "../../models/order.model.js";
import { isOfficeOrSuper } from "../../controllers/orderSowFromExcess.controller.js";
import { canCoverSowingOrder } from "../../utils/orderUpdatePermissions.js";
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
  if (!canCoverSowingOrder(req.user) && !isOfficeOrSuper(req.user) && !isOwner) {
    throw new ExcessCoverError(
      "FORBIDDEN",
      "Only Office Admin, Super Admin, Dispatch Manager, or the order's salesperson can cover this order",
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

/** GET /sowing/order/:orderId/mortality-cover ?need= */
export async function getMortalityCover(req, res) {
  try {
    await assertCanCover(req, req.params.orderId);
    const needRaw = req.query?.need;
    const need =
      needRaw != null && String(needRaw).trim() !== ""
        ? Math.max(0, Math.floor(Number(needRaw) || 0))
        : null;
    const data = await previewMortalityCover(req.params.orderId, need != null ? { need } : {});
    return res.json({ success: true, data });
  } catch (err) {
    return sendError(res, err);
  }
}

/** POST /sowing/order/:orderId/cover-from-mortality  { entryId, plants? } */
export async function postCoverFromMortality(req, res) {
  try {
    await assertCanCover(req, req.params.orderId);
    const plantsRaw = req.body?.plants;
    const plants =
      plantsRaw != null && String(plantsRaw).trim() !== ""
        ? Math.max(0, Math.floor(Number(plantsRaw) || 0))
        : null;
    const result = await coverOrderFromMortality({
      orderId: req.params.orderId,
      entryId: req.body?.entryId,
      userId: req.user?._id,
      plants,
    });
    const take = Number(result.take || 0).toLocaleString("en-IN");
    return res.json({
      success: true,
      message: plants != null
        ? `Covered ${take} plants from mortality on order #${result.orderNumber}`
        : `Order #${result.orderNumber} completed from mortality (${take} plants)`,
      data: result,
    });
  } catch (err) {
    return sendError(res, err);
  }
}
