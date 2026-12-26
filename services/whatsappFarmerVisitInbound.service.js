/**
 * WhatsApp inbound: sales employee posts farmer selfie/crop photo + caption
 * ("संतोष कोळी तोरखेडा") in a visit/booking group → save unique farmer visit.
 */
import { getContentType, isLidUser, jidDecode, jidNormalizedUser, normalizeMessageContent } from "baileys";
import User from "../models/user.model.js";
import WhatsAppFarmerVisit from "../models/whatsappFarmerVisit.model.js";
import {
  buildVisitUniqueKey,
  looksLikeFarmerVisitCaption,
  parseFarmerVisitCaptions,
} from "./farmerVisitWhatsappParser.service.js";
import {
  formatTodayFarmerVisitSummary,
  getTodayFarmerVisits,
  todayIstYmd,
} from "./farmerVisitSummary.service.js";
import {
  handleSalesCommitmentInboundMessage,
  looksLikeCommitmentSheet,
} from "./salesCommitmentWhatsapp.service.js";

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 500) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function phone10FromJid(from) {
  const digits = String(from || "").replace(/\D/g, "");
  if (digits.length < 10) return "";
  return digits.slice(-10);
}

/** Group chats put the group id in `msg.from`. The employee is `senderPhone`. */
export function inboundSenderPhone10(msg) {
  const chatJid = String(msg?.chatJid || "").trim();
  const groupPhone = chatJid.endsWith("@g.us") ? phone10FromJid(chatJid) : "";
  const candidates = [msg?.senderPhone, msg?.author];
  for (const value of candidates) {
    const phone = phone10FromJid(value);
    if (phone && phone !== groupPhone) return phone;
  }
  if (!chatJid.endsWith("@g.us")) return phone10FromJid(msg?.from);
  return "";
}

function messageTimestampDate(value) {
  if (value == null || value === "") return new Date();
  const raw = typeof value === "object" && typeof value.toNumber === "function" ? value.toNumber() : Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return new Date();
  return new Date(raw > 1e12 ? raw : raw * 1000);
}

function extractCaption(waMessage) {
  const content = normalizeMessageContent(waMessage?.message);
  const type = content ? getContentType(content) : undefined;
  if (!content || !type) return { caption: "", hasMedia: false, type: "" };
  const node = content[type];
  const caption =
    (typeof node === "string" ? node : "") ||
    node?.text ||
    node?.caption ||
    node?.selectedDisplayText ||
    node?.title ||
    "";
  const hasMedia = /image|video|document|sticker/i.test(String(type || ""));
  return { caption: String(caption || "").trim(), hasMedia, type: String(type || "") };
}

function senderPhone10FromHistoryMessage(waMessage) {
  const key = waMessage?.key || {};
  const candidates = [key.participantAlt, key.participant, key.senderPn, key.remoteJidAlt, key.remoteJid];
  for (const value of candidates) {
    const jid = String(value || "");
    if (!jid || isLidUser(jid) || jid.endsWith("@g.us")) continue;
    const phone = phone10FromJid(jidNormalizedUser(jid) || jid);
    if (phone) return phone;
  }
  const part = String(key.participant || "");
  if (part && !isLidUser(part)) {
    const user = jidDecode(part)?.user || "";
    const phone = phone10FromJid(user);
    if (phone) return phone;
  }
  return "";
}

