import { getRamAgriAllowedPhones, isRamAgriInputEnabled, isPhoneAllowedForRamAgri } from "../../shared/config.js";
import { enqueueRamAgriInbound } from "./queue.js";
import { buildSenderKey, loadSession } from "../../chat/session.js";
import { transcribeVoice } from "../../llm/speech.js";
import { readPurchaseInvoice } from "../../purchase/invoiceOcr.service.js";
import { sendWhatsAppText } from "../../../../services/whatsapp/transport.js";

function phone10FromJid(from) {
  const digits = String(from || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function messageId(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

function isVoiceMessage(type) {
  return ["ptt", "audio", "voice"].includes(String(type || "").toLowerCase());
}

function isInvoiceMedia(type, mimetype) {
  const t = String(type || "").toLowerCase();
  if (t === "image") return true;
  if (t !== "document") return false;
  const mime = String(mimetype || "").toLowerCase();
  return !mime || mime === "application/pdf" || mime.startsWith("image/");
}

function looksLikeRamAgri(text) {
  const first = String(text || "")
    .split(/\r?\n/)[0]
    .trim()
    .toLowerCase();
  return /^(onboard|नोंदणी|sell|विक्री|purchase|खरेदी|po|receive|grn|help|मदत|होय|yes|रद्द|cancel|बदल|edit|stock|स्टॉक|balance|बाकी|माल)\b/i.test(
    first
  );
}

function looksLikePurchaseTalk(text) {
  return /(purchase|खरेदी|invoice|इनव्हॉइस|merchant|supplier|पुरवठादार|delivery|डिलिव्हरी|expiry|एक्सपायरी|batch|बॅच|माल आला|goods received|grn)/i.test(
    String(text || "")
  );
}

/**
 * Baileys inbound adapter — returns immediately after enqueue.
 * @param {object} msg adapted inbound message
 */
export async function handleRamAgriWhatsappInbound(msg) {
  if (!isRamAgriInputEnabled()) return { handled: false, reason: "disabled" };
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };

  if (String(msg.chatJid || "").endsWith("@g.us")) return { handled: false, reason: "group" };

  const phone = phone10FromJid(msg.from);
  if (!isPhoneAllowedForRamAgri(phone)) return { handled: false, reason: "not_allowed" };

  const type = msg.type || "text";
  const voice = isVoiceMessage(type);
  let body = String(msg.body || "").trim();
  let transcript = "";

  const session = phone ? await loadSession(buildSenderKey("whatsapp", phone)).catch(() => null) : null;

  if (voice) {
    try {
      const media = typeof msg.downloadMedia === "function" ? await msg.downloadMedia() : null;
      const stt = await transcribeVoice(media?.buffer);
      if (stt.ok) {
        transcript = stt.transcript;
        body = transcript;
      }
    } catch {
      transcript = "";
    }
    const acceptVoice = Boolean(session) || looksLikeRamAgri(body) || looksLikePurchaseTalk(body);
    if (!acceptVoice) return { handled: false, reason: "not_ram_agri" };
    if (!body) {
      const jid = String(msg.chatJid || msg.from || "");
      if (jid) {
        await sendWhatsAppText(jid, "आवाज समजला नाही. Purchase order मजकुरात पाठवा.").catch(() => {});
      }
      return { handled: true, reason: "voice_failed" };
    }
  } else if (isInvoiceMedia(type)) {
    const staffAllowlist = getRamAgriAllowedPhones().length > 0;
    const acceptInvoice =
      Boolean(session) ||
      looksLikeRamAgri(body) ||
      looksLikePurchaseTalk(body) ||
      (!body && staffAllowlist);
    if (!acceptInvoice) return { handled: false, reason: "not_ram_agri" };
    const jid = String(msg.chatJid || msg.from || "");
    let invoiceExtract = null;
    let invoiceSummary = "";
    let invoiceError = "";
    try {
      const media = typeof msg.downloadMedia === "function" ? await msg.downloadMedia() : null;
      if (!media?.buffer?.length) {
        invoiceError = "Invoice फाइल मिळाली नाही. फोटो किंवा PDF पुन्हा पाठवा.";
      } else if (!isInvoiceMedia(type, media.mimetype)) {
        invoiceError = "Invoice साठी फोटो किंवा PDF पाठवा.";
      } else {
        const read = await readPurchaseInvoice(media.buffer, media.mimetype);
        if (!read?.lines?.length && !read?.invoiceNo) {
          invoiceError = "हे invoice दिसत नाही. Purchase bill चा स्पष्ट फोटो पाठवा.";
        } else {
          invoiceExtract = read.draft;
          invoiceSummary = read.summary;
        }
      }
    } catch (err) {
      invoiceError = err?.message || "Invoice वाचता आले नाही. स्पष्ट फोटो पाठवा.";
    }
    const payload = {
      channel: "whatsapp",
      senderId: phone,
      externalId: messageId(msg),
      type: "invoice",
      content: body || "invoice",
      invoiceExtract,
      invoiceSummary,
      invoiceError,
      replyToJid: jid,
    };
    await enqueueRamAgriInbound(payload);
    return { handled: true, reason: "queued" };
  } else {
    if (!body && (type === "text" || type === "chat")) return { handled: false, reason: "empty" };
    const rai = looksLikeRamAgri(body) || Boolean(session);
    if (!rai) return { handled: false, reason: "not_ram_agri" };
  }

  const payload = {
    channel: "whatsapp",
    senderId: phone,
    externalId: messageId(msg),
    type: voice ? "voice" : "text",
    content: body,
    transcript,
    replyToJid: String(msg.chatJid || msg.from || ""),
  };

  await enqueueRamAgriInbound(payload);
  return { handled: true, reason: "queued" };
}
