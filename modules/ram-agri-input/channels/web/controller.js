import { handleChatMessage } from "../../chat/core.js";
import { isRamAgriInputEnabled } from "../../shared/config.js";

export async function postChat(req, res) {
  if (!isRamAgriInputEnabled()) {
    return res.status(503).json({ success: false, message: "Ram Agri Input disabled" });
  }
  const { content, sessionVersion, externalId } = req.body || {};
  const user = req.user;
  const senderId = String(user?._id || user?.id || "");
  try {
    const result = await handleChatMessage({
      channel: "web",
      senderId,
      externalId: externalId || `web-${senderId}-${Date.now()}`,
      type: "text",
      content: String(content || ""),
      user,
      sessionVersion,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (e) {
    return res.status(500).json({ success: false, message: e?.message || "Error" });
  }
}