function visitGroupJids() {
  return String(process.env.WHATSAPP_FARMER_VISIT_GROUP_JIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Farmer visits are ONLY from "Mission 100% Booking For season". */
function isMissionVisitSubject(subject = "") {
  return /mission\s*100\s*%?\s*booking/i.test(String(subject || ""));
}

function isVisitGroup(chatJid, groupSubject = "") {
  const jid = String(chatJid || "").trim();
  if (!jid.endsWith("@g.us")) return false;
  const subject = String(groupSubject || "").trim();
  // Prefer live group subject so other Booking-* groups never count.
  if (subject) return isMissionVisitSubject(subject);
  const allowed = visitGroupJids();
  return allowed.length ? allowed.includes(jid) : false;
}

async function resolveEmployee(phone10) {
  if (!phone10) return null;
  const asNum = Number(phone10);
  const user = await User.findOne({
    $or: [{ phoneNumber: asNum }, { phoneNumber: phone10 }, { phoneNumber: `91${phone10}` }],
    isDisabled: { $ne: true },
  })
    .select("_id name phoneNumber role jobTitle")
    .lean();
  return user;
}

/** A visit saved under the group id has no employee. Put it on the real sender. */
async function reassignVisitEmployee(existing, { phone10, employeeUser, employeeName }) {
  if (!existing?._id || !phone10) return false;
  if (existing.employeeUserId && existing.employeePhone10 && existing.employeePhone10 !== phone10) {
    return false;
  }
  if (existing.employeePhone10 === phone10 && existing.employeeName) return false;
  const name = String(employeeUser?.name || employeeName || existing.employeeName || "").trim();
  const uniqueKey = buildVisitUniqueKey({
    visitDate: existing.visitDate,
    employeePhone10: phone10,
    farmerName: existing.farmerName,
    villageName: existing.villageName,
  });
  if (uniqueKey !== existing.uniqueKey) {
    const clash = await WhatsAppFarmerVisit.findOne({ uniqueKey }).select("_id").lean();
    if (clash && String(clash._id) !== String(existing._id)) return false;
  }
  await WhatsAppFarmerVisit.updateOne(
    { _id: existing._id },
    {
      $set: {
        employeePhone10: phone10,
        employeeUserId: employeeUser?._id || existing.employeeUserId || null,
        employeeName: name,
        uniqueKey,
      },
    }
  );
  return true;
}

export async function recordFarmerVisitFromParsed({
  parsed,
  visitDate = todayIstYmd(),
  employeePhone10,
  employeeUser = null,
  hasPhoto = false,
  whatsappMessageId = "",
  groupJid = "",
  groupSubject = "",
  source = "whatsapp",
  rawMessage = "",
  employeeName = "",
}) {
  const phone10 = String(employeePhone10 || "").replace(/\D/g, "").slice(-10);
  if (!phone10) throw new Error("employee phone required");
  if (!parsed?.farmerName) throw new Error("farmer name required");
  const displayName = String(employeeUser?.name || employeeName || "").trim();

  const uniqueKey = buildVisitUniqueKey({
    visitDate,
    employeePhone10: phone10,
    farmerName: parsed.farmerName,
    villageName: parsed.villageName,
  });

  const existing = await WhatsAppFarmerVisit.findOne({ uniqueKey }).lean();
  if (existing) {
    return { created: false, duplicate: true, visit: existing };
  }

  if (whatsappMessageId) {
    const byMsg = await WhatsAppFarmerVisit.findOne({ whatsappMessageId }).lean();
    if (byMsg) {
      const reassigned = await reassignVisitEmployee(byMsg, {
        phone10,
        employeeUser,
        employeeName: displayName,
      });
      return { created: false, duplicate: !reassigned, reassigned, visit: byMsg };
    }
  }

  const visit = await WhatsAppFarmerVisit.create({
    visitDate,
    farmerName: parsed.farmerName,
    villageName: parsed.villageName || "",
    talukaName: parsed.talukaName || "",
    dealerName: parsed.dealerName || "",
    uniqueKey,
    employeeUserId: employeeUser?._id || null,
    employeeName: displayName,
    employeePhone10: phone10,
    hasPhoto: Boolean(hasPhoto),
    caption: parsed.caption || rawMessage || "",
    rawMessage: rawMessage || parsed.caption || "",
    whatsappMessageId: whatsappMessageId || undefined,
    groupJid: groupJid || "",
    groupSubject: groupSubject || "",
    source,
  });

  return { created: true, duplicate: false, visit: visit.toObject ? visit.toObject() : visit };
}

/**
 * WhatsApp caption edit → refresh the visit row that was saved from that message id.
 * Keeps rawMessage in DB in sync with the latest caption.
 */
export async function handleFarmerVisitMessageEdit({
  messageId,
  chatJid = "",
  newBody = "",
  editedAt = new Date(),
}) {
  const msgId = String(messageId || "").trim();
  const caption = String(newBody || "").trim();
  if (!msgId || !caption) return { handled: false, reason: "empty" };

  const visit = await WhatsAppFarmerVisit.findOne({ whatsappMessageId: msgId });
  if (!visit) return { handled: false, reason: "not_found" };
  if (chatJid && visit.groupJid && visit.groupJid !== chatJid) {
    return { handled: false, reason: "group_mismatch" };
  }

  const previous = String(visit.rawMessage || visit.caption || "").trim();
  if (previous === caption) {
    return { handled: true, reason: "unchanged", visitId: visit._id };
  }

  const parsedList = parseFarmerVisitCaptions(caption).filter((row) => row.ok && row.farmerName);
  const parsed = parsedList[0] || null;

  visit.rawMessage = caption;
  visit.caption = parsed?.caption || caption;
  visit.editedAt = editedAt instanceof Date ? editedAt : new Date(editedAt);

  if (parsed?.farmerName) {
    const nextKey = buildVisitUniqueKey({
      visitDate: visit.visitDate,
      employeePhone10: visit.employeePhone10,
      farmerName: parsed.farmerName,
      villageName: parsed.villageName || "",
    });
    if (nextKey !== visit.uniqueKey) {
      const clash = await WhatsAppFarmerVisit.findOne({ uniqueKey: nextKey }).select("_id").lean();
      if (!clash || String(clash._id) === String(visit._id)) {
        visit.uniqueKey = nextKey;
        visit.farmerName = parsed.farmerName;
        visit.villageName = parsed.villageName || "";
        visit.talukaName = parsed.talukaName || "";
        if (parsed.dealerName) visit.dealerName = parsed.dealerName;
      }
    } else {
      visit.farmerName = parsed.farmerName;
      visit.villageName = parsed.villageName || visit.villageName;
      visit.talukaName = parsed.talukaName || visit.talukaName;
      if (parsed.dealerName) visit.dealerName = parsed.dealerName;
    }
  }

  await visit.save();
  console.log(
    `[FarmerVisitInbound] edit saved visit=${visit._id} farmer=${visit.farmerName} len=${caption.length}`
  );
  return { handled: true, reason: "updated", visitId: visit._id };
}

export async function handleFarmerVisitInboundMessage(msg) {
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (process.env.WHATSAPP_FARMER_VISIT_ENABLED === "false") {
    return { handled: false, reason: "disabled" };
  }

  const chatJid = String(msg.chatJid || msg.from || "").trim();
  if (!chatJid.endsWith("@g.us")) return { handled: false, reason: "not_group" };

  let groupSubject = "";
  try {
    const chat = await msg.getChat?.();
    groupSubject = String(chat?.subject || chat?.name || "").trim();
  } catch {
    /* ignore */
  }

  if (!isVisitGroup(chatJid, groupSubject)) {
    return { handled: false, reason: "source_not_allowed" };
  }

  const caption = String(msg.body || "").trim();
  const hasMedia = Boolean(msg.hasMedia) || String(msg.type || "") === "image";
  const phone10 = inboundSenderPhone10(msg);

  // Morning commitment sheet → its own date-wise collection (never a visit).
  if (looksLikeCommitmentSheet(caption)) {
    const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
    if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
    const commitment = await handleSalesCommitmentInboundMessage(msg, {
      phone10,
      groupSubject,
    });
    if (commitment?.handled && msgId) markSeen(msgId);
    return commitment;
  }

  if (!looksLikeFarmerVisitCaption(caption, { hasMedia })) {
    return { handled: false, reason: "not_farmer_visit" };
  }

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };

  if (!phone10) return { handled: false, reason: "no_sender_phone" };
  const pushName = String(msg._data?.notifyName || msg._data?.pushname || "").trim();

  const parsedList = parseFarmerVisitCaptions(caption).filter((row) => row.ok && row.farmerName);
  if (!parsedList.length) return { handled: false, reason: "parse_failed" };

  const employee = await resolveEmployee(phone10);
  const visitDate = todayIstYmd(msg.timestamp instanceof Date ? msg.timestamp : new Date());

  try {
    let created = 0;
    let duplicates = 0;
    const names = [];
    for (let i = 0; i < parsedList.length; i += 1) {
      const parsed = parsedList[i];
      const result = await recordFarmerVisitFromParsed({
        parsed,
        visitDate,
        employeePhone10: phone10,
        employeeUser: employee,
        employeeName: pushName,
        hasPhoto: hasMedia,
        // Only first farmer keeps the WhatsApp message id (unique sparse index).
        whatsappMessageId: i === 0 ? msgId : "",
        groupJid: chatJid,
        groupSubject,
        source: "whatsapp",
        rawMessage: caption,
      });
      if (result.created) created += 1;
      else duplicates += 1;
      names.push(parsed.farmerName);
    }

    if (msgId) markSeen(msgId);

    // Pull older messages in this group once we have a live cursor message.
    void pullOlderGroupHistory(msg).catch((err) =>
      console.warn("[FarmerVisitInbound] older history:", err?.message || err)
    );

    const today = await getTodayFarmerVisits({ visitDate, employeePhone10: phone10 });
    const summary = formatTodayFarmerVisitSummary(today.visits);

    // Mission 100% Booking: record only — no bot message in the group (unless explicitly enabled).
    if (process.env.WHATSAPP_FARMER_VISIT_GROUP_REPLY === "true") {
      const village = parsedList[0]?.villageName || "";
      const taluka = parsedList[0]?.talukaName || "";
      const reply = [
        created
          ? `✅ Visit saved: ${names.join(" & ")}`
          : `↩️ Already counted: ${names.join(" & ")}`,
        village ? `📍 ${village}${taluka ? `, ( ${taluka})` : ""}` : null,
        `Unique today: *${summary.uniqueFarmers}*`,
        "",
        summary.text,
      ]
        .filter((line) => line != null)
        .join("\n");
      try {
        await msg.reply?.(reply);
      } catch (err) {
        console.warn("[FarmerVisitInbound] reply failed:", err?.message || err);
      }
    }

    console.log(
      `[FarmerVisitInbound] created=${created} dup=${duplicates} phone=${phone10} names=${names.join("|")} uniqueToday=${summary.uniqueFarmers}`
    );

    return {
      handled: true,
      created: created > 0,
      duplicate: created === 0,
      createdCount: created,
      duplicateCount: duplicates,
      uniqueToday: summary.uniqueFarmers,
    };
  } catch (err) {
    if (err?.code === 11000) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_key" };
    }
    throw err;
  }
}

