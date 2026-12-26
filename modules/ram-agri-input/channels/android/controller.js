import { handleChatMessage } from "../../chat/core.js";
import { isRamAgriInputEnabled } from "../../shared/config.js";

export async function postAndroidChat(req, res) {
  if (!isRamAgriInputEnabled()) {
    return res.status(503).json({ success: false, message: "Ram Agri Input disabled" });
  }
  const { content, idempotencyKey, sessionVersion, confirmed } = req.body || {};
  const user = req.user;
  const senderId = String(user?._id || user?.id || "");
  const externalId = idempotencyKey || `and-${senderId}-${Date.now()}`;
  const text =
    confirmed === true ? "होय" : String(content || "");
  try {
    const result = await handleChatMessage({
      channel: "android",
      senderId,
      externalId,
      type: "text",
      content: text,
      user,
      sessionVersion,
    });
    return res.status(200).json({
      success: true,
      data: result,
      confirmed: Boolean(result?.docNo),
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: e?.message || "Error" });
  }
}