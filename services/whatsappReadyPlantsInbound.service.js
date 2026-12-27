/**
 * WhatsApp pending ready plants, matching Ready plants · pending receive.
 * Sowing group and personal chats:
 *   upcoming W-46 AN 7000 12/12
 *   upcoming W-46 AN 7000 12/1/2027
 * Multiple lines in one message.
 * Cancel: cancel upcoming 12/12
 */

import PlantCms from "../models/plantCms.model.js";
import NurserySite from "../models/nurserySite.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import User from "../models/user.model.js";
import { nurseryToken, submitReadyPlantsSow } from "../controllers/adminDirectSow.controller.js";
import { findSowBatchForRequest } from "../controllers/sowingCompleteHelpers.js";
import { setSowBatchIrrelevant } from "./sowBatchIrrelevant.service.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { getSoftwareTestingGroupJids } from "./whatsapp/connection.js";
import {
  mapPapayaVarietyLabel,
  resolvePlantAndSubtype,
} from "./sowingWhatsappSlipParser.service.js";
import {
  looksLikeReadyPlantsPendingMessage,
  parseReadyPlantsWhatsappMessage,
  readyDateLabels,
} from "./readyPlantsWhatsappParser.service.js";

const seenMessageIds = new Set();

const USAGE_ADD = [
  "upcoming W-46 AN 7000 12/12",
  "upcoming W-46 AN 7000 12/1/2027",
  "upcoming",
  "W-46 AN 7000 12/12",
  "Vikram 77 AN 5000 15/1/2027",
].join("\n");

const USAGE_CANCEL = ["cancel upcoming 12/12", "cancel upcoming 12/1/2027 W-46"].join("\n");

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
  return [
    process.env.WHATSAPP_SOWING_GROUP_JID,
    process.env.WHATSAPP_SOFTWARE_TESTING_GROUP_JID,
    ...getSoftwareTestingGroupJids(),
  ]
    .flatMap((value) => String(value || "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

function chatIds(msg) {
  return [msg?.chatJid, msg?.from].map((value) => String(value || "").trim()).filter(Boolean);
}

function isAllowedSource(msg) {
  const ids = chatIds(msg);
  if (!ids.length) return false;
  const groupId = ids.find((id) => id.endsWith("@g.us"));
  if (groupId) return sowingGroupJids().includes(groupId);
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
      { role: { $in: ["SUPER_ADMIN", "OFFICE_ADMIN", "ADMIN"] } },
      { jobTitle: { $in: ["SUPER_ADMIN", "OFFICE_ADMIN"] } },
    ],
  }).select("_id");
}

async function callSow(body, user) {
  let statusCode = 200;
  let payload = null;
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
  await submitReadyPlantsSow({ body, user }, res);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    message: payload?.message || `Save failed (${statusCode})`,
    data: payload?.data || {},
  };
}

function compact(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "");
}

async function loadNurseries() {
  const sites = await NurserySite.find({ isActive: { $ne: false } }).select("code name").lean();
  return sites.map((site) => ({
    site,
    token: nurseryToken(site),
    keys: [site.code, site.name, nurseryToken(site)].map((value) => compact(value)).filter(Boolean),
  }));
}

function matchNursery(code, nurseries) {
  const key = compact(code);
  if (!key) return null;
  return nurseries.find((row) => row.keys.includes(key)) || null;
}

function istTodayYmd() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
  const [day, month, year] = parts.split("/");
  return `${year}-${month}-${day}`;
}

function pendingQuery(readyDate, nurseryCode, subtypeId) {
  const labels = readyDateLabels(readyDate);
  return {
    readyPlants: true,
    readyPlantsReceived: false,
    isIrrelevant: { $ne: true },
    plantReadyDate: { $in: [labels.dmy, labels.ymd] },
    ...(nurseryCode ? { nurseryCode } : {}),
    ...(subtypeId ? { subtypeId } : {}),
  };
}

