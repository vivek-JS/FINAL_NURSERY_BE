/**
 * Compact WhatsApp excess sowing requests.
 * Personal chats and the sowing group may send:
 *   २१/१२/२६ १५ नंबर ६०००० , विक्रम ७७ ३००००
 *   excess 23/12/26 W-46 15000
 * Each variety becomes an issued excessive sowing request, ready for Enter sow.
 */

import PlantCms from "../models/plantCms.model.js";
import Product from "../models/product.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import User from "../models/user.model.js";
import { createExcessiveSowingRequest } from "../controllers/excessiveSowing.controller.js";
import { resolveSowingPlantsPerPacket } from "../utility/sowingPlantsPerPacket.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import {
  looksLikeSowingExcessRequestMessage,
  parseSowingExcessRequestWithCatalog,
} from "./sowingWhatsappExcessRequestParser.service.js";

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 500) {
    const first = seenMessageIds.values().next().value;
    if (first) seenMessageIds.delete(first);
  }
  return false;
}

function isEnabled() {
  if (process.env.WHATSAPP_SOWING_INBOUND_ENABLED === "false") return false;
  return process.env.WHATSAPP_ALERTS_ENABLED === "true";
}

function sowingGroupJids() {
  return String(process.env.WHATSAPP_SOWING_GROUP_JID || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function chatIds(msg) {
  return [msg?.chatJid, msg?.from].map((value) => String(value || "").trim()).filter(Boolean);
}

/** Personal DMs, plus the configured sowing group. Other groups are ignored. */
export function isSowingExcessRequestSource(msg, groupJids = sowingGroupJids()) {
  const ids = chatIds(msg);
  if (!ids.length) return false;
  const groupId = ids.find((id) => id.endsWith("@g.us"));
  if (groupId) {
    const allowed = (groupJids || []).map((value) => String(value || "").trim()).filter(Boolean);
    return allowed.includes(groupId);
  }
  return true;
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function messageIdOf(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

async function replyChat(msg, text) {
  const jid = msg?.chatJid || msg?.from;
  const body = String(text || "").trim();
  if (!body || !jid) return;
  try {
    if (typeof msg.reply === "function") {
      await msg.reply(body);
      return;
    }
  } catch {
    /* fall through */
  }
  await sendWhatsAppText(jid, body);
}

async function officeUser() {
  return User.findOne({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: ["SUPER_ADMIN", "SUPERADMIN", "OFFICE_ADMIN", "OFFICEADMIN"] } },
      { jobTitle: { $in: ["SUPER_ADMIN", "SUPERADMIN", "OFFICE_ADMIN", "OFFICEADMIN"] } },
    ],
  }).select("_id role jobTitle name");
}

async function seedProductFor(plantId, subtypeId) {
  return Product.findOne({
    plantId,
    subtypeId,
    category: { $regex: /^seeds$/i },
    isActive: true,
  })
    .select("_id name conversionFactor tentativePlantsPerPacket")
    .lean();
}

async function openRequestFor(plantId, subtypeId, productId) {
  return SowingRequest.findOne({
    plantId,
    subtypeId,
    ...(productId ? { productId } : {}),
    status: { $in: ["pending", "processing", "issued"] },
    sowingCompleted: { $ne: true },
  })
    .select("_id requestNumber status subtypeName packetsRequested")
    .lean();
}

async function alreadyCreatedForMessage(messageId) {
  if (!messageId) return false;
  const escaped = messageId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Boolean(await SowingRequest.exists({ notes: { $regex: `wa:${escaped}` } }));
}

async function callCreateExcess(body, user) {
  let statusCode = 200;
  let payload = null;
  const req = { body: { ...body }, user };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      payload = data;
      return this;
    },
  };
  await createExcessiveSowingRequest(req, res);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    statusCode,
    message: payload?.message || `Save failed (${statusCode})`,
    data: payload?.data || {},
  };
}

function packetsFromPlants(plants, product) {
  const perPacket = resolveSowingPlantsPerPacket(product);
  const packets = Number(plants) / (perPacket > 0 ? perPacket : 1);
  if (!Number.isFinite(packets) || packets <= 0) return 0;
  return Math.round(packets * 1000) / 1000;
}

