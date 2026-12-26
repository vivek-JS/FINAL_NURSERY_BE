import {
  dismissReturnNotice,
  listActiveReturnNotices,
} from "../services/secondaryHardeningDispatch/returnNotice.js";

export async function getActiveWhatsAppReturnNotices(req, res) {
  try {
    const data = await listActiveReturnNotices({ limit: req.query?.limit });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || "Failed to list return notices",
    });
  }
}

export async function postDismissWhatsAppReturnNotice(req, res) {
  try {
    const row = await dismissReturnNotice(req.params.id, req.user?._id || req.user?.id);
    return res.status(200).json({ success: true, data: row });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || "Failed to dismiss notice",
    });
  }
}