async function addLine(line, catalog, nurseries, user, today) {
  if (line.error) return `❌ ${line.raw}: ${line.error}`;
  const nursery = matchNursery(line.nurseryCode, nurseries);
  if (!nursery) return `❌ ${line.rawVariety}: nursery ${line.nurseryCode} not found`;
  const mapped = mapPapayaVarietyLabel(line.rawVariety);
  const resolved = resolvePlantAndSubtype(mapped.rawCrop || line.rawCrop, mapped.rawVariety || line.rawVariety, catalog);
  if (!resolved.plant?._id || !resolved.subtype?._id) {
    return `❌ ${line.rawVariety}: variety not found`;
  }
  const existing = await SowingEntry.findOne(
    pendingQuery(line.readyDate, nursery.token, resolved.subtype._id)
  )
    .select("requestNumber plantsSowed")
    .lean();
  if (existing) {
    return `⏳ ${resolved.plant.name} / ${resolved.subtype.name} · ${nursery.token}: already pending ${existing.requestNumber || ""}`.trim();
  }
  const saved = await callSow(
    {
      plantId: String(resolved.plant._id),
      subtypeId: String(resolved.subtype._id),
      nurseryCode: nursery.token,
      plantsSowed: line.plants,
      readyDate: line.readyDate,
      sowDate: today,
      pendingReceive: true,
      notes: `WhatsApp upcoming · ${nursery.token} · ${line.plants} plants · ready ${line.readyDate}`,
    },
    user
  );
  if (!saved.ok) return `❌ ${resolved.subtype.name}: ${saved.message}`;
  const requestNumber = saved.data.requestNumber || "";
  return `✅ ${resolved.plant.name} / ${resolved.subtype.name} · ${nursery.token} · ${fmt(line.plants)} · ready ${readyDateLabels(line.readyDate).dmy}${
    requestNumber ? ` · ${requestNumber}` : ""
  }`;
}

function classifyCancel(leftover, nurseries) {
  const nursery = leftover.map((part) => matchNursery(part, nurseries)).find(Boolean) || null;
  const varietyParts = leftover.filter((part) => !matchNursery(part, nurseries));
  const mapped = varietyParts.length ? mapPapayaVarietyLabel(varietyParts.join(" ")) : { rawVariety: "" };
  return { nursery, rawVariety: mapped.rawVariety || "" };
}

async function cancelPending(entry, user) {
  if (Number(entry.plantsReceived) > 0) {
    throw new Error("plants already received");
  }
  if (entry.sowingRequestId) {
    const rows = await findSowBatchForRequest(entry.sowingRequestId);
    const hit = rows[0];
    if (hit?.slotId && hit?.batch?._id && !hit.batch.isIrrelevant) {
      await setSowBatchIrrelevant({
        slotId: hit.slotId,
        batchId: hit.batch._id,
        isIrrelevant: true,
        performedBy: user._id,
      });
    }
    await SowingRequest.updateOne(
      { _id: entry.sowingRequestId },
      {
        $set: {
          status: "cancelled",
          cancelledDate: new Date(),
          cancelledBy: user._id,
        },
      }
    );
  }
  await SowingEntry.updateOne(
    { _id: entry._id },
    { $set: { isIrrelevant: true, excessPlants: 0 } }
  );
}