async function createLine(item, sowDate, user, messageId) {
  const variety = item.subtypeName || item.rawVariety || "variety";
  if (!item.plantId || !item.subtypeId) {
    return `❌ ${item.rawLine || variety}: variety not found`;
  }
  const product = await seedProductFor(item.plantId, item.subtypeId);
  if (!product?._id) {
    return `❌ ${variety}: seed packing not found`;
  }
  const existing = await openRequestFor(item.plantId, item.subtypeId, product._id);
  if (existing) {
    const requestNumber = existing.requestNumber || String(existing._id).slice(-6);
    return `⏳ ${item.plantName} / ${variety}: already open ${requestNumber}`;
  }
  const packets = packetsFromPlants(item.plants, product);
  if (!(packets > 0)) {
    return `❌ ${variety}: quantity`;
  }
  const notes = [
    `WhatsApp excess · sow ${sowDate} · ${item.plants} plants`,
    messageId ? `wa:${messageId}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const saved = await callCreateExcess(
    {
      plantId: item.plantId,
      subtypeId: item.subtypeId,
      productId: String(product._id),
      packetsRequested: packets,
      notes,
    },
    user
  );
  if (!saved.ok) return `❌ ${variety}: ${saved.message}`;
  const requestNumber = saved.data.requestNumber || "";
  const already = /already issued/i.test(saved.message || "");
  if (already) {
    return `⏳ ${item.plantName} / ${variety}: already open ${requestNumber}`.trim();
  }
  if (saved.data?._id && sowDate) {
    await SowingRequest.updateOne(
      { _id: saved.data._id },
      { $set: { requestedDate: new Date(`${sowDate}T06:00:00+05:30`) } }
    );
  }
  return `✅ ${item.plantName} / ${variety}: ${fmt(item.plants)} plants${
    requestNumber ? ` · ${requestNumber}` : ""
  }`;
}

function buildReply(sowDate, lines) {
  return [`🌱 Excess sowing · ${sowDate}`, ...lines, "", "Ready for Enter sow."].join("\n").trim();
}

/**
 * @returns {Promise<{ handled: boolean, reason?: string, requestNumbers?: string[] }>}
 */
export async function handleSowingExcessRequestInboundMessage(msg) {
  const skip = (reason) => ({ handled: false, reason });
  if (!isEnabled()) return skip("disabled");
  if (!msg || msg.fromMe || msg.isStatus) return skip("ignored");
  if (!isSowingExcessRequestSource(msg)) return skip("source_not_allowed");

  const text = String(msg.body || "").trim();
  if (!looksLikeSowingExcessRequestMessage(text)) return skip("not_excess_request");

  const msgId = messageIdOf(msg);
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId && (await alreadyCreatedForMessage(msgId))) {
    markSeen(msgId);
    return { handled: true, reason: "duplicate_db" };
  }
  if (msgId) markSeen(msgId);

  const catalog = await PlantCms.find({ sowingAllowed: true })
    .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
    .lean();
  const parsed = parseSowingExcessRequestWithCatalog(text, catalog);
  if (!parsed?.items?.length) return skip("no_items");

  const user = await officeUser();
  if (!user?._id) {
    await replyChat(msg, "❌ Office user not found");
    return { handled: true, reason: "no_user" };
  }

  const lines = [];
  const requestNumbers = [];
  for (const item of parsed.items) {
    try {
      const line = await createLine(item, parsed.sowDate, user, msgId);
      lines.push(line);
      const match = String(line).match(/·\s+(\S+)\s*$/);
      if (line.startsWith("✅") && match) requestNumbers.push(match[1]);
    } catch (err) {
      lines.push(`❌ ${item.subtypeName || item.rawVariety}: ${err?.message || err}`);
    }
  }

  await replyChat(msg, buildReply(parsed.sowDate, lines));
  return { handled: true, reason: "created", requestNumbers, sowDate: parsed.sowDate };
}
