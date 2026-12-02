import catchAsync from "../utility/catchAsync.js";
import generateResponse from "../utility/responseFormat.js";
import AppError from "../utility/appError.js";
import { cancelDispatchAndRegenDc } from "../services/cancelDispatch.service.js";
import {
  getOrderUpdateUserContext,
  resolveUserForOrderUpdatePermissions,
} from "../utils/orderUpdatePermissions.js";

/** POST /dispatched/:id/cancel — cancel the vehicle and regenerate the DC as cancelled. */
export const postCancelDispatch = catchAsync(async (req, res, next) => {
  const perm = getOrderUpdateUserContext(
    resolveUserForOrderUpdatePermissions(req) || req.user
  );
  if (!perm.canEditOrderCore) {
    return next(new AppError("You are not allowed to cancel a dispatch", 403));
  }
  const data = await cancelDispatchAndRegenDc(req.params.id, req.user?._id);
  return res
    .status(200)
    .json(generateResponse("Success", "Dispatch cancelled and delivery challan regenerated", data));
});
