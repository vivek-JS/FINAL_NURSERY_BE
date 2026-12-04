/**
 * Any number can send "stock WM" or "stock P" and get the excess stock reply.
 */
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { buildExcessStockReply, parseStockPlantQuery } from "./whatsappExcessStock.service.js";

async function replyChat(msg, text) {
  const jid = msg.chatJid || msg.from;
  const body = String(text || "").trim();
  if (!body || !jid) return;
  try {
    if (typeof msg.reply === "function") {
      await msg.reply(body);
      return;
    }
  } catch {
    /* fall through to a plain send */
  }
  await sendWhatsAppText(jid, body);
}

export async function handleExcessStockInboundMessage(msg) {
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  const plant = parseStockPlantQuery(msg.body);
  if (!plant) return { handled: false, reason: "not_stock" };
  const text = await buildExcessStockReply(plant);
  await replyChat(msg, text);
  return { handled: true, reason: "excess_stock", plant: plant.id };
}