async function handleCancel(msg, parsed) {
  if (!parsed.readyDate) {
    await replyChat(msg, `❌ Cancel format:\n${USAGE_CANCEL}`);
    return { handled: true, reason: "cancel_usage" };
  }
  const user = await officeUser();
  if (!user?._id) {
    await replyChat(msg, "❌ Office user not found");
    return { handled: true, reason: "no_user" };
  }
  const [nurseries, catalog] = await Promise.all([
    loadNurseries(),
    PlantCms.find({ sowingAllowed: true }).select("_id name subtypes._id subtypes.name").lean(),
  ]);
  const classified = classifyCancel(parsed.leftover || [], nurseries);
  let subtypeId = null;
  if (classified.rawVariety) {
    const mapped = mapPapayaVarietyLabel(classified.rawVariety);
    const resolved = resolvePlantAndSubtype(mapped.rawCrop, mapped.rawVariety, catalog);
    if (!resolved.subtype?._id) {
      await replyChat(msg, `❌ ${classified.rawVariety}: variety not found`);
      return { handled: true, reason: "cancel_variety" };
    }
    subtypeId = resolved.subtype._id;
  }
  const rows = await SowingEntry.find(
    pendingQuery(parsed.readyDate, classified.nursery?.token || "", subtypeId)
  )
    .select("_id requestNumber plantName subtypeName nurseryCode plantsSowed plantsReceived sowingRequestId")
    .lean();
  const labelDate = readyDateLabels(parsed.readyDate).dmy;
  if (!rows.length) {
    const extra = [classified.rawVariety, classified.nursery?.token].filter(Boolean).join(" ");
    await replyChat(msg, `❌ No upcoming plants on ${labelDate}${extra ? ` ${extra}` : ""}`);
    return { handled: true, reason: "cancel_none" };
  }
  const lines = [`✅ Upcoming plants cancelled · ${labelDate}`];
  let count = 0;
  for (const row of rows) {
    const label = [row.plantName, row.subtypeName, row.nurseryCode].filter(Boolean).join(" / ");
    try {
      await cancelPending(row, user);
      count += 1;
      lines.push(`✅ ${label} · ${fmt(row.plantsSowed)}${row.requestNumber ? ` · ${row.requestNumber}` : ""}`);
    } catch (err) {
      lines.push(`❌ ${label}: ${err?.message || err}`);
    }
  }
  if (count) lines.push("", "This upcoming entry is cancelled.");
  await replyChat(msg, lines.join("\n"));
  return { handled: true, reason: "cancelled", count };
}

export async function handleReadyPlantsWhatsappInboundMessage(msg) {
  const skip = (reason) => ({ handled: false, reason });
  if (!isEnabled()) return skip("disabled");
  if (!msg || msg.fromMe || msg.isStatus) return skip("ignored");
  const text = String(msg?.body || "").trim();
  if (!looksLikeReadyPlantsPendingMessage(text)) return skip("not_ready_plants");
  if (!isAllowedSource(msg)) return skip("source_not_allowed");

  const msgId = messageIdOf(msg);
  if (markSeen(msgId)) return { handled: true, reason: "duplicate" };

  const parsed = parseReadyPlantsWhatsappMessage(text);
  if (!parsed) return skip("not_ready_plants");
  if (parsed.kind === "usage") {
    await replyChat(msg, parsed.action === "cancel" ? USAGE_CANCEL : USAGE_ADD);
    return { handled: true, reason: "usage" };
  }
  if (parsed.kind === "cancel") return handleCancel(msg, parsed);

  const user = await officeUser();
  if (!user?._id) {
    await replyChat(msg, "❌ Office user not found");
    return { handled: true, reason: "no_user" };
  }
  const [catalog, nurseries] = await Promise.all([
    PlantCms.find({ sowingAllowed: true }).select("_id name subtypes._id subtypes.name subtypes.plantReadyDays").lean(),
    loadNurseries(),
  ]);
  const today = istTodayYmd();
  const lines = [];
  for (const line of parsed.lines) {
    try {
      lines.push(await addLine(line, catalog, nurseries, user, today));
    } catch (err) {
      lines.push(`❌ ${line.raw || line.rawVariety || "line"}: ${err?.message || err}`);
    }
  }
  const added = lines.some((line) => String(line).startsWith("✅"));
  const reply = [
    "🌱 Upcoming plants · pending receive",
    ...lines,
    "",
    added ? "This upcoming entry is added." : "Upcoming entry was not added.",
  ].join("\n");
  console.log(`[ReadyPlants] upcoming added=${added} lines=${lines.length}`);
  await replyChat(msg, reply);
  return { handled: true, reason: "created" };
}
