import crypto from "crypto";
import RamAgriChatSession from "./chatSession.model.js";
import { SESSION_TTL_MS } from "../shared/config.js";

export function buildSenderKey(channel, senderId) {
  return `${channel}:${String(senderId || "").trim()}`;
}

export async function loadSession(senderKey) {
  const row = await RamAgriChatSession.findOne({ senderKey }).lean();
  if (!row) return null;
  if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
    await RamAgriChatSession.deleteOne({ senderKey });
    return null;
  }
  return row;
}

export async function saveSession(senderKey, patch) {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const { versionBump, ...rest } = patch;
  const doc = await RamAgriChatSession.findOneAndUpdate(
    { senderKey },
    {
      $set: {
        ...rest,
        expiresAt,
      },
      $inc: versionBump ? { version: 1 } : {},
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  return doc;
}

export async function clearSession(senderKey) {
  await RamAgriChatSession.deleteOne({ senderKey });
}

export function hashContent(text) {
  return crypto.createHash("sha256").update(String(text || "")).digest("hex");
}