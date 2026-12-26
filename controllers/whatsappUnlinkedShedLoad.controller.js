import catchAsync from "../utility/catchAsync.js";
import generateResponse from "../utility/responseFormat.js";
import {
  cancelUnlinkedShedLoad,
  getUnlinkedShedLoadById,
  linkUnlinkedLoadToInstantOrder,
  listUnlinkedShedLoads,
} from "../services/secondaryHardeningDispatch/unlinkedLoad.js";

export const getWhatsAppUnlinkedShedLoads = catchAsync(async (req, res) => {
  const { status, plant, limit, skip } = req.query || {};
  const data = await listUnlinkedShedLoads({
    status: status || "unlinked",
    plant: plant || "",
    limit,
    skip,
  });
  return res.status(200).json(generateResponse("success", "Unlinked shed loads", data));
});

export const getWhatsAppUnlinkedShedLoadOne = catchAsync(async (req, res) => {
  const doc = await getUnlinkedShedLoadById(req.params.id);
  return res.status(200).json(generateResponse("success", "Unlinked shed load", doc));
});

export const postLinkUnlinkedShedLoadToInstant = catchAsync(async (req, res) => {
  const body = req.body || {};
  const userId = req.user?._id || req.user?.id;
  const result = await linkUnlinkedLoadToInstantOrder({
    orderId: body.orderId || req.params.orderId,
    unlinkedLoadId: body.unlinkedLoadId || "",
    inwardSelections: body.inwardSelections || [],
    sowBatchSelections: body.sowBatchSelections || [],
    plantRowIndex: body.plantRowIndex ?? 0,
    performedBy: userId,
  });
  return res
    .status(200)
    .json(generateResponse("success", "Linked and completed instant order", result));
});

export const postCancelUnlinkedShedLoad = catchAsync(async (req, res) => {
  const doc = await cancelUnlinkedShedLoad(req.params.id, req.body?.reason || "");
  return res.status(200).json(generateResponse("success", "Unlinked load cancelled", doc));
});
