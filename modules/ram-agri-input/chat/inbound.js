import crypto from "crypto";
import RamAgriInboundMessage from "./inboundMessage.model.js";
import { DUPLICATE_CONTENT_WINDOW_MS } from "../shared/config.js";

export function contentHash(sender, text) {
  return crypto.createHash("sha256").update(`${sender}|${text}`).digest("hex");
}

/** C09 */
export async function findInboundByExternalId(channel, externalId) {
  if (!externalId) return null;
  return RamAgriInboundMessage.findOne({ channel, externalId }).lean();
}

/** C10 */
export async function findRecentDuplicateContent(sender, hash) {
  const since = new Date(Date.now() - DUPLICATE_CONTENT_WINDOW_MS);
  return RamAgriInboundMessage.findOne({
    sender,
    contentHash: hash,
    createdAt: { $gte: since },
  })
    .sort({ createdAt: -1 })
    .lean();
}

export async function storeInbound(record) {
  try {
    return await RamAgriInboundMessage.create(record);
  } catch (e) {
    if (e?.code === 11000) {
      return RamAgriInboundMessage.findOne({ channel: record.channel, externalId: record.externalId });
    }
    throw e;
  }
}