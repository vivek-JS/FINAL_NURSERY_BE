/**
 * Compact WhatsApp excess sowing requests.
 * Personal chats and the sowing group may send:
 *   excess 23/12/26 W-46 15000
 *   excess 28/12/26 W-46 30000, Vikram 77 30000
 * Cancel a pending excess sowing:
 *   cancel sowing 12/12/26
 *   cancel sowin 23-12-2026 w46
 * Each variety becomes an issued excessive sowing request, ready for Enter sow.
 */

import PlantCms from "../models/plantCms.model.js";
import Product from "../models/product.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import User from "../models/user.model.js";
import { createExcessiveSowingRequest } from "../controllers/excessiveSowing.controller.js";
import { cancelSowingRequest } from "../controllers/sowingRequest.controller.js";
import { resolveSowingPlantsPerPacket } from "../utility/sowingPlantsPerPacket.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { requestDateYmd } from "./pendingSowingFollowup.service.js";
import {
  mapPapayaVarietyLabel,
  resolvePlantAndSubtype,
} from "./sowingWhatsappSlipParser.service.js";
import {
  looksLikeSowingExcessRequestMessage,
  parseSowingExcessCancel,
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
  const added = lines.some((line) => String(line).startsWith("✅"));
  return [
    `🌱 Excess sowing · ${sowDate}`,
    ...lines,
    "",
    added ? "This excess sowing is added. Ready for Enter sow." : "Excess sowing was not added.",
  ]
    .join("\n")
    .trim();
}

function compactName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "");
}

function varietyMatchesRequest(request, rawVariety, catalog) {
  const want = String(rawVariety || "").trim();
  if (!want) return true;
  const mapped = mapPapayaVarietyLabel(want);
  const resolved = resolvePlantAndSubtype(mapped.rawCrop, mapped.rawVariety || want, catalog);
  const names = [want, mapped.rawVariety, resolved.subtype?.name]
    .map(compactName)
    .filter(Boolean);
  const have = compactName(request?.subtypeName);
  if (!have) return false;
  return names.some((name) => name === have || have.includes(name) || name.includes(have));
}

async function callCancelExcess(requestId, user) {
  let statusCode = 200;
  let payload = null;
  const req = {
    params: { id: String(requestId) },
    body: { reason: "WhatsApp cancel excess sowing" },
    user,
  };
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
  await cancelSowingRequest(req, res);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    message: payload?.message || `Cancel failed (${statusCode})`,
  };
}

async function handleExcessCancel(msg, text) {
  const parsed = parseSowingExcessCancel(text, { quotedBody: msg?.quotedBody || "" });
  if (!parsed?.sowDate) {
    await replyChat(
      msg,
      "❌ Cancel format:\ncancel sowing 23/12/26\ncancel sowing 23-12-2026 W-46"
    );
    return { handled: true, reason: "cancel_usage" };
  }

  const user = await officeUser();
  if (!user?._id) {
    await replyChat(msg, "❌ Office user not found");
    return { handled: true, reason: "no_user" };
  }

  const catalog = await PlantCms.find({ sowingAllowed: true })
    .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
    .lean();
  const open = await SowingRequest.find({
    isExcessiveSowing: true,
    status: { $in: ["pending", "processing", "issued"] },
    sowingCompleted: { $ne: true },
  })
    .select("_id requestNumber plantName subtypeName notes requestedDate issuedDate")
    .lean();
  const matches = open.filter(
    (row) =>
      requestDateYmd(row) === parsed.sowDate &&
      varietyMatchesRequest(row, parsed.rawVariety, catalog)
  );

  if (!matches.length) {
    const variety = parsed.rawVariety ? ` ${parsed.rawVariety}` : "";
    await replyChat(msg, `❌ No pending excess sowing on ${parsed.sowDate}${variety}`);
    return { handled: true, reason: "cancel_none", sowDate: parsed.sowDate };
  }

  const lines = [`✅ Excess sowing cancelled · ${parsed.sowDate}`];
  let cancelledCount = 0;
  for (const row of matches) {
    const label = [row.plantName, row.subtypeName].filter(Boolean).join(" / ");
    try {
      const cancelled = await callCancelExcess(row._id, user);
      if (!cancelled.ok) {
        lines.push(`❌ ${label}: ${cancelled.message}`);
        continue;
      }
      cancelledCount += 1;
      lines.push(`✅ ${label}${row.requestNumber ? ` · ${row.requestNumber}` : ""}`);
    } catch (err) {
      lines.push(`❌ ${label}: ${err?.message || err}`);
    }
  }
  if (cancelledCount) lines.push("", "This excess sowing is cancelled.");
  console.log(
    `[ExcessSowing] cancel date=${parsed.sowDate} variety=${parsed.rawVariety || "-"} cancelled=${cancelledCount}/${matches.length}`
  );
  await replyChat(msg, lines.join("\n"));
  return { handled: true, reason: "cancelled", sowDate: parsed.sowDate, count: cancelledCount };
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
  const cancelOpts = { quotedBody: msg?.quotedBody || "" };
  const cancelParsed = parseSowingExcessCancel(text, cancelOpts);
  if (cancelParsed) {
    const msgId = messageIdOf(msg);
    if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
    if (msgId) markSeen(msgId);
    return handleExcessCancel(msg, text);
  }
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