/**
 * Backfill from WhatsApp history-sync / on-demand history batches.
 * Quietly saves visits (no group replies) for every past photo caption that looks like a farmer meet.
 */
async function phoneFromHistoryMessage(waMessage) {
  const direct = senderPhone10FromHistoryMessage(waMessage);
  if (direct) return direct;
  const lid = String(waMessage?.key?.participant || "");
  if (!lid || !isLidUser(lid)) return "";
  try {
    const { getActiveSocket } = await import("./whatsapp/connection.js");
    const pn = await getActiveSocket()?.signalRepository?.lidMapping?.getPNForLID(lid);
    return phone10FromJid(pn);
  } catch {
    return "";
  }
}

export async function processFarmerVisitHistoryMessages(messages = [], { groupSubjects = {} } = {}) {
  const allowed = new Set(visitGroupJids());
  let scanned = 0;
  let matched = 0;
  let created = 0;
  let duplicates = 0;
  let skipped = 0;

  for (const waMessage of messages || []) {
    scanned += 1;
    try {
      if (waMessage?.key?.fromMe) {
        skipped += 1;
        continue;
      }
      const chatJid = String(waMessage?.key?.remoteJid || "").trim();
      if (!chatJid.endsWith("@g.us")) {
        skipped += 1;
        continue;
      }
      const subject = String(groupSubjects[chatJid] || "").trim();
      // Only Mission 100% Booking — never other Booking-* groups.
      const allowedHere = subject
        ? isMissionVisitSubject(subject)
        : allowed.size > 0 && allowed.has(chatJid);
      if (!allowedHere) {
        skipped += 1;
        continue;
      }

      const { caption, hasMedia } = extractCaption(waMessage);
      if (!looksLikeFarmerVisitCaption(caption, { hasMedia: hasMedia || true })) {
        skipped += 1;
        continue;
      }
      const parsedList = parseFarmerVisitCaptions(caption).filter((row) => row.ok && row.farmerName);
      if (!parsedList.length) {
        skipped += 1;
        continue;
      }

      const phone10 = await phoneFromHistoryMessage(waMessage);
      if (!phone10) {
        skipped += 1;
        continue;
      }

      matched += 1;
      const when = messageTimestampDate(waMessage.messageTimestamp);
      const visitDate = todayIstYmd(when);
      const employee = await resolveEmployee(phone10);
      const msgId = String(waMessage?.key?.id || "").trim();
      const pushName = String(waMessage?.pushName || "").trim();

      for (let i = 0; i < parsedList.length; i += 1) {
        const result = await recordFarmerVisitFromParsed({
          parsed: parsedList[i],
          visitDate,
          employeePhone10: phone10,
          employeeUser: employee,
          employeeName: pushName,
          hasPhoto: hasMedia,
          whatsappMessageId: i === 0 ? msgId : "",
          groupJid: chatJid,
          groupSubject: subject,
          source: "whatsapp",
          rawMessage: caption,
        });
        if (result.created) created += 1;
        else duplicates += 1;
      }
    } catch (err) {
      if (err?.code === 11000) {
        duplicates += 1;
        continue;
      }
      console.warn("[FarmerVisitHistory] message failed:", err?.message || err);
      skipped += 1;
    }
  }

  const summary = { scanned, matched, created, duplicates, skipped };
  console.log("[FarmerVisitHistory]", summary);
  return summary;
}

