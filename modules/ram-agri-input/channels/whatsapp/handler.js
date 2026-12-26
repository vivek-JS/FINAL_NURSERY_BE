import { isRamAgriInputEnabled, isPhoneAllowedForRamAgri } from "../../shared/config.js";
import { enqueueRamAgriInbound } from "./queue.js";

function phone10FromJid(from) {
  const digits = String(from || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function messageId(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

/**
 * Baileys inbound adapter — returns immediately after enqueue.
 * @param {object} msg adapted inbound message
 */
export async function handleRamAgriWhatsappInbound(msg) {
  if (!isRamAgriInputEnabled()) return { handled: false, reason: "disabled" };
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };

  const body = String(msg.body || "").trim();
  const type = msg.type || "text";
  if (!body && type === "text") return { handled: false, reason: "empty" };

  if (String(msg.chatJid || "").endsWith("@g.us")) return { handled: false, reason: "group" };

  const first = body.split(/\r?\n/)[0].trim().toLowerCase();
  const rai =
    /^(onboard|नोंदणी|sell|विक्री|purchase|खरेदी|help|मदत|होय|yes|रद्द|cancel|stock|स्टॉक|balance|बाकी)\b/i.test(
      first
    );
  if (!rai) return { handled: false, reason: "not_ram_agri" };

  const phone = phone10FromJid(msg.from);
  if (!isPhoneAllowedForRamAgri(phone)) return { handled: false, reason: "not_allowed" };

  const payload = {
    channel: "whatsapp",
    senderId: phone,
    externalId: messageId(msg),
    type: type === "ptt" || type === "audio" ? "voice" : "text",
    content: body,
    replyToJid: String(msg.chatJid || msg.from || ""),
  };

  await enqueueRamAgriInbound(payload);
  return { handled: true, reason: "queued" };
}