export function listConfiguredFarmerVisitGroupJids() {
  return visitGroupJids();
}

const olderPullDone = new Set();

/** After a live visit message, ask WhatsApp for older messages in the same group (once per group/day). */
async function pullOlderGroupHistory(msg) {
  const chatJid = String(msg.chatJid || "").trim();
  if (!chatJid.endsWith("@g.us")) return;
  const day = todayIstYmd();
  const stamp = `${day}|${chatJid}`;
  if (olderPullDone.has(stamp)) return;
  olderPullDone.add(stamp);

  const { getActiveSocket, isWhatsAppReady } = await import("./whatsapp/connection.js");
  if (!isWhatsAppReady) return;
  const socket = getActiveSocket();
  if (!socket?.fetchMessageHistory) return;

  const rawKey = msg.id?._serialized || msg.id?.id || msg.id;
  // Prefer the real WA key from the adapter path — fall back to id only.
  const key = {
    remoteJid: chatJid,
    id: String(rawKey || "").trim(),
    fromMe: false,
  };
  if (!key.id) return;
  const ts = msg.timestamp instanceof Date ? Math.floor(msg.timestamp.getTime() / 1000) : Math.floor(Date.now() / 1000);
  try {
    await socket.fetchMessageHistory(60, key, ts);
  } catch (err) {
    console.warn("[FarmerVisitInbound] fetchMessageHistory failed:", err?.message || err);
  }
}
