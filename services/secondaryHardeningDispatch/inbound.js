/**
 * WhatsApp inbound for hardening campus LOAD (DM) + RETURN (रोपे रिटर्न group or DM test).
 */
import {
  looksLikeHardeningLoadMessage,
  parseCancelDispatchCommand,
  parseCrateFollowMessage,
  parseDirectDispatchLoad,
  parseDispatchCratesQuery,
  parseRemainingDispatchQuery,
  parseLoadedMenuChoice,
  parseHardeningWhatsappMessage,
  parseLoadEditReply,
  parseDriverReturnLine,
  parseShortReturnCommand,
  parseSpokenReturnMessage,
  parseStockListQuery,
  parseSowingPickReply,
  isBareBatchPrefix,
  isSowingListPickReply,
  splitSowingMenuReply,
  stripUnlinkedEntryPrefix,
  transportIdFromCrateSlip,
  wantsVehicleEmpty,
  withPhotoSaved,
} from "./parser.js";
import { looksLikePrimarySlip } from "../primaryWhatsappSlipParser.service.js";
import {
  looksLikeSowingMoveCommand,
  looksLikeSowingRemainingUpdate,
  looksLikeSowingStockLead,
  parseSowingCountReply,
  parseSowingMoveCommand,
  parseSowingRemainingPick,
  parseSowingRemainingUpdate,
  parseSowingStockCommand,
  prepareSowingStockCommand,
  runSowingMoveCommand,
  runSowingStockCommand,
  setSowingRemainingByEntryId,
  setSowingRemainingFromWhatsapp,
} from "./sowingStock.js";
import { latestPlantGapAlert, parsePlantGapNotice } from "./plantGap.js";
import { ensureHotPathIndexes } from "../ensureHotPathIndexes.service.js";
import {
  applyCrateFollowLoad,
  applyLoadLinePicks,
  applyNumberedSowingPicks,
  coverChoiceHasCounts,
  refreshCoverSowingChoice,
  closeSowingFromWhatsapp,
  beginNegativeGapUnload,
  beginPositiveGapLoad,
  emptyLoadedVehicle,
  findDispatchByDriverNameHint,
  findSoleNegativeGap,
  findSolePositiveGap,
  loadGapBatchChoice,
  unloadGapBatchChoice,
  findDispatchByReturnCropQty,
  findDispatchesMatchingBatchQtyExact,
  findDispatchesMatchingVarietyQtyExact,
  findDispatchesMatchingPendingGap,
  listRemainingDispatchesForDay,
  formatRemainingDispatchesReply,
  findSowingsNeedingClose,
  formatActiveSowingsStockReply,
  formatAvailableBatchPickReply,
  formatBatchPrefixPickReply,
  formatDispatchQtyPickList,
  listActiveSowingsStock,
  listBatchesMatchingPrefix,
  listStockedBatchesAtShed,
  listDispatchActiveSowings,
  resolveBatchPrefixPick,
  resolveDispatchQtyPick,
  listLoadedForTransport,
  reduceLoadedPlants,
  processHardeningParsed,
  replyDispatchVarietyCrates,
  buildFilledLoadSlipMessage,
  saveDispatchLoadPhoto,
  unloadForEdit,
  fmt,
  namesLooseMatch,
  varietyLooseMatch,
} from "./logic.js";
import { formatSlipFillPaste, formatVarietyChangeAsk, SLIP_SOWING_CHOICE_FOOTER } from "./slipText.js";
import { recordAppliedReturnNotices } from "./returnNotice.js";
import { findDispatchActiveByIdOrTransport } from "../secondaryVehicleLoad.service.js";
import { collectLoadedOutwardLinesForDispatch } from "../secondaryVehicleUnload.service.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { cancelDispatchAndRegenDc } from "../cancelDispatch.service.js";
import { returnPlantsFromVehicle } from "../secondaryVehicleReturn.service.js";
import { getAdminNumbersFromEnv } from "../whatsappAlertService.js";
import { getAllowedGroupJids } from "../whatsapp/connection.js";
import { sendWhatsAppText } from "../whatsapp/transport.js";
import { isHardeningGroupSubject } from "../hardeningDailyStatsParser.service.js";
import { normalizePhoneForWhitelist } from "../../utils/agriLoadLinkSigner.js";
import {
  createUnlinkedShedLoadFromWhatsapp,
  formatUnlinkedShedLoadSaveReply,
  validateBatchAndShedStock,
  validateBatchLinesStock,
} from "./unlinkedLoad.js";

/** sessionKey → session object. DM: chat JID. Group: group JID + sender. */
const sessions = new Map();
/** ack message id → { transportId, kind, chatKey, appliedLines } */
const ackByMessageId = new Map();
/** Bot message id → the dispatch that message was about. A quoted reply stays on that vehicle. */
const dispatchByMessageId = new Map();

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

function isEnabled() {
  if (process.env.WHATSAPP_HARDENING_LOAD_ENABLED === "false") return false;
  return process.env.WHATSAPP_ALERTS_ENABLED === "true" || process.env.WHATSAPP_HARDENING_LOAD_ENABLED === "true";
}

function ropeReturnGroupJids() {
  return String(process.env.WHATSAPP_ROPE_RETURN_GROUP_JID || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function hardeningWhitelist() {
  const set = new Set();
  for (const raw of [
    ...String(process.env.WHATSAPP_HARDENING_LOAD_NUMBERS || "").split(","),
    "9595996452",
    "9637672556",
    "8668776894",
  ]) {
    const d = normalizePhoneForWhitelist(raw);
    if (d) set.add(d);
  }
  for (const admin of getAdminNumbersFromEnv()) {
    const d = normalizePhoneForWhitelist(String(admin).split("@")[0]);
    if (d) set.add(d);
  }
  return set;
}

function chatKeyOf(msg) {
  return String(msg.chatJid || msg.from || "").trim();
}

/** Text or image/video caption — group load photos almost always use caption, not body. */
function inboundMessageText(msg) {
  return String(msg?.body || msg?.caption || "").trim();
}

/** Reply “डिस्पॅच सापडला नाही” only for real shed/batch/sowing load lines — not stray parses. */
export function shouldWarnNoDispatchMatch(parsed) {
  if (parsed?.kind !== "load" || !parsed.lines?.length) return false;
  return parsed.lines.some((line) => {
    if (line?.shed || line?.batchNumber) return true;
    const pickQty = (line?.picks || []).reduce((sum, pick) => sum + (Number(pick?.qty) || 0), 0);
    const qty = Math.max(Number(line?.qty) || 0, pickQty);
    if (qty < 1) return false;
    const label = `${line?.variety || ""} ${line?.plant || ""}`;
    if (/लेड[ीि]|ladies|हजेरी|प्रायमरी|primary|मुले|gents/i.test(label)) return false;
    return Boolean(line?.variety || line?.plant || pickQty > 0);
  });
}

/** Last-10 phone, else the participant JID. Group `from` is the group, so do not use it. */
function sessionSenderOf(msg) {
  const phone = String(msg?.senderPhone || "").replace(/\D/g, "");
  if (phone.length >= 10) return phone.slice(-10);
  const author = String(msg?.author || "").trim();
  if (!author || author.endsWith("@g.us")) return "";
  if (!author.includes("@lid")) {
    const authorPhone = author.replace(/\D/g, "");
    if (authorPhone.length >= 10) return authorPhone.slice(-10);
  }
  return author;
}

/**
 * DM keeps one session per chat. A group keeps one session per sender,
 * so two people can fill two vehicles in रोपे रिटर्न at the same time.
 */
export function sessionKeyOf(msg) {
  const chat = chatKeyOf(msg);
  if (!chat.endsWith("@g.us")) return chat;
  const who = sessionSenderOf(msg);
  return who ? `${chat}#${who}` : chat;
}

function pruneSessions() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (now - (s.at || 0) > SESSION_TTL_MS) sessions.delete(k);
  }
}

function setSession(chatKey, data) {
  pruneSessions();
  sessions.set(chatKey, { ...data, at: Date.now() });
}

function getSession(chatKey) {
  pruneSessions();
  return sessions.get(chatKey) || null;
}

/** Keep the whole open choice, including the sowing counts a later "1" needs. */
export function snapshotDispatchSession(session) {
  if (!session?.transportId) return null;
  const { at, ...rest } = session;
  return { ...rest, dispatchId: rest.dispatchId || "", at: Date.now() };
}

function rememberDispatchMessage(messageId, session) {
  const id = String(messageId || "").trim();
  const snap = snapshotDispatchSession(session);
  if (!id || !snap) return;
  dispatchByMessageId.set(id, snap);
  if (dispatchByMessageId.size > 400) {
    const oldest = dispatchByMessageId.keys().next().value;
    dispatchByMessageId.delete(oldest);
  }
}

/** Quote / tag of a dispatch message selects that vehicle only. */
function pinQuotedDispatch(msg) {
  const quoted = String(msg?.quotedId || "").trim();
  if (!quoted) return null;
  const pinned = dispatchByMessageId.get(quoted);
  if (!pinned?.transportId) return null;
  if (Date.now() - (pinned.at || 0) > SESSION_TTL_MS) {
    dispatchByMessageId.delete(quoted);
    return null;
  }
  const sessionKey = sessionKeyOf(msg);
  const live = getSession(sessionKey);
  // An older quote snapshot must not wipe the sowing counts already on this chat.
  if (
    live?.coverChoice &&
    !pinned.coverChoice &&
    String(live.transportId || "") === String(pinned.transportId || "") &&
    live.type === pinned.type
  ) {
    return live;
  }
  setSession(sessionKey, pinned);
  return getSession(sessionKey);
}

/** A reply to the crate slip keeps that vehicle, even if the process restarted. */
function pinQuotedSlip(msg) {
  if (pinQuotedDispatch(msg)) return;
  const quoted = String(msg?.quotedBody || "");
  const transportId = transportIdFromCrateSlip(quoted);
  if (!transportId) return;
  const sowingList = /सोइंग (?:बदला|निवडा)/.test(quoted);
  setSession(sessionKeyOf(msg), {
    type: sowingList
      ? "hardening_sowing_menu"
      : /गाडी लोड झाली आहे/.test(quoted) && !/अजून भरायचे बाकी|या गाडीत भरायचे बाकी/.test(quoted)
        ? "hardening_loaded_menu"
        : "hardening_crate_follow",
    transportId,
    dispatchId: "",
    candidates: [],
  });
}

function clearSession(chatKey) {
  sessions.delete(chatKey);
}

function batchLinesMessage(lines) {
  return (lines || [])
    .map((row) => [row.shed, row.batchNumber, row.stockLabel, row.qty].filter(Boolean).join(" "))
    .join("\n");
}

/** Bare SB/RB on any line of the message, including a later shed line. */
async function resolveBarePrefixLines(msg, batchLines) {
  const chatJid = sessionKeyOf(msg);
  for (let index = 0; index < batchLines.length; index++) {
    const row = batchLines[index];
    if (!isBareBatchPrefix(row.batchNumber)) continue;
    const listed = await listBatchesMatchingPrefix({
      prefix: row.batchNumber,
      shed: row.shed || "",
      stockLabel: row.stockLabel || "",
      qty: row.qty || 0,
    });
    const choices = (listed || []).filter((choice) => (Number(choice.plants) || 0) > 0);
    if (!choices.length) {
      const available = await listStockedBatchesAtShed(row.shed || "");
      await replyChat(
        msg,
        available.length
          ? formatAvailableBatchPickReply({
              shed: row.shed || "",
              batchNumber: row.batchNumber,
              choices: available,
            })
          : `❌ ${row.shed || ""} ${row.batchNumber} बॅच सापडले नाहीत`.trim()
      );
      return { handled: true, reason: "batch_prefix_none" };
    }
    if (choices.length > 1) {
      setSession(chatJid, {
        type: "hardening_batch_prefix_pick",
        transportId: "",
        dispatchId: "",
        pendingLine: { ...row },
        pendingLines: batchLines.map((line) => ({ ...line })),
        pickIndex: index,
        choices,
        autoMatch: true,
      });
      await replyChat(
        msg,
        formatBatchPrefixPickReply({
          shed: row.shed || "",
          prefix: row.batchNumber,
          qty: row.qty,
          choices,
        })
      );
      return { handled: true, reason: "batch_prefix_pick" };
    }
    batchLines[index] = { ...row, batchNumber: choices[0].batchNumber };
  }
  return null;
}

async function offerShedBatchChoices(msg, row, batchLines, pickIndex) {
  const choices = await listStockedBatchesAtShed(row?.shed || "");
  if (!choices.length) return null;
  const sessionKey = sessionKeyOf(msg);
  setSession(sessionKey, {
    type: "hardening_batch_prefix_pick",
    transportId: "",
    dispatchId: "",
    pendingLine: { ...row },
    pendingLines: (batchLines || []).map((line) => ({ ...line })),
    pickIndex,
    choices,
    autoMatch: true,
    stockMiss: true,
  });
  await replyChat(
    msg,
    formatAvailableBatchPickReply({
      shed: row?.shed || "",
      batchNumber: row?.batchNumber || "",
      choices,
    })
  );
  return { handled: true, reason: "shed_batch_choices" };
}

function batchPrefixOf(batchNumber) {
  const match = String(batchNumber || "")
    .trim()
    .toUpperCase()
    .match(/^(RB|CB|SB|MB|VS)/);
  return match ? match[1] : "";
}

/** SB Mix missing at this shed → numbered available batches, no quantity. */
async function offerAvailableBatchPick(msg, line) {
  const prefix = batchPrefixOf(line?.batchNumber);
  if (!prefix) return null;
  const listed = await listBatchesMatchingPrefix({
    prefix,
    shed: line?.shed || "",
    stockLabel: line?.stockLabel || "",
    qty: line?.qty || 0,
  });
  const choices = (listed || []).filter((row) => (Number(row.plants) || 0) > 0);
  if (!choices.length) return null;
  const sessionKey = sessionKeyOf(msg);
  setSession(sessionKey, {
    type: "hardening_batch_prefix_pick",
    transportId: "",
    dispatchId: "",
    pendingLine: { ...line },
    choices,
    autoMatch: true,
    stockMiss: true,
  });
  await replyChat(
    msg,
    formatAvailableBatchPickReply({
      shed: line?.shed || "",
      batchNumber: line?.batchNumber || "",
      choices,
    })
  );
  return { handled: true, reason: "batch_stock_pick" };
}

async function replyGapReduce(msg, result) {
  const chatJid = sessionKeyOf(msg);
  if (result?.pick) {
    setSession(chatJid, {
      type: "hardening_gap_batch_pick",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
      qty: result.qty,
      choices: result.choices || [],
    });
  } else if (result?.transportId) {
    setSession(chatJid, {
      type: "hardening_loaded_menu",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
    });
  }
  await replyChat(msg, result.reply);
  return { handled: true, reason: result?.pick ? "gap_batch_pick" : "gap_reduce" };
}

/** Loaded menu 1/2 without an office qty change — do not free-form unload/add. */
function officeOrderEditRequiredReply(transportId) {
  const tid = String(transportId || "").trim();
  return [
    tid ? `TID ${tid}` : "",
    "❌ ऑफिस मधून order edit करा",
    "त्यानंतर 1 किंवा 2 वापरा",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Reply 1 on कमी करा: unload that qty back onto the batch. */
async function handleNegativeGapOne(msg, transportId, qty = 0) {
  const result = await beginNegativeGapUnload({ transportId, qty });
  if (!result || result.skip) return null;
  return replyGapReduce(msg, result);
}

async function replyGapAdd(msg, result) {
  const chatJid = sessionKeyOf(msg);
  if (result?.sowingMenu) {
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
      candidates: result.sowingMenu.candidates || [],
      expectedQty: Math.max(0, Math.floor(Number(result.sowingMenu.expectedQty) || 0)),
    });
    await replyChat(msg, result.reply);
    return { handled: true, reason: "gap_add_sowing_menu" };
  }
  if (result?.plantRowPick) {
    setSession(chatJid, {
      type: "hardening_plant_row_pick",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
      pendingLine: result.plantRowPick.pendingLine,
      candidates: result.plantRowPick.candidates || [],
    });
  } else if (result?.pick) {
    setSession(chatJid, {
      type: "hardening_gap_add_pick",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
      qty: result.qty,
      choices: result.choices || [],
      row: result.row || {},
    });
  } else if (result?.transportId) {
    setSession(chatJid, {
      type: "hardening_loaded_menu",
      transportId: result.transportId,
      dispatchId: result.dispatchId || "",
    });
  }
  await replyChat(msg, result.reply);
  return { handled: true, reason: result?.pick ? "gap_add_pick" : "gap_add" };
}

/** Reply 2 on वाढवा: add that difference from the right batch. */
async function handlePositiveGapTwo(msg, transportId, qty = 0) {
  const result = await beginPositiveGapLoad({ transportId, qty });
  if (!result || result.skip) return null;
  return replyGapAdd(msg, result);
}

/** Remember the गाडी भरा slip so a later "1" or "2" from that phone fills or changes sowing. */
export function rememberSlipChoice(phones, data) {
  for (const raw of phones || []) {
    const digits = String(raw || "").replace(/\D/g, "");
    const last10 = digits.slice(-10);
    if (!last10) continue;
    const jids = new Set([
      `${digits}@s.whatsapp.net`,
      `${digits}@c.us`,
      `${last10}@s.whatsapp.net`,
      `91${last10}@s.whatsapp.net`,
      `91${last10}@c.us`,
    ]);
    for (const jid of jids) setSession(jid, data);
  }
}

/** After a load: keep following a partial vehicle; drop the session once the vehicle is full. */
function setSessionAfterVehicleLoad(chatJid, applied, fallbackTransportId = "") {
  if (applied?.sowingMenu) {
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: applied.transportId || fallbackTransportId,
      dispatchId: applied.dispatchId || "",
      candidates: applied.sowingMenu.candidates || [],
      expectedQty: Math.max(0, Math.floor(Number(applied.sowingMenu.expectedQty) || 0)),
    });
    return "sowing_menu";
  }
  if (applied?.batchPrefixPick) {
    setSession(chatJid, {
      type: "hardening_batch_prefix_pick",
      transportId: applied.transportId || fallbackTransportId,
      dispatchId: applied.dispatchId || "",
      pendingLine: applied.batchPrefixPick.pendingLine,
      choices: applied.batchPrefixPick.choices || [],
    });
    return "batch_prefix_pick";
  }
  if (applied?.coverChoice) {
    setSession(chatJid, {
      type: "hardening_cover_sowing_choice",
      transportId: applied.transportId || fallbackTransportId,
      dispatchId: applied.dispatchId || "",
      pendingLine: applied.coverChoice.pendingLine,
      coverChoice: applied.coverChoice,
    });
    return "cover_sowing_choice";
  }
  if (applied?.plantRowPick) {
    setSession(chatJid, {
      type: "hardening_plant_row_pick",
      transportId: applied.plantRowPick.transportId || fallbackTransportId,
      dispatchId: applied.plantRowPick.dispatchId || applied.dispatchId || "",
      pendingLine: applied.plantRowPick.pendingLine,
      candidates: applied.plantRowPick.candidates || [],
    });
    return "plant_row_pick";
  }
  if (applied?.fullyLoaded) {
    const tid = applied?.transportId || fallbackTransportId;
    if (tid) {
      setSession(chatJid, {
        type: "hardening_photo_only",
        transportId: tid,
        dispatchId: applied?.dispatchId || "",
      });
      return "photo_only";
    }
    clearSession(chatJid);
    return "cleared_full";
  }
  const transportId = applied?.transportId || fallbackTransportId;
  if (!transportId) {
    clearSession(chatJid);
    return "cleared";
  }
  setSession(chatJid, {
    type: "hardening_crate_follow",
    transportId,
    dispatchId: applied?.dispatchId || "",
  });
  return "crate_follow";
}

async function resolveSenderMobile(msg) {
  const from = msg?.from || "";
  const direct = normalizePhoneForWhitelist(from.split("@")[0]);
  if (direct) return direct;
  try {
    const contact = await msg.getContact();
    return (
      normalizePhoneForWhitelist(contact?.number) ||
      normalizePhoneForWhitelist(contact?.id?.user) ||
      null
    );
  } catch {
    return null;
  }
}

async function replyChat(msg, text) {
  const jid = msg.chatJid || msg.from;
  const body = String(text || "").trim();
  if (!body || !jid) return null;
  let sentId = null;
  try {
    if (typeof msg.reply === "function") {
      const r = await msg.reply(body);
      // A delivered reply must not be sent again as a plain message.
      if (r?.ok === false) sentId = null;
      else sentId = r?.messageId || r?.key?.id || "sent";
    }
  } catch {
    sentId = null;
  }
  if (!sentId) {
    const r = await sendWhatsAppText(jid, body);
    sentId = r?.messageId || null;
  }
  rememberDispatchMessage(sentId, getSession(sessionKeyOf(msg)));
  return sentId;
}

/** Partial vehicle: quote the load message and list only what is still left to fill. */
async function replyRemainingFillSlip(msg, applied) {
  if (!applied || applied.fullyLoaded || applied.plantRowPick || applied.batchPrefixPick) return;
  if (!/(?:^|\n)✅/.test(String(applied.reply || ""))) return;
  const transportId = String(applied.transportId || "").trim();
  if (!transportId) return;
  try {
    const dispatch = await findDispatchActiveByIdOrTransport(applied.dispatchId || transportId);
    if (!dispatch) return;
    const { remainingVarietyCrates, buildLoadSlipMessage } = await import("../../utility/adminLoadWhatsApp.js");
    const left = await remainingVarietyCrates(dispatch);
    if (!String(left?.text || "").trim()) return;
    const body = buildLoadSlipMessage(dispatch, { remaining: left.text });
    setSession(sessionKeyOf(msg), {
      type: "hardening_slip_choice",
      transportId: String(dispatch.transportId || transportId),
      dispatchId: String(dispatch._id || applied.dispatchId || ""),
      varieties: left.varieties || [],
    });
    await replyChat(msg, body);
  } catch (err) {
    console.error("[WhatsApp] remaining fill slip", err?.message || err);
  }
}

/** गाडी भरली in the same chat (group per-sender session or DM) when the vehicle is full. */
async function replyFilledVehicleSlip(msg, applied) {
  if (!applied?.fullyLoaded) return;
  const transportId = String(applied.transportId || "").trim();
  if (!transportId) return;
  try {
    const body = await buildFilledLoadSlipMessage(transportId);
    if (!String(body || "").trim()) return;
    const sentId = await replyChat(msg, body);
    rememberDispatchMessage(sentId, {
      type: "hardening_last_ack",
      transportId,
      dispatchId: applied.dispatchId || "",
    });
  } catch (err) {
    console.error("[WhatsApp] filled load slip", err?.message || err);
  }
}

async function afterLoadChatReplies(msg, applied) {
  await replyRemainingFillSlip(msg, applied);
  await replyFilledVehicleSlip(msg, applied);
}

/** Wrong/missing sowing date — numbered सोइंग बदला list + session. */
async function openSowingPickMenu(msg, { transportId, plant, variety, needLine, expectedQty = 0 }) {
  const tid = String(transportId || "").trim();
  if (!tid) {
    await replyChat(msg, "D पाठवा, मग योग्य sowing निवडा.\nउदा. D 1650");
    return { handled: true, reason: "sowing_menu_needs_tid" };
  }
  const listed = await listDispatchActiveSowings({ transportId: tid, plant, variety, needLine });
  setSession(sessionKeyOf(msg), {
    type: "hardening_sowing_menu",
    transportId: listed.transportId || tid,
    dispatchId: listed.dispatchId || "",
    candidates: listed.candidates || [],
    expectedQty: Math.max(0, Math.floor(Number(expectedQty) || 0)),
  });
  await replyChat(msg, listed.reply || `TID ${tid}\nNo remaining sowing to load on this vehicle.`);
  return { handled: true, reason: "sowing_pick_menu", transportId: listed.transportId || tid };
}

function isRopeReturnGroup(chatJid) {
  const jid = String(chatJid || "");
  if (!jid.endsWith("@g.us")) return false;
  const allowed = ropeReturnGroupJids();
  if (!allowed.length) return false;
  return allowed.includes(jid);
}

async function isRopeReturnGroupMsg(msg) {
  const chatJid = chatKeyOf(msg);
  if (isRopeReturnGroup(chatJid)) return true;
  if (!String(chatJid || "").endsWith("@g.us")) return false;
  // Fallback: match group subject when env JID not set / stale
  try {
    const chat = await msg.getChat?.();
    const name = String(chat?.name || chat?.subject || "").trim();
    if (/रोपे\s*रिटर्न|rope\s*return|sapling\s*return/i.test(name)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

function hardeningGroupJidsFromEnv() {
  return [
    ...String(process.env.WHATSAPP_HARDENING_GROUP_JIDS || "").split(","),
    ...String(process.env.WHATSAPP_LOAD_GROUP_JIDS || "").split(","),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Hardening campus + रोपे रिटर्न groups — decrypt allowlist + name match. One session per sender in group. */
async function isHardeningGroupChat(msg) {
  if (process.env.WHATSAPP_HARDENING_GROUP_READ === "false") return false;
  const chatJid = chatKeyOf(msg);
  if (!chatJid.endsWith("@g.us")) return false;
  if (await isRopeReturnGroupMsg(msg)) return true;
  if (hardeningGroupJidsFromEnv().includes(chatJid)) return true;
  if (getAllowedGroupJids().includes(chatJid)) {
    try {
      const chat = await msg.getChat?.();
      const name = String(chat?.name || chat?.subject || "").trim();
      if (isHardeningGroupSubject(name) || /रोपे\s*रिटर्न|rope\s*return/i.test(name)) return true;
    } catch {
      /* metadata optional */
    }
  }
  try {
    const chat = await msg.getChat?.();
    const name = String(chat?.name || chat?.subject || "").trim();
    return isHardeningGroupSubject(name) || /रोपे\s*रिटर्न|rope\s*return/i.test(name);
  } catch {
    return false;
  }
}

/** AI trial reads only hardening groups and DMs from the hardening numbers. Unknown senders are left out. */
export async function isHardeningAiTrialSource(msg) {
  if (!isEnabled()) return false;
  if (chatKeyOf(msg).endsWith("@g.us")) return isHardeningGroupChat(msg);
  const phone = normalizePhoneForWhitelist(msg?.senderPhone);
  return Boolean(phone) && hardeningWhitelist().has(phone);
}

/**
 * Main inbound entry — call from group + DM routers.
 */
export async function handleHardeningLoadInboundMessage(msg) {
  if (!isEnabled()) return { handled: false, reason: "disabled" };
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };

  const text = inboundMessageText(msg);
  // Primary lagwad/receive/dispatch slips are not vehicle loads. "Primary 9" / "Ladies 21" look like crate lines.
  if (looksLikePrimarySlip(text)) return { handled: false, reason: "primary_slip" };
  const { looksLikeSowingSlipMessage } = await import("../sowingWhatsappSlipParser.service.js");
  const { looksLikeSowingExcessRequestMessage } = await import("../sowingWhatsappExcessRequestParser.service.js");
  if (looksLikeSowingSlipMessage(text) || looksLikeSowingExcessRequestMessage(text)) {
    return { handled: false, reason: "sowing_slip" };
  }
  const { looksLikeLagwadSlipMessage } = await import("../lagwadWhatsappSlipParser.service.js");
  if (looksLikeLagwadSlipMessage(text)) return { handled: false, reason: "lagwad_slip" };
  const { looksLikeVillageAttendanceMessage } = await import("../villageAttendanceParser.service.js");
  const { looksLikeHardeningDailyStatsMessage } = await import("../hardeningDailyStatsParser.service.js");
  if (looksLikeVillageAttendanceMessage(text)) return { handled: false, reason: "attendance" };
  if (looksLikeHardeningDailyStatsMessage(text)) return { handled: false, reason: "daily_stats" };
  const chatJid = chatKeyOf(msg);
  const sessionKey = sessionKeyOf(msg);
  const isGroup = chatJid.endsWith("@g.us");
  const isReturnGroup = await isRopeReturnGroupMsg(msg);
  const isHardeningGroup = isGroup ? await isHardeningGroupChat(msg) : false;

  // Group: Hardening campus / load / रोपे रिटर्न (per-sender sessions via sessionKeyOf)
  if (isGroup && !isHardeningGroup) {
    return { handled: false, reason: "not_hardening_group" };
  }

  const senderPhone = await resolveSenderMobile(msg);
  if (!isGroup) {
    const wl = hardeningWhitelist();
    // If whitelist empty, allow all for easier first test; otherwise enforce
    if (wl.size > 0 && senderPhone && !wl.has(senderPhone)) {
      return { handled: false, reason: "not_whitelisted" };
    }
  }

  // ".." closes the open vehicle thread so the next message starts clean.
  if (text === "..") {
    clearSession(sessionKey);
    await replyChat(msg, "थ्रेड बंद.");
    return { handled: true, reason: "thread_reset" };
  }

  // "1" / "2" / "3" on the गाडी भरा slip must keep that choice, even if the slip is quoted.
  // Do not let a quoted वाढवा footer steal sowing बदला / copy-paste.
  const keepSlipChoice =
    (text === "1" || text === "2" || text === "3" || text === "4" || wantsVehicleEmpty(text)) &&
    getSession(sessionKey)?.type === "hardening_slip_choice";
  // "1" / "2" on the order-sowing question must keep that choice, even if the question is quoted.
  const keepCoverChoice =
    (text === "1" || text === "2") &&
    getSession(sessionKey)?.type === "hardening_cover_sowing_choice";

  // Reply 1 on a कमी करा notice / 2 on वाढवा — only when not in slip-choice mode.
  if (!keepSlipChoice) {
    const quotedGap = parsePlantGapNotice(msg?.quotedBody);
    if (text === "1" && quotedGap?.gap < 0) {
      const reduced = await handleNegativeGapOne(msg, quotedGap.transportId, Math.abs(quotedGap.gap));
      if (reduced) return reduced;
    }
    if (text === "2" && quotedGap?.gap > 0) {
      const added = await handlePositiveGapTwo(msg, quotedGap.transportId, quotedGap.gap);
      if (added) return added;
    }
  }

  if (!keepSlipChoice && !keepCoverChoice) {
    // A quoted / tagged dispatch message selects that vehicle only.
    pinQuotedSlip(msg);
  }

  // रोपे रिटर्न group (or DM): short "return 1479 प्रचंड 2000" / driver-style line
  if (text && (isReturnGroup || !isGroup)) {
    const shortReturn = await handleShortOrDriverReturn(msg, text, { isReturnGroup });
    if (shortReturn?.handled) return shortReturn;
  }

  // "E पुरंदर 312 111" — force temp/unlinked entry (even if a vehicle session is open).
  if (text) {
    const entryBody = stripUnlinkedEntryPrefix(text);
    if (entryBody) {
      const unlinkedHandled = await handleUnlinkedShedLoadMessage(msg, entryBody, senderPhone);
      if (unlinkedHandled?.handled) return unlinkedHandled;
      await replyChat(
        msg,
        "❌ E entry not understood.\nExample:\nE पुरंदर 312 111"
      );
      return { handled: true, reason: "e_entry_parse_fail" };
    }
  }

  // "D 1482" with the load on the next line loads that vehicle immediately.
  if (text) {
    const direct = parseDirectDispatchLoad(text);
    if (direct) {
      const done = await handleDirectDispatchLoad(msg, direct);
      if (done?.handled) return done;
    }
  }

  const sessionEarly = getSession(sessionKey);
  const photoSession =
    sessionEarly?.transportId &&
    [
      "hardening_crate_follow",
      "hardening_sowing_menu",
      "hardening_loaded_menu",
      "hardening_loaded_reduce",
      "hardening_slip_choice",
      "hardening_slip_variety_pick",
      "hardening_photo_only",
    ].includes(sessionEarly.type);
  if (msg.type === "image" && photoSession && (sessionEarly.type !== "hardening_photo_only" || !text)) {
    if (text && sessionEarly.type !== "hardening_photo_only") {
      await handleCrateFollowText(msg, sessionEarly, text);
    }
    try {
      const media = typeof msg.downloadMedia === "function" ? await msg.downloadMedia() : null;
      const saved = await saveDispatchLoadPhoto({
        transportId: sessionEarly.transportId,
        buffer: coercePhotoBuffer(media),
      });
      if (sessionEarly?.type === "hardening_photo_only") clearSession(sessionKey);
      await replyChat(msg, saved.reply);
    } catch (err) {
      await replyChat(msg, `❌ Photo not saved. ${err?.message || err}`);
    }
    return { handled: true, reason: "load_photo", transportId: sessionEarly.transportId };
  }
  if (msg.type === "image" && !sessionEarly?.transportId) {
    const photoLoad = text ? parseCrateFollowMessage(text) : null;
    const captionIsLoad = photoLoad?.kind === "load" && photoLoad.lines?.length;
    if (!text || !captionIsLoad) {
      if (!text) {
        await replyChat(msg, "फोटो कोणत्या गाडीची?\nD पाठवा, मग फोटो.");
        return { handled: true, reason: "photo_needs_vehicle" };
      }
    }
  }

  // "cancel D" / "cancel D 1215" — cancel that vehicle and stop anyone filling it.
  if (text) {
    const cancelCmd = parseCancelDispatchCommand(text);
    if (cancelCmd) {
      const tid = cancelCmd.transportId || getSession(sessionKey)?.transportId || "";
      if (!tid) {
        await replyChat(msg, "cancel D 1215");
        return { handled: true, reason: "cancel_d_needs_id" };
      }
      try {
        await cancelDispatchAndRegenDc(tid, null, "WhatsApp cancel D");
        clearSession(sessionKey);
        await replyChat(msg, `TID ${tid}\nडिस्पॅच कॅन्सल.\nभरायची नाही.`);
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      return { handled: true, reason: "cancel_d", transportId: tid };
    }
  }

  // "rem D" / "rem D 7/12" / "7 december remaining dispatch" — open dispatches for a day.
  if (text) {
    const remQuery = parseRemainingDispatchQuery(text);
    if (remQuery) {
      if (!remQuery.dayIso) {
        await replyChat(msg, `❌ तारीख समजली नाही: ${remQuery.label}\nउदा: rem D 7/12  किंवा  7 december remaining dispatch`);
        return { handled: true, reason: "rem_d_bad_date" };
      }
      try {
        const list = await listRemainingDispatchesForDay({ dayIso: remQuery.dayIso });
        await replyChat(msg, formatRemainingDispatchesReply(remQuery.dayIso, list.rows));
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      return { handled: true, reason: "rem_d_list", dayIso: remQuery.dayIso };
    }
  }

  // "D 1215" — variety-wise crates for this transport. Checked before a pick session
  // so the command is not read as a sowing number.
  if (text) {
    const crateQuery = parseDispatchCratesQuery(text);
    if (crateQuery) {
      const opened = await replyDispatchVarietyCrates(crateQuery.transportId);
      if (opened.dispatchId && String(opened.transportStatus || "").toUpperCase() === "CANCELLED") {
        clearSession(sessionKey);
        await replyChat(msg, `${opened.reply}\n\nही गाडी कॅन्सल आहे.\nभरायची नाही.`);
        return { handled: true, reason: "dispatch_cancelled", transportId: crateQuery.transportId };
      }
      if (opened.dispatchId) {
        if (opened.gapMenu || opened.loadState === "full") {
          setSession(sessionKey, {
            type: "hardening_loaded_menu",
            transportId: opened.transportId,
            dispatchId: opened.dispatchId,
            lines: opened.lines || [],
          });
        } else if (opened.sowingAllowed || opened.loadState === "partial") {
          setSession(sessionKey, {
            type: "hardening_slip_choice",
            transportId: opened.transportId,
            dispatchId: opened.dispatchId,
            varieties: opened.slipChoices || [],
          });
        } else {
          setSession(sessionKey, {
            type: "hardening_crate_follow",
            transportId: opened.transportId,
            dispatchId: opened.dispatchId,
          });
        }
      }
      await replyChat(msg, opened.reply);
      return { handled: true, reason: "dispatch_crates", transportId: crateQuery.transportId };
    }
  }

  // 1) Active sow-close / pick / confirm sessions
  let session = getSession(sessionKey);
  if (text) {
    const pendingStock = session?.type === "sowing_stock_count" ? session : null;
    const stockCmd = parseSowingStockCommand(text);
    if (!stockCmd && looksLikeSowingStockLead(text) && !pendingStock) {
      await replyChat(
        msg,
        [
          "मृत्यू कढा 26/11 500",
          "जास्त कढा 26/11 1200",
          "जुने पिंगट 26/11 400",
          "update taiwan 26/11 400",
          "move taiwan 26/11 mini-jumbo",
          "move taiwan 26/11 jumbo 5000",
          "मृत्यू पुरंदर 1601 500",
          "जास्त पुरंदर 1601 500",
          "जुने पुरंदर 1601 400",
        ].join("\n")
      );
      return { handled: true, reason: "sowing_stock_help" };
    }
    if (pendingStock && !stockCmd) {
      const count = parseSowingCountReply(text);
      if (!count || (count.kind !== "same" && count.qty < 1)) {
        await replyChat(msg, "जास्त 200\nकिंवा कमी 50\nकिंवा बरोबर");
        return { handled: true, reason: "sowing_stock_count_again" };
      }
      const result = await runSowingStockCommand(pendingStock.pending, count);
      if (result.finished) {
        if (pendingStock.resume?.transportId) setSession(sessionKey, pendingStock.resume);
        else clearSession(sessionKey);
      }
      await replyChat(msg, result.reply);
      return { handled: true, reason: "sowing_stock_counted" };
    }
    if (stockCmd) {
      try {
        const prepared = await prepareSowingStockCommand(stockCmd);
        if (!prepared.ok) {
          await replyChat(msg, prepared.reply);
          return { handled: true, reason: "sowing_stock_miss" };
        }
        if (prepared.low) {
          const resume =
            pendingStock?.resume ||
            (session?.transportId && session.type !== "sowing_stock_count"
              ? {
                  type: session.type,
                  transportId: session.transportId,
                  dispatchId: session.dispatchId || "",
                }
              : null);
          setSession(sessionKey, { type: "sowing_stock_count", pending: stockCmd, resume });
          await replyChat(msg, prepared.reply);
          return { handled: true, reason: "sowing_stock_ask" };
        }
        if (pendingStock?.resume?.transportId) setSession(sessionKey, pendingStock.resume);
        else if (pendingStock) clearSession(sessionKey);
        const result = await runSowingStockCommand(stockCmd);
        await replyChat(msg, result.reply);
        return { handled: true, reason: "sowing_stock" };
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
        return { handled: true, reason: "sowing_stock_error" };
      }
    }
    if (looksLikeSowingRemainingUpdate(text)) {
      const updateCmd = parseSowingRemainingUpdate(text);
      if (!updateCmd) {
        await replyChat(
          msg,
          [
            "u impact fresh 56000",
            "u 27/11 impact 91530",
            "fresh impact 56000",
            "2-8000",
          ].join("\n")
        );
        return { handled: true, reason: "sowing_remaining_update_help" };
      }
      try {
        const result = await setSowingRemainingFromWhatsapp(updateCmd);
        await replyChat(msg, result.reply);
        return { handled: true, reason: "sowing_remaining_update" };
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
        return { handled: true, reason: "sowing_remaining_update_error" };
      }
    }
    if (looksLikeSowingMoveCommand(text)) {
      const moveCmd = parseSowingMoveCommand(text);
      if (!moveCmd) {
        await replyChat(
          msg,
          [
            "move taiwan 26/11 mini-jumbo",
            "move taiwan 26/11 jumbo 5000",
            "मूव्ह समान",
          ].join("\n")
        );
        return { handled: true, reason: "sowing_move_help" };
      }
      try {
        const result = await runSowingMoveCommand(moveCmd);
        await replyChat(msg, result.reply);
        return { handled: true, reason: "sowing_move" };
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
        return { handled: true, reason: "sowing_move_error" };
      }
    }
    if (session?.type === "sowing_stock_menu") {
      const picked = parseSowingRemainingPick(text, (session.candidates || []).length);
      if (picked?.error) {
        await replyChat(msg, picked.error);
        return { handled: true, reason: "sowing_stock_menu_error" };
      }
      if (picked?.picks?.length) {
        const parts = [];
        for (const pick of picked.picks) {
          const row = session.candidates[pick.index - 1];
          if (!row?.entryId) {
            parts.push(`❌ ${pick.index} यादीत नाही`);
            continue;
          }
          const result = await setSowingRemainingByEntryId(
            row.entryId,
            pick.qty,
            row.label || ""
          );
          parts.push(result.reply);
        }
        await replyChat(msg, parts.filter(Boolean).join("\n\n"));
        return { handled: true, reason: "sowing_stock_menu_update" };
      }
    }
  }
  // A new load that is not a reply closes the old vehicle thread and starts a fresh match.
  if (session && text && !String(msg.quotedId || "").trim() && isFreshDispatchText(text)) {
    clearSession(sessionKey);
    session = null;
  }
  if (session && text) {
    const handledSession = await handleSessionReply(msg, session, text);
    if (handledSession?.handled) return handledSession;
  }

  // Bare "2" after वाढवा, when this chat is not already choosing a line.
  if (text === "2" && !session) {
    const remembered = latestPlantGapAlert();
    const target = remembered?.gap > 0 ? remembered : await findSolePositiveGap();
    if (target?.transportId) {
      const added = await handlePositiveGapTwo(msg, target.transportId, Math.abs(target.gap));
      if (added) return added;
    }
  }

  // Bare "1" after कमी करा, when this chat is not already choosing a vehicle line.
  if (text === "1" && !session) {
    const remembered = latestPlantGapAlert();
    const target = remembered?.gap < 0 ? remembered : await findSoleNegativeGap();
    if (target?.transportId) {
      const reduced = await handleNegativeGapOne(
        msg,
        target.transportId,
        Math.abs(target.gap)
      );
      if (reduced) return reduced;
    }
  }

  // 2) Reply-to-ack edit (कमी / वाजा / cancel)
  if (msg.quotedId && ackByMessageId.has(msg.quotedId)) {
    const edit = parseLoadEditReply(text);
    if (edit) {
      const ack = ackByMessageId.get(msg.quotedId);
      return handleAckEdit(msg, ack, edit);
    }
  }

  // Also allow edit if session has lastAck
  if (session?.type === "hardening_last_ack" && parseLoadEditReply(text)) {
    return handleAckEdit(msg, session, parseLoadEditReply(text));
  }

  // 2b) No D → auto-match shed+batch+qty to open vehicle by remaining dispatch qty;
  //     only E/ई prefix saves an unlinked entry — otherwise reply in Marathi that no dispatch matched.
  if (text || msg.type === "image") {
    const sessionNow = getSession(sessionKey);
    const hasVehicleSession =
      sessionNow &&
      ["hardening_crate_follow", "hardening_sowing_menu", "hardening_loaded_menu", "hardening_loaded_reduce", "hardening_last_ack", "hardening_ack_edit_pick", "hardening_plant_row_pick", "hardening_dispatch_qty_pick", "hardening_slip_choice", "hardening_slip_variety_pick", "hardening_batch_prefix_pick"].includes(
        sessionNow.type
      ) &&
      (sessionNow.transportId || sessionNow.type === "hardening_batch_prefix_pick");
    if (
      !hasVehicleSession &&
      !looksLikeSowingRemainingUpdate(text) &&
      !looksLikeSowingMoveCommand(text) &&
      !looksLikeSowingStockLead(text)
    ) {
      const autoMatched = await handleAutoMatchBatchQtyMessage(msg, text, senderPhone);
      if (autoMatched?.handled) return autoMatched;
      const body = inboundMessageText(msg);
      const parsedNoD = body ? parseCrateFollowMessage(body) : null;
      const { attemptHardeningAiLoadFallback } = await import("./aiLoadFallback.js");
      const aiLoad = await attemptHardeningAiLoadFallback({
        msg,
        text: body,
        parsedNoD,
        senderPhone,
        runDirectLoad: handleDirectDispatchLoad,
        runAutoMatch: handleAutoMatchBatchQtyMessage,
      });
      if (aiLoad?.handled) return aiLoad;
      if (shouldWarnNoDispatchMatch(parsedNoD)) {
        await replyChat(
          msg,
          "❌ या संख्येचा डिस्पॅच सापडला नाही.\nD <टोकन> पाठवा किंवा तात्पुरती एन्ट्रीसाठी सुरुवातीला E लावा (उदा. E पुरंदर 312 111)."
        );
        return { handled: true, reason: "no_dispatch_matched" };
      }
    }
  }

  if (!text) return { handled: false, reason: "empty" };

  // 3) List stock — all active Fresh/Old sowings for a variety (e.g. प्रचंड)
  const stockQuery = parseStockListQuery(text);
  if (stockQuery) {
    ensureHotPathIndexes();
    const rows = await listActiveSowingsStock(stockQuery);
    const reply = formatActiveSowingsStockReply(stockQuery, rows);
    const candidates = (rows || [])
      .filter((row) => (Number(row?.available) || 0) > 0)
      .map((row) => {
        const crop = [row.plantName, row.subtypeName].filter(Boolean).join(" · ");
        const name = row.displayName || row.sowingName || "";
        const date = row.displayDate || "";
        return {
          entryId: row.entryId,
          label: [crop, name, date].filter(Boolean).join(" ").replace(/\s+/g, " ").trim(),
        };
      });
    if (candidates.length) {
      setSession(sessionKey, { type: "sowing_stock_menu", candidates });
    } else {
      clearSession(sessionKey);
    }
    await replyChat(msg, reply);
    return { handled: true, reason: "stock_list", count: rows.length };
  }

  // 4) LOAD / RETURN parse
  if (!looksLikeHardeningLoadMessage(text) && !/वापस|return|load|लोड/i.test(text)) {
    return { handled: false, reason: "not_hardening" };
  }

  const parsed = parseHardeningWhatsappMessage(text);
  if (!parsed || parsed.error === "missing_tid") {
    if (/^(?:load|लोड|return|वापस)/im.test(text)) {
      await replyChat(msg, "❌ Missing TID / चलन (transport id).\nExample:\nRETURN\nTID: 3695\nविशालगड मध्ये 120 रोपे पपई RB15 वापस");
      return { handled: true, reason: "missing_tid" };
    }
    return { handled: false, reason: "parse_fail" };
  }

  // On return group, prefer return kind even if header says LOAD by mistake when वापस present
  if (isReturnGroup && parsed.kind === "load" && /वापस/i.test(text)) {
    parsed.kind = "return";
  }
  if (isGroup && parsed.kind === "load" && !/load|लोड/i.test(text)) {
    // Group without LOAD header → treat as return if on return group
    if (isReturnGroup) parsed.kind = "return";
  }

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  console.log(
    `[HardeningWA] ${parsed.kind} TID=${parsed.transportId} lines=${parsed.lines.length} chat=${chatJid}`
  );

  const result = await processHardeningParsed({
    parsed,
    chatJid,
    senderPhone: senderPhone || msg._data?.notifyName || "",
    whatsappMessageId: msgId,
  });

  const sentId = await replyChat(msg, result.reply);
  if (result.kind === "return") {
    await recordBigReturnNotices(result, text);
  }

  if (result.sessions?.length) {
    // Keep first ask session (multi-line asks sequential)
    const first = result.sessions[0];
    setSession(sessionKey, { ...first, queue: result.sessions.slice(1) });
  } else if (result.anyApplied) {
    setSession(sessionKey, {
      type: "hardening_last_ack",
      transportId: result.transportId,
      dispatchId: result.dispatchId,
      kind: result.kind,
      at: Date.now(),
    });
    if (sentId) {
      ackByMessageId.set(sentId, {
        transportId: result.transportId,
        dispatchId: result.dispatchId,
        kind: result.kind,
        chatKey: sessionKey,
      });
      if (ackByMessageId.size > 300) {
        const first = ackByMessageId.keys().next().value;
        ackByMessageId.delete(first);
      }
    }

    // Sow close Q&A (&lt;10%)
    if (result.kind === "load" && result.touchedBatchIds?.length) {
      const needing = await findSowingsNeedingClose(result.touchedBatchIds);
      if (needing.length) {
        const sow = needing[0];
        const ask = [
          `Hi — ${sow.label}`,
          `या sowing मध्ये किती रोपे उपलब्ध आहेत?`,
          `(0 = संपले / जुने)`,
          `System shows ~${fmt(sow.expected)} left.`,
        ].join("\n");
        await replyChat(msg, ask);
        setSession(sessionKey, {
          type: "hardening_sow_close",
          entryId: sow.entryId,
          expected: sow.expected,
          label: sow.label,
          rest: needing.slice(1),
          transportId: result.transportId,
        });
      }
    }
  }

  return { handled: true, ...result };
}

async function handleLoadedMenuText(msg, session, text) {
  const chatJid = sessionKeyOf(msg);
  if (session.type === "hardening_loaded_reduce") {
    const pick = parseSowingPickReply(text);
    if (!pick || (pick.mode !== "single" && pick.mode !== "multi")) return { handled: false };
    const picks = pick.mode === "single" ? [{ index: pick.index, qty: null }] : pick.picks;
    const reduced = await reduceLoadedPlants({
      transportId: session.transportId,
      lines: session.lines,
      picks,
    });
    if (reduced.loaded) {
      setSession(chatJid, {
        type: "hardening_loaded_menu",
        transportId: session.transportId,
        dispatchId: session.dispatchId,
        lines: reduced.lines,
      });
    } else {
      setSession(chatJid, {
        type: "hardening_crate_follow",
        transportId: session.transportId,
        dispatchId: session.dispatchId,
      });
    }
    await replyChat(msg, reduced.reply);
    return { handled: true, reason: "loaded_reduce" };
  }

  const choice = wantsVehicleEmpty(text) ? 3 : parseLoadedMenuChoice(text);
  if (choice === 1) {
    const reduced = await handleNegativeGapOne(msg, session.transportId);
    if (reduced) return reduced;
    // 1/2 only after office order-edit left a कमी करा / वाढवा gap. No free-form change.
    await replyChat(msg, officeOrderEditRequiredReply(session.transportId));
    return { handled: true, reason: "loaded_reduce_need_office_edit" };
  }
  if (choice === 2) {
    const added = await handlePositiveGapTwo(msg, session.transportId);
    if (added) return added;
    await replyChat(msg, officeOrderEditRequiredReply(session.transportId));
    return { handled: true, reason: "loaded_increase_need_office_edit" };
  }
  if (choice === 3) {
    try {
      await emptyLoadedVehicle(session.transportId, {
        afterReply: async (reply) => {
          clearSession(chatJid);
          const sentId = await replyChat(msg, reply);
          rememberDispatchMessage(sentId, {
            type: "hardening_crate_follow",
            transportId: session.transportId,
            dispatchId: session.dispatchId,
          });
        },
      });
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "loaded_empty" };
  }
  return { handled: false };
}

async function handleDirectDispatchLoad(msg, direct) {
  const chatJid = sessionKeyOf(msg);
  if (direct.kind === "invalid") {
    await replyChat(
      msg,
      `TID ${direct.transportId}\n❌ Error: message not understood.\nSend shed + batch + qty (e.g. देवगिरी मिक्स 1500).`
    );
    return { handled: true, reason: "direct_dispatch_invalid", transportId: direct.transportId };
  }
  if (direct.kind === "sowing_list") {
    const listed = await listDispatchActiveSowings({
      transportId: direct.transportId,
      plant: direct.plant,
      variety: direct.variety,
    });
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: listed.transportId || direct.transportId,
      dispatchId: listed.dispatchId || "",
      candidates: listed.candidates || [],
    });
    await replyChat(msg, listed.reply);
    return { handled: true, reason: "direct_sowing_list", transportId: direct.transportId };
  }
  try {
    const applied = await applyCrateFollowLoad({
      transportId: direct.transportId,
      lines: direct.lines,
    });
    let reply = applied.reply;
    if (applied.plantRowPick) {
      setSessionAfterVehicleLoad(chatJid, applied, direct.transportId);
      await replyChat(msg, reply);
      return { handled: true, reason: "plant_row_pick", transportId: direct.transportId };
    }
    if (msg.type === "image" && String(reply).includes("✅")) {
      try {
        const media = typeof msg.downloadMedia === "function" ? await msg.downloadMedia() : null;
        const saved = await saveDispatchLoadPhoto({
          transportId: direct.transportId,
          buffer: coercePhotoBuffer(media),
        });
        reply = saved.saved ? withPhotoSaved(reply) : `${reply}\n${saved.reply}`;
      } catch (err) {
        reply = `${reply}\n❌ Photo not saved. ${err?.message || err}`;
      }
    }
    setSessionAfterVehicleLoad(chatJid, applied, direct.transportId);
    await replyChat(msg, reply);
    await afterLoadChatReplies(msg, { ...applied, reply });
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
  }
  return { handled: true, reason: "direct_dispatch_load", transportId: direct.transportId };
}

async function handleCrateFollowText(msg, session, text) {
  const chatJid = sessionKeyOf(msg);
  if (text === "1" && session.type !== "hardening_sowing_menu") {
    const reduced = await handleNegativeGapOne(msg, session.transportId);
    if (reduced) return reduced;
  }
  if (
    session.type !== "hardening_sowing_menu" &&
    (text === "4" || wantsVehicleEmpty(text))
  ) {
    try {
      await emptyLoadedVehicle(session.transportId, {
        afterReply: async (reply) => {
          clearSession(chatJid);
          const sentId = await replyChat(msg, reply);
          rememberDispatchMessage(sentId, {
            type: "hardening_crate_follow",
            transportId: session.transportId,
            dispatchId: session.dispatchId,
          });
        },
      });
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "crate_follow_empty" };
  }
  const parsed = parseCrateFollowMessage(text);

  if (parsed?.kind === "sowing_list") {
    const listed = await listDispatchActiveSowings({
      transportId: session.transportId,
      plant: parsed.plant,
      variety: parsed.variety,
    });
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: listed.transportId || session.transportId,
      dispatchId: listed.dispatchId || session.dispatchId,
      candidates: listed.candidates || [],
    });
    await replyChat(msg, listed.reply);
    return { handled: true, reason: "sowing_list" };
  }

  if (session.type === "hardening_sowing_menu") {
    if (!(session.candidates || []).length && session.transportId) {
      const listed = await listDispatchActiveSowings({ transportId: session.transportId });
      session = {
        ...session,
        transportId: listed.transportId || session.transportId,
        dispatchId: listed.dispatchId || session.dispatchId || "",
        candidates: listed.candidates || [],
      };
      setSession(chatJid, session);
    }
    const split = splitSowingMenuReply(text, {
      maxIndex: (session.candidates || []).length,
    });
    const pick = split.pick;
    const numbered = pick && (pick.mode === "single" || pick.mode === "multi");
    // 3-100 used to look like a date (3/10) and skipped the list. A pick is only digits.
    if (!(numbered || (pick?.mode === "error" && isSowingListPickReply(text)) || split.loadLines.length)) {
      // fall through to variety + date, e.g. impact 26/11 2400
    } else if (pick?.mode === "error") {
      await replyChat(msg, pick.message);
      return { handled: true, reason: "sowing_pick_error" };
    }
    if ((pick && (pick.mode === "single" || pick.mode === "multi")) || split.loadLines.length) {
      const parts = [];
      let fullyLoaded = false;
      let loadedOk = false;
      let lastApplied = null;
      if (pick && (pick.mode === "single" || pick.mode === "multi")) {
        const picks = pick.mode === "single" ? [{ index: pick.index, qty: null }] : pick.picks;
        const applied = await applyNumberedSowingPicks({
          transportId: session.transportId,
          candidates: session.candidates,
          picks,
          expectedQty: session.expectedQty || 0,
        });
        lastApplied = applied;
        if (applied?.reply) parts.push(applied.reply);
        fullyLoaded = Boolean(applied?.fullyLoaded);
        loadedOk = /(?:^|\n)✅/.test(String(applied?.reply || ""));
      }
      if (split.loadLines.length) {
        const applied = await applyCrateFollowLoad({
          transportId: session.transportId,
          lines: split.loadLines,
        });
        lastApplied = applied;
        if (applied?.reply) parts.push(applied.reply);
        fullyLoaded = Boolean(applied?.fullyLoaded);
        loadedOk = loadedOk || /(?:^|\n)✅/.test(String(applied?.reply || ""));
      }
      if (loadedOk) {
        if (fullyLoaded && lastApplied) {
          setSessionAfterVehicleLoad(
            chatJid,
            {
              ...lastApplied,
              transportId: lastApplied.transportId || session.transportId,
              dispatchId: lastApplied.dispatchId || session.dispatchId || "",
            },
            session.transportId
          );
        } else {
          const listed = await listDispatchActiveSowings({
            transportId: session.transportId,
          });
          if (listed?.reply) parts.push(listed.reply);
          setSession(chatJid, {
            type: "hardening_sowing_menu",
            transportId: listed?.transportId || session.transportId,
            dispatchId: listed?.dispatchId || session.dispatchId,
            candidates: listed?.candidates || [],
            expectedQty: 0,
          });
        }
      }
      const sowingReply = parts.filter(Boolean).join("\n\n");
      await replyChat(msg, sowingReply);
      await afterLoadChatReplies(msg, {
        reply: sowingReply,
        fullyLoaded,
        transportId: session.transportId,
        dispatchId: session.dispatchId,
      });
      return { handled: true, reason: split.loadLines.length ? "sowing_picks_and_banana" : "sowing_picks" };
    }
  }

  if (parsed?.kind === "load") {
    try {
      const applied = await applyCrateFollowLoad({
        transportId: session.transportId,
        lines: parsed.lines,
      });
      // Batch not on this TID → search other open vehicles by batch + qty
      if (applied?.batchNotOnVehicle || applied?.varietyNotOnVehicle) {
        clearSession(chatJid);
        const rematch = await handleAutoMatchBatchQtyMessage(msg, text, "");
        if (rematch?.handled) return rematch;
        await replyChat(msg, applied.reply);
        return { handled: true, reason: "crate_follow_batch_miss_no_match" };
      }
      setSessionAfterVehicleLoad(chatJid, applied, session.transportId);
      await replyChat(msg, applied.reply);
      await afterLoadChatReplies(msg, applied);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "crate_follow_load" };
  }

  return { handled: false };
}

/** New shed/batch/sowing load, not a 1/2/3 answer on the open slip. */
function isFreshDispatchText(text) {
  const raw = String(text || "").trim();
  if (!raw || /^[1-4]$/.test(raw)) return false;
  if (parseDirectDispatchLoad(raw)?.kind === "load") return true;
  const parsed = parseCrateFollowMessage(raw);
  return parsed?.kind === "load" && Boolean(parsed.lines?.length);
}

async function handleSessionReply(msg, session, text) {
  const chatJid = sessionKeyOf(msg);

  if (session.type === "hardening_return_challan_pick") {
    const hits = session.candidates || [];
    const raw = String(text || "").trim();
    const asIndex = raw.match(/^(\d+)$/);
    let hit = null;
    if (asIndex) {
      const index = parseInt(asIndex[1], 10);
      if (index >= 1 && index <= hits.length) hit = hits[index - 1];
    }
    if (!hit) {
      hit = hits.find(
        (row) => String(row.challanId) === raw || String(row.transportId) === raw
      );
    }
    if (!hit) {
      await replyChat(msg, formatReturnChallanPick(session.pendingLine || {}, hits));
      return { handled: true, reason: "return_challan_pick_need_number" };
    }
    const line = { ...(session.pendingLine || {}), challanLabel: hit.challanId || "" };
    return finishParsedReturn(
      msg,
      {
        kind: "return",
        transportId: hit.transportId,
        lines: [line],
        raw: session.raw || line.rawLine || "",
        challanResolved: true,
      },
      session.raw || text
    );
  }

  if (session.type === "hardening_dispatch_qty_pick") {
    const hit = resolveDispatchQtyPick(text, session.candidates || []);
    if (!hit) {
      const pending = session.pendingLine || {};
      const title =
        [pending.plant, pending.variety || pending.batchNumber].filter(Boolean).join(" · ") ||
        pending.batchNumber ||
        "Load";
      const qty =
        Math.max(0, Math.floor(Number(pending.qty) || 0)) ||
        (pending.picks || []).reduce((sum, pick) => sum + (Math.floor(Number(pick.qty) || 0)), 0);
      await replyChat(
        msg,
        formatDispatchQtyPickList(title, pending.shed || "", qty, session.candidates || [])
      );
      return { handled: true, reason: "dispatch_qty_pick_need_number" };
    }
    const pending = session.pendingLine || {};
    const pendingLines = Array.isArray(session.pendingLines) && session.pendingLines.length
      ? session.pendingLines
      : [pending];
    try {
      const applied = await applyCrateFollowLoad({
        transportId: hit.transportId,
        lines: pendingLines.map((row, index) => ({
          ...row,
          batchNumber: row.batchNumber || (index === 0 ? pending.batchNumber || "" : ""),
          shed: row.shed || pending.shed || "",
          plant: index === 0 ? hit.plantName || row.plant || "" : row.plant || "",
          variety: index === 0 ? row.variety || hit.subtypeName || "" : row.variety || "",
          qty: row.picks?.length ? 0 : row.qty || pending.qty || (index === 0 ? hit.remaining || 0 : 0),
        })),
      });
      setSessionAfterVehicleLoad(chatJid, {
        ...applied,
        transportId: applied.transportId || hit.transportId,
        dispatchId: applied.dispatchId || hit.dispatchId || "",
      }, hit.transportId);
      await replyChat(msg, applied.reply);
      await afterLoadChatReplies(msg, applied);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "dispatch_qty_picked" };
  }

  if (session.type === "hardening_cover_sowing_choice") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    if (index !== 1 && index !== 2) {
      await replyChat(msg, "1 होय किंवा 2 नाही");
      return { handled: true, reason: "cover_choice_need_number" };
    }
    let choice = session.coverChoice || {};
    if (!coverChoiceHasCounts(choice)) {
      try {
        const fresh = await refreshCoverSowingChoice({
          transportId: session.transportId,
          dispatchId: session.dispatchId,
          pendingLine: session.pendingLine || choice.pendingLine,
        });
        if (fresh) {
          choice = {
            ...fresh,
            pendingLine: session.pendingLine || choice.pendingLine,
          };
          session = { ...session, coverChoice: choice, pendingLine: choice.pendingLine };
          setSession(chatJid, session);
        }
      } catch (err) {
        console.error("[WhatsApp] cover choice refresh", err?.message || err);
      }
    }
    if (!coverChoiceHasCounts(choice)) {
      await replyChat(msg, "ही निवड संपली. sowing ओळ पुन्हा पाठवा.");
      return { handled: true, reason: "cover_choice_expired" };
    }
    if (index === 1 && !(Number(choice.typedAvailable) >= Number(choice.want))) {
      await replyChat(
        msg,
        `वरील sowing वर ${fmt(choice.typedAvailable)} रोपे आहेत. ${fmt(choice.want)} पुरे नाहीत.`
      );
      return { handled: true, reason: "cover_choice_typed_short" };
    }
    if (index === 2 && !(Number(choice.coveredAvailable) >= Number(choice.want))) {
      await replyChat(
        msg,
        `ऑर्डरच्या sowing वर ${fmt(choice.coveredAvailable)} रोपे आहेत. ${fmt(choice.want)} पुरे नाहीत. गाडी खाली केली नाही.`
      );
      return { handled: true, reason: "cover_choice_order_short" };
    }
    let unloadedReply = "";
    try {
      if (index === 2) {
        const emptied = await emptyLoadedVehicle(session.transportId);
        if (/खाली केली/.test(String(emptied?.reply || ""))) unloadedReply = emptied.reply;
      }
      const applied = await applyCrateFollowLoad({
        transportId: session.transportId,
        lines: [
          {
            ...(session.pendingLine || {}),
            coverChoice: index === 1 ? "typed" : "order",
          },
        ],
      });
      const filled = /(?:^|\n)✅/.test(String(applied.reply || ""));
      if (filled) {
        setSessionAfterVehicleLoad(
          chatJid,
          {
            ...applied,
            transportId: applied.transportId || session.transportId,
            dispatchId: applied.dispatchId || session.dispatchId || "",
          },
          session.transportId
        );
      }
      const body = [unloadedReply, applied.reply].filter(Boolean).join("\n\n");
      await replyChat(msg, body);
      if (filled) await afterLoadChatReplies(msg, applied);
    } catch (err) {
      const body = [unloadedReply, `❌ ${err?.message || err}`].filter(Boolean).join("\n\n");
      await replyChat(msg, body);
    }
    return { handled: true, reason: index === 1 ? "cover_choice_typed" : "cover_choice_order" };
  }

  if (session.type === "hardening_slip_choice") {
    if (text === "4" || wantsVehicleEmpty(text)) {
      try {
        await emptyLoadedVehicle(session.transportId, {
          afterReply: async (reply) => {
            clearSession(chatJid);
            const sentId = await replyChat(msg, reply);
            rememberDispatchMessage(sentId, {
              type: "hardening_crate_follow",
              transportId: session.transportId,
              dispatchId: session.dispatchId,
            });
          },
        });
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      return { handled: true, reason: "slip_choice_empty" };
    }
    if (text !== "1" && text !== "2" && text !== "3") {
      await replyChat(msg, SLIP_SOWING_CHOICE_FOOTER);
      return { handled: true, reason: "slip_choice_need_number" };
    }
    if (text === "3") {
      const paste = formatSlipFillPaste(session.transportId, session.varieties || []);
      await replyChat(msg, paste || "कॉपी करायला काही नाही.");
      return { handled: true, reason: "slip_choice_paste" };
    }
    if (text === "1") {
      const ready = (session.varieties || []).filter((row) => row.qty > 0);
      if (!ready.length) {
        await replyChat(msg, "वरील sowing नाही.");
        return { handled: true, reason: "slip_choice_no_sowing" };
      }
      try {
        const applied = await applyCrateFollowLoad({
          transportId: session.transportId,
          lines: ready.map((row) => {
            if (row.dateIso) {
              // Option 1 = linked sowing on the slip (may be GH15/GH Taiwan for Pandurang/Taiwan).
              return {
                plant: row.plant,
                variety: row.variety,
                picks: [{ kind: "date", dateIso: row.dateIso, qty: row.qty }],
                coverChoice: "order",
              };
            }
            return {
              plant: row.plant,
              variety: row.variety,
              picks: [{ kind: "fifo", qty: row.qty }],
              autoFifo: true,
            };
          }),
        });
        setSessionAfterVehicleLoad(
          chatJid,
          {
            ...applied,
            transportId: applied.transportId || session.transportId,
            dispatchId: applied.dispatchId || session.dispatchId || "",
          },
          session.transportId
        );
        await replyChat(msg, applied.reply);
        await afterLoadChatReplies(msg, applied);
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      return { handled: true, reason: "slip_choice_fill" };
    }
    const listed = await listDispatchActiveSowings({
      transportId: session.transportId,
    });
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: listed.transportId || session.transportId,
      dispatchId: listed.dispatchId || session.dispatchId || "",
      candidates: listed.candidates || [],
    });
    await replyChat(msg, listed.reply);
    return { handled: true, reason: "slip_choice_change" };
  }

  if (session.type === "hardening_slip_variety_pick") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    const row = index ? (session.varieties || [])[index - 1] : null;
    if (!row) {
      await replyChat(msg, formatVarietyChangeAsk(session.transportId, session.varieties || []));
      return { handled: true, reason: "slip_variety_need_number" };
    }
    const listed = await listDispatchActiveSowings({
      transportId: session.transportId,
      plant: row.plant || "",
      variety: row.variety || "",
    });
    setSession(chatJid, {
      type: "hardening_sowing_menu",
      transportId: listed.transportId || session.transportId,
      dispatchId: listed.dispatchId || session.dispatchId || "",
      candidates: listed.candidates || [],
    });
    await replyChat(msg, listed.reply);
    return { handled: true, reason: "slip_variety_picked" };
  }

  if (session.type === "hardening_plant_row_pick") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    if (!index || index < 1) {
      await replyChat(msg, "Reply with the order number (e.g. 1)");
      return { handled: true, reason: "plant_row_pick_need_number" };
    }
    const cand = (session.candidates || [])[index - 1];
    if (!cand) {
      await replyChat(msg, "❌ Invalid number");
      return { handled: true, reason: "plant_row_pick_invalid" };
    }
    const pending = session.pendingLine || {};
    try {
      const applied = await applyCrateFollowLoad({
        transportId: session.transportId,
        lines: [
          {
            ...pending,
            plant: cand.plantName || pending.plant || "",
            variety: cand.subtypeName || pending.variety || "",
            qty: pending.qty || cand.remaining || 0,
          },
        ],
      });
      setSession(chatJid, {
        type: "hardening_crate_follow",
        transportId: session.transportId,
        dispatchId: session.dispatchId || "",
      });
      await replyChat(msg, applied.reply);
      await afterLoadChatReplies(msg, applied);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "plant_row_picked" };
  }

  if (session.type === "hardening_batch_prefix_pick") {
    const prefix =
      session.pendingLine?.batchNumber ||
      String(session.choices?.[0]?.batchNumber || "")
        .trim()
        .split(/[\s_-]/)[0] ||
      "SB";
    const choice = resolveBatchPrefixPick(text, session.choices || [], prefix);
    if (!choice) {
      await replyChat(
        msg,
        session.stockMiss
          ? formatAvailableBatchPickReply({
              shed: session.pendingLine?.shed || "",
              batchNumber: session.pendingLine?.batchNumber || "",
              choices: session.choices || [],
            })
          : formatBatchPrefixPickReply({
              shed: session.pendingLine?.shed || "",
              prefix: isBareBatchPrefix(prefix) ? prefix : String(prefix).split(/[\s_-]/)[0] || "SB",
              qty: session.pendingLine?.qty || 0,
              choices: session.choices || [],
            })
      );
      return { handled: true, reason: "batch_prefix_need_pick" };
    }
    const pending = { ...(session.pendingLine || {}), batchNumber: choice.batchNumber };
    if (session.autoMatch || !session.transportId) {
      clearSession(chatJid);
      const pendingLines = Array.isArray(session.pendingLines) && session.pendingLines.length
        ? session.pendingLines.map((row) => ({ ...row }))
        : [pending];
      const pickIndex = Number.isInteger(session.pickIndex) ? session.pickIndex : 0;
      pendingLines[pickIndex] = { ...(pendingLines[pickIndex] || pending), batchNumber: choice.batchNumber };
      const rematch = await handleAutoMatchBatchQtyMessage(
        msg,
        batchLinesMessage(pendingLines),
        ""
      );
      if (rematch?.handled) return rematch;
      await replyChat(msg, `❌ ${pending.batchNumber} साठी डिस्पॅच सापडला नाही`);
      return { handled: true, reason: "batch_prefix_auto_miss" };
    }
    try {
      const applied = await applyCrateFollowLoad({
        transportId: session.transportId,
        lines: [pending],
      });
      setSessionAfterVehicleLoad(chatJid, applied, session.transportId);
      await replyChat(msg, applied.reply);
      await afterLoadChatReplies(msg, applied);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "batch_prefix_picked" };
  }

  if (session.type === "hardening_gap_add_pick") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    if (!index || index < 1) {
      await replyChat(msg, "बॅच नंबर पाठवा (उदा. 1)");
      return { handled: true, reason: "gap_add_need_number" };
    }
    const choice = (session.choices || [])[index - 1];
    if (!choice) {
      await replyChat(msg, "❌ चुकीचा नंबर");
      return { handled: true, reason: "gap_add_bad_number" };
    }
    try {
      const loaded = await loadGapBatchChoice({
        transportId: session.transportId,
        choice,
        qty: session.qty,
        row: session.row || {},
      });
      if (loaded.plantRowPick) {
        setSession(chatJid, {
          type: "hardening_plant_row_pick",
          transportId: loaded.transportId || session.transportId,
          dispatchId: loaded.dispatchId || session.dispatchId || "",
          pendingLine: loaded.plantRowPick.pendingLine,
          candidates: loaded.plantRowPick.candidates || [],
        });
      } else {
        setSession(chatJid, {
          type: "hardening_loaded_menu",
          transportId: loaded.transportId || session.transportId,
          dispatchId: loaded.dispatchId || session.dispatchId || "",
        });
      }
      await replyChat(msg, loaded.reply);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "gap_add_picked" };
  }

  if (session.type === "hardening_gap_batch_pick") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    if (!index || index < 1) {
      await replyChat(msg, "बॅच नंबर पाठवा (उदा. 1)");
      return { handled: true, reason: "gap_batch_need_number" };
    }
    const choice = (session.choices || [])[index - 1];
    if (!choice) {
      await replyChat(msg, "❌ चुकीचा नंबर");
      return { handled: true, reason: "gap_batch_bad_number" };
    }
    try {
      const unloaded = await unloadGapBatchChoice({
        transportId: session.transportId,
        choice,
        qty: session.qty,
      });
      setSession(chatJid, {
        type: "hardening_loaded_menu",
        transportId: unloaded.transportId || session.transportId,
        dispatchId: unloaded.dispatchId || session.dispatchId || "",
      });
      await replyChat(msg, unloaded.reply);
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
    }
    return { handled: true, reason: "gap_batch_picked" };
  }

  if (session.type === "hardening_ack_edit_pick") {
    const pick = parseSowingPickReply(text);
    const index = pick?.mode === "single" ? pick.index : null;
    if (!index || index < 1) {
      await replyChat(msg, "Reply with the line number (e.g. 1)");
      return { handled: true, reason: "ack_edit_need_line" };
    }
    const edit = { ...(session.pendingEdit || {}), lineIndex: index };
    return handleAckEdit(msg, session, edit, { fromPick: true });
  }

  if (session.type === "hardening_loaded_menu" || session.type === "hardening_loaded_reduce") {
    const loaded = await handleLoadedMenuText(msg, session, text);
    if (loaded?.handled) return loaded;
    // Full vehicle menu: a new shed/batch/qty line is for another TID — drop this session
    // so the no-D auto-match can search open dispatches.
    const parsedLoad = parseCrateFollowMessage(text);
    if (parsedLoad?.kind === "load") {
      clearSession(chatJid);
      return { handled: false, reason: "loaded_menu_release_for_search" };
    }
  }

  if (session.type === "hardening_crate_follow" || session.type === "hardening_sowing_menu") {
    const followed = await handleCrateFollowText(msg, session, text);
    if (followed?.handled) return followed;
  }

  if (session.type === "hardening_sow_pick" || session.type === "hardening_return_pick") {
    const pick = parseSowingPickReply(text);
    if (!pick) return { handled: false };

    const cands = session.candidates || [];
    const dispatchDoc = await findDispatchActiveByIdOrTransport(session.dispatchId || session.transportId);
    if (!dispatchDoc) {
      await replyChat(msg, "❌ Transport not found anymore");
      clearSession(chatJid);
      return { handled: true };
    }

    try {
      if (session.type === "hardening_return_pick") {
        const chosen = [];
        if (pick.mode === "single") {
          const c = cands[pick.index - 1];
          if (!c) {
            await replyChat(msg, "❌ Invalid number");
            return { handled: true };
          }
          chosen.push({ ...c, qty: session.line.qty });
        } else if (pick.mode === "multi") {
          for (const p of pick.picks) {
            const c = cands[p.index - 1];
            if (c) chosen.push({ ...c, qty: p.qty });
          }
        }
        for (const c of chosen) {
          const returned = await returnPlantsFromVehicle({
            dispatchId: dispatchDoc._id,
            batchId: c.batchId,
            sourceOutwardId: c.secondaryOutwardId,
            orderId: c.orderId || undefined,
            pollyhouse: session.line.shed,
            quantity: c.qty,
            reason: "WhatsApp return pick",
            source: "APP",
          });
          const toSowing = Boolean(returned?.sowBucket) || Boolean(returned?.slotRestore);
          await recordAppliedReturnNotices(
            [
              {
                qty: c.qty,
                plant: session.line?.plant || "",
                variety: session.line?.variety || "",
                orderId: c.orderId || returned?.orderId || null,
                restoredTo: toSowing ? "sowing" : "shed",
              },
            ],
            {
              transportId: session.transportId || "",
              dispatchId: dispatchDoc._id,
              rawMessage: text,
            }
          );
        }
        await replyChat(
          msg,
          [
            "✅ Return done",
            `TID: ${session.transportId}`,
            ...chosen.map((c) => `• ${session.line.shed} — ${c.label} — ${fmt(c.qty)} वापस`),
            "Stock + shed updated.",
          ].join("\n")
        );
      } else {
        // load sow pick
        const picks = [];
        if (pick.mode === "single") {
          const c = cands[pick.index - 1];
          if (!c) {
            await replyChat(msg, "❌ Invalid number");
            return { handled: true };
          }
          const qty = Math.min(session.line.qty, Number(c.availablePlants) || session.line.qty);
          picks.push({ ...c, qty });
        } else if (pick.mode === "multi") {
          for (const p of pick.picks) {
            const c = cands[p.index - 1];
            if (c) picks.push({ ...c, qty: p.qty });
          }
        } else if (pick.mode === "all") {
          let left = session.line.qty;
          for (const c of cands) {
            if (left < 1) break;
            const take = Math.min(left, Number(c.availablePlants) || 0);
            if (take > 0) {
              picks.push({ ...c, qty: take });
              left -= take;
            }
          }
        }
        if (!picks.length) {
          await replyChat(msg, "❌ Could not build picks");
          return { handled: true };
        }
        const applied = await applyLoadLinePicks({
          dispatchDoc,
          plantRowIndex: session.plantRowIndex,
          picks,
          line: session.line,
          orderId: session.orderId,
        });
        await replyChat(
          msg,
          [
            "✅ Load done",
            `TID: ${session.transportId}`,
            ...applied.applied.map(
              (a) =>
                `• ${session.line.shed} — ${session.line.plant} ${session.line.variety || ""} — ${fmt(a.plants)}`
            ),
            "Stock minus + outward updated.",
          ].join("\n")
        );

        const needing = await findSowingsNeedingClose(applied.touchedBatchIds || []);
        if (needing.length) {
          const sow = needing[0];
          await replyChat(
            msg,
            [
              `Hi — ${sow.label}`,
              `या sowing मध्ये किती रोपे उपलब्ध आहेत?`,
              `(0 = संपले / जुने)`,
              `System shows ~${fmt(sow.expected)} left.`,
            ].join("\n")
          );
          setSession(chatJid, {
            type: "hardening_sow_close",
            entryId: sow.entryId,
            expected: sow.expected,
            label: sow.label,
            rest: needing.slice(1),
            transportId: session.transportId,
          });
          return { handled: true };
        }
      }

      // Next queued ask
      const queue = session.queue || [];
      if (queue.length) {
        const next = queue[0];
        setSession(chatJid, { ...next, queue: queue.slice(1) });
        await replyChat(msg, next.askText);
      } else {
        clearSession(chatJid);
      }
      return { handled: true };
    } catch (err) {
      await replyChat(msg, `❌ ${err?.message || err}`);
      return { handled: true };
    }
  }

  if (session.type === "hardening_sow_close") {
    const n = Number(String(text).replace(/[^\d]/g, ""));
    if (!Number.isFinite(n) || String(text).trim() === "") {
      await replyChat(msg, "Reply with a number (0 = finish / old).");
      return { handled: true };
    }
    if (n === 0) {
      try {
        await closeSowingFromWhatsapp(session.entryId, 0);
        await replyChat(msg, `✅ Sowing marked old / finished.\n${session.label || ""}`);
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      await advanceSowCloseQueue(msg, session);
      return { handled: true };
    }
    setSession(chatJid, {
      type: "hardening_sow_close_confirm",
      entryId: session.entryId,
      plantsLeft: n,
      label: session.label,
      rest: session.rest || [],
      transportId: session.transportId,
    });
    await replyChat(
      msg,
      `${fmt(n)} रोपे Fresh मध्ये ठेवून sowing बंद करायची?\nहोय / नाही`
    );
    return { handled: true };
  }

  if (session.type === "hardening_sow_close_confirm") {
    const low = text.toLowerCase();
    if (/^(होय|yes|y|ha|ह्?ो)$/i.test(low) || low === "होय") {
      try {
        await closeSowingFromWhatsapp(session.entryId, session.plantsLeft);
        await replyChat(
          msg,
          `✅ ${fmt(session.plantsLeft)} → Fresh, sowing closed.\n${session.label || ""}`
        );
      } catch (err) {
        await replyChat(msg, `❌ ${err?.message || err}`);
      }
      await advanceSowCloseQueue(msg, session);
      return { handled: true };
    }
    if (/^(नाही|no|n)$/i.test(low)) {
      await replyChat(msg, "ठीक — sowing unchanged.");
      await advanceSowCloseQueue(msg, session);
      return { handled: true };
    }
    await replyChat(msg, "होय / नाही?");
    return { handled: true };
  }

  return { handled: false };
}

async function advanceSowCloseQueue(msg, session) {
  const chatJid = sessionKeyOf(msg);
  const rest = session.rest || [];
  if (!rest.length) {
    clearSession(chatJid);
    return;
  }
  const sow = rest[0];
  await replyChat(
    msg,
    [
      `Hi — ${sow.label}`,
      `या sowing मध्ये किती रोपे उपलब्ध आहेत?`,
      `(0 = संपले / जुने)`,
      `System shows ~${fmt(sow.expected)} left.`,
    ].join("\n")
  );
  setSession(chatJid, {
    type: "hardening_sow_close",
    entryId: sow.entryId,
    expected: sow.expected,
    label: sow.label,
    rest: rest.slice(1),
    transportId: session.transportId,
  });
}

async function handleAckEdit(msg, ack, edit, opts = {}) {
  const chatJid = sessionKeyOf(msg);
  const transportId = ack.transportId;
  try {
    const { dispatchDoc, lines } = await listLoadedForTransport(transportId);
    if (!dispatchDoc) {
      await replyChat(msg, `❌ Transport ${transportId} not found`);
      return { handled: true };
    }

    if (edit.action === "cancel") {
      if (!lines.length) {
        await replyChat(msg, "Nothing loaded to cancel.");
        return { handled: true };
      }
      for (const line of lines) {
        await unloadForEdit({
          dispatchId: dispatchDoc._id,
          secondaryOutwardId: line.secondaryOutwardId,
          batchId: line.batchId,
          plants: line.plants,
        });
      }
      await replyChat(msg, `✅ Cancelled / unloaded WA lines for TID ${transportId}`);
      clearSession(chatJid);
      return { handled: true };
    }

    if (!lines.length) {
      await replyChat(msg, "No loaded lines to edit.");
      return { handled: true };
    }

    let target = null;
    if (edit.lineIndex != null) {
      target = lines[Number(edit.lineIndex) - 1] || null;
      if (!target) {
        await replyChat(msg, `❌ No line ${edit.lineIndex}`);
        return { handled: true };
      }
    } else if (lines.length === 1) {
      target = lines[0];
    } else if (edit.hint) {
      const hint = String(edit.hint || "").toLowerCase();
      const digits = hint.replace(/\D/g, "");
      const hit = lines.find(
        (l) =>
          (digits && String(l.sowingDate || "").replace(/\D/g, "").includes(digits.slice(0, 4))) ||
          String(l.batchNumber || "")
            .toLowerCase()
            .includes(hint) ||
          String(l.pollyhouse || "")
            .toLowerCase()
            .includes(hint) ||
          String(l.subtypeName || l.plantName || "")
            .toLowerCase()
            .includes(hint)
      );
      if (hit) target = hit;
    }

    if (!target) {
      setSession(chatJid, {
        type: "hardening_ack_edit_pick",
        transportId,
        dispatchId: String(dispatchDoc._id),
        pendingEdit: { action: edit.action, qty: edit.qty, hint: edit.hint || "" },
        lines,
      });
      await replyChat(
        msg,
        [
          "⏳ Which loaded line?",
          ...lines.map(
            (l, i) =>
              `${i + 1}) ${l.pollyhouse || ""} ${l.sowingDate || l.batchNumber || l.secondaryOutwardId} — ${fmt(l.plants)}`
          ),
          "Reply with line number (e.g. 1)",
        ].join("\n")
      );
      return { handled: true, reason: "ambiguous_edit" };
    }

    if (edit.action === "reduce") {
      const qty = Math.min(Math.floor(Number(edit.qty) || 0), target.plants);
      if (qty < 1) {
        await replyChat(msg, "❌ Enter how many to reduce");
        return { handled: true };
      }
      await unloadForEdit({
        dispatchId: dispatchDoc._id,
        secondaryOutwardId: target.secondaryOutwardId,
        batchId: target.batchId,
        plants: qty,
      });
      setSession(chatJid, {
        type: "hardening_last_ack",
        transportId,
        dispatchId: String(dispatchDoc._id),
        kind: "load",
      });
      await replyChat(msg, `✅ ${fmt(qty)} कमी — TID ${transportId}`);
      return { handled: true, reason: opts.fromPick ? "ack_edit_reduce_picked" : "ack_edit_reduce" };
    }

    if (edit.action === "increase") {
      const qty = Math.floor(Number(edit.qty) || 0);
      if (qty < 1) {
        await replyChat(msg, "❌ Enter how many to add");
        return { handled: true };
      }
      const loadLine = {
        plant: target.plantName || "",
        variety: target.subtypeName || "",
        batchNumber: target.batchNumber || "",
        qty,
        picks: target.sowingDate
          ? [{ kind: "date", dateIso: target.sowingDate, qty }]
          : [],
        shed: target.pollyhouse || "",
        nameHint: "",
        raw: `edit +${qty}`,
      };
      if (!loadLine.batchNumber && !loadLine.picks.length) {
        await replyChat(
          msg,
          `TID ${transportId}\n❌ Cannot auto-add — reply with shed/batch or sowing line`
        );
        setSession(chatJid, {
          type: "hardening_crate_follow",
          transportId,
          dispatchId: String(dispatchDoc._id),
        });
        return { handled: true, reason: "ack_edit_increase_manual" };
      }
      const applied = await applyCrateFollowLoad({
        transportId,
        lines: [loadLine],
      });
      setSession(chatJid, {
        type: "hardening_last_ack",
        transportId,
        dispatchId: String(dispatchDoc._id),
        kind: "load",
      });
      await replyChat(msg, `✅ ${fmt(qty)} वाजा — TID ${transportId}\n${applied.reply || ""}`.trim());
      return { handled: true, reason: opts.fromPick ? "ack_edit_increase_picked" : "ack_edit_increase" };
    }
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
    return { handled: true };
  }
  return { handled: false };
}

function coercePhotoBuffer(media) {
  if (!media) return null;
  if (Buffer.isBuffer(media)) return media;
  if (Buffer.isBuffer(media.buffer)) return media.buffer;
  if (media.buffer instanceof Uint8Array) return Buffer.from(media.buffer);
  if (media.data && typeof media.data === "string") {
    try {
      return Buffer.from(media.data, "base64");
    } catch {
      return null;
    }
  }
  return null;
}

async function recordBigReturnNotices(result, rawMessage) {
  if (!result?.anyApplied || result.kind !== "return") return;
  await recordAppliedReturnNotices(result.appliedLines || result.applied || [], {
    transportId: result.transportId || "",
    dispatchId: result.dispatchId || null,
    rawMessage,
  });
}

function isMongoId(id) {
  return /^[a-f\d]{24}$/i.test(String(id || ""));
}

function formatReturnChallanPick(line, hits) {
  const crop = [line?.plant, line?.variety].filter(Boolean).join(" ");
  const lines = [`${crop || "रोपे"} — ${fmt(line?.qty || 0)} वापस`, "कोणता चलन?", ""];
  (hits || []).forEach((hit, index) => {
    const who = [hit.driverName, hit.vehicleNumber].filter(Boolean).join(" · ");
    lines.push(
      `${index + 1}) चलन ${hit.challanId}${who ? ` — ${who}` : ""} — TID ${hit.transportId}`
    );
  });
  lines.push("");
  lines.push(hits.length <= 2 ? "1 किंवा 2" : hits.map((_, index) => String(index + 1)).join(" "));
  return lines.join("\n");
}

/** Transport id first, then order id → that order's dispatch. */
async function resolveDispatchFromChallanId(id) {
  const want = String(id || "").trim();
  if (!want) return null;
  let doc = await findDispatchActiveByIdOrTransport(want);
  if (doc?.transportId) return { doc, challanId: want };
  if (!/^\d+$/.test(want)) return null;
  const Order = (await import("../../models/order.model.js")).default;
  const Dispatch = (await import("../../models/dispatch.model.js")).default;
  const ord = await Order.findOne({
    $or: [{ orderId: Number(want) }, { orderId: String(want) }],
  })
    .select("_id")
    .lean();
  if (!ord?._id) return null;
  const linked = await Dispatch.findOne({
    isDeleted: { $ne: true },
    "orderDispatchDetails.orderId": ord._id,
  })
    .sort({ createdAt: -1 })
    .select("transportId")
    .lean();
  if (!linked?.transportId) return null;
  doc = await findDispatchActiveByIdOrTransport(linked.transportId);
  if (!doc?.transportId) return null;
  return { doc, challanId: want };
}

/** True when this vehicle still has the spoken crop loaded (unnamed lines stay possible). */
async function dispatchCoversReturn(dispatchDoc, line) {
  if (!dispatchDoc?._id) return false;
  const need = Math.max(0, Math.floor(Number(line?.qty) || 0));
  if (need < 1) return false;
  try {
    const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
    for (const loaded of lines || []) {
      if ((Number(loaded.plants) || 0) < need) continue;
      let plantName = "";
      let subtypeName = "";
      if (isMongoId(loaded.sowingBatchId)) {
        const entry = await SowingEntry.findOne({ sourceBatchId: loaded.sowingBatchId })
          .select("plantName subtypeName")
          .lean();
        plantName = entry?.plantName || "";
        subtypeName = entry?.subtypeName || "";
      }
      if (!plantName && !subtypeName) return true;
      const blob = `${plantName} ${subtypeName}`;
      const plantOk =
        !line.plant || namesLooseMatch(plantName, line.plant) || namesLooseMatch(blob, line.plant);
      const varietyOk =
        !line.variety ||
        varietyLooseMatch(subtypeName, line.variety) ||
        varietyLooseMatch(blob, line.variety);
      if (plantOk && varietyOk) return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function finishParsedReturn(msg, parsed, text) {
  const chatJid = chatKeyOf(msg);
  const sessionKey = sessionKeyOf(msg);
  if (parsed?.transportId && !parsed.challanResolved) {
    const resolved = await resolveDispatchFromChallanId(parsed.transportId);
    if (resolved?.doc?.transportId) parsed.transportId = String(resolved.doc.transportId);
  }

  const result = await processHardeningParsed({
    parsed,
    chatJid,
    senderPhone: "",
    whatsappMessageId: String(msg.id?._serialized || msg.id?.id || msg.id || "").trim(),
  });
  await replyChat(msg, result.reply);
  await recordBigReturnNotices(result, text);
  if (result.sessions?.length) {
    const first = result.sessions[0];
    setSession(sessionKey, { ...first, queue: result.sessions.slice(1) });
    return { handled: true, reason: "short_return_pick", transportId: result.transportId };
  }
  if (result.anyApplied) {
    setSession(sessionKey, {
      type: "hardening_last_ack",
      transportId: result.transportId,
      dispatchId: result.dispatchId,
      kind: "return",
    });
  }
  return {
    handled: true,
    reason: result.anyApplied ? "short_return_ok" : "short_return_fail",
    transportId: result.transportId,
  };
}

async function handleSpokenReturn(msg, spoken, text) {
  const chatJid = sessionKeyOf(msg);
  const line = spoken.lines[0];
  const resolved = [];
  const seen = new Set();
  for (const id of spoken.transportIds || []) {
    const found = await resolveDispatchFromChallanId(id);
    if (!found?.doc?.transportId) continue;
    const key = String(found.doc.transportId);
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(found);
  }

  let chosen = null;
  if (resolved.length === 1) chosen = resolved[0];
  else if (resolved.length > 1) {
    const covered = [];
    for (const row of resolved) {
      if (await dispatchCoversReturn(row.doc, line)) covered.push(row);
    }
    const pool = covered.length ? covered : resolved;
    if (pool.length === 1) chosen = pool[0];
    else {
      const candidates = pool.map((row) => ({
        transportId: String(row.doc.transportId),
        dispatchId: String(row.doc._id || ""),
        challanId: row.challanId,
        driverName: row.doc.driverName || "",
        vehicleNumber: row.doc.vehicleNumber || row.doc.vehicleName || "",
      }));
      setSession(chatJid, {
        type: "hardening_return_challan_pick",
        candidates,
        pendingLine: line,
        raw: spoken.raw || text,
      });
      await replyChat(msg, formatReturnChallanPick(line, candidates));
      return { handled: true, reason: "return_challan_pick" };
    }
  }

  if (!chosen && spoken.person) {
    const byName = await findDispatchByDriverNameHint(spoken.person);
    if (byName?.transportId) chosen = { doc: byName, challanId: "" };
  }
  if (!chosen) {
    const byCrop = await findDispatchByReturnCropQty({
      plant: line.plant,
      variety: line.variety,
      qty: line.qty,
    });
    if (byCrop?.transportId) chosen = { doc: byCrop, challanId: "" };
  }
  if (!chosen?.doc?.transportId) {
    const ids = (spoken.transportIds || []).join("/");
    const label = ids ? `चलन ${ids}` : spoken.person || "डिस्पॅच";
    const who = ids && spoken.person ? ` · ${spoken.person}` : "";
    await replyChat(msg, `❌ ${label} सापडला नाही${who}`);
    return { handled: true, reason: "spoken_return_not_found" };
  }

  return finishParsedReturn(
    msg,
    {
      kind: "return",
      transportId: String(chosen.doc.transportId),
      lines: [{ ...line, challanLabel: chosen.challanId || "" }],
      raw: spoken.raw || text,
      challanResolved: true,
    },
    text
  );
}

/**
 * return 1479 प्रचंड 2000
 * देवगिरी 180 केळी रोपे वापस तनय गाडी चलन नंबर -4020/4021
 * आनंदा राठोड 2000 रोपे टरबुज प्रचंड
 */
async function handleShortOrDriverReturn(msg, text, { isReturnGroup }) {
  let parsed = parseShortReturnCommand(text);

  if (!parsed && isReturnGroup) {
    const spoken = parseSpokenReturnMessage(text);
    if (spoken) return handleSpokenReturn(msg, spoken, text);
  }

  if (!parsed) {
    const driverLine = parseDriverReturnLine(text);
    if (!driverLine) return { handled: false };
    if (!isReturnGroup && !/वापस|return|रिटर्न/i.test(text)) {
      // Driver-style only auto-handled in the rope-return group
      return { handled: false };
    }
    let dispatch = await findDispatchByDriverNameHint(driverLine.driverHint);
    if (!dispatch?.transportId) {
      dispatch = await findDispatchByReturnCropQty({
        plant: driverLine.plant,
        variety: driverLine.variety,
        qty: driverLine.qty,
      });
    }
    if (!dispatch?.transportId) {
      await replyChat(
        msg,
        `❌ Driver / vehicle not found: ${driverLine.driverHint}\nUse: return 1479 प्रचंड 2000`
      );
      return { handled: true, reason: "driver_return_not_found" };
    }
    parsed = {
      kind: "return",
      transportId: dispatch.transportId,
      lines: [
        {
          rawLine: driverLine.raw,
          shed: "",
          qty: driverLine.qty,
          plant: driverLine.plant,
          variety: driverLine.variety,
          dateIso: null,
          nameHint: "",
          batchNumber: "",
        },
      ],
      raw: driverLine.raw,
    };
  }

  return finishParsedReturn(msg, parsed, text);
}

/**
 * Without D: कोंढाणा मिक्स 200 → find open TID where remaining/need is 200, then load.
 */
async function handleAutoMatchBatchQtyMessage(msg, text, senderPhone) {
  const chatJid = sessionKeyOf(msg);
  const body = String(text || inboundMessageText(msg) || "").trim();
  if (!body) return { handled: false };

  const parsed = parseCrateFollowMessage(body);
  if (!parsed || parsed.kind !== "load" || !parsed.lines?.length) return { handled: false };

  const batchLines = parsed.lines.filter(
    (l) => l?.batchNumber && (Number(l.qty) || 0) > 0 && !l.plant
  ).map((row) => ({ ...row }));
  const batchLine = batchLines[0] || null;
  const sowingLines = !batchLine
    ? parsed.lines.filter((l) => {
        if (!l?.picks?.length || (!l.variety && !l.plant)) return false;
        const sum = l.picks.reduce((s, p) => s + (Number(p.qty) || 0), 0);
        return sum > 0;
      })
    : [];
  const sowingLine = sowingLines[0] || null;
  let line = batchLine || sowingLine;
  if (!line) return { handled: false };

  /** After TID match, load every variety line from the message — not only the first. */
  const loadLinesForHit = (hit) => {
    if (batchLine) {
      return batchLines.map((row, index) => ({
        ...row,
        plant: index === 0 ? hit.plantName || row.plant || "" : row.plant || "",
        variety: index === 0 ? hit.subtypeName || row.variety || "" : row.variety || "",
        qty: row.picks?.length ? 0 : row.qty || (index === 0 ? hit.remaining || 0 : 0),
      }));
    }
    return sowingLines.map((row, index) => ({
      ...row,
      plant: index === 0 ? hit.plantName || row.plant || "" : row.plant || "",
      variety: index === 0 ? row.variety || hit.subtypeName || "" : row.variety || "",
      qty: row.picks?.length ? 0 : row.qty || 0,
    }));
  };

  let matched;
  let pickTitle = "";
  let totalQty = 0;

  // A multi-shed load is matched by the total. The first line qty is not a pending gap.
  let gapMatched =
    batchLines.length > 1
      ? { hits: [] }
      : await findDispatchesMatchingPendingGap({
          batchNumber: batchLine?.batchNumber || "",
          plant: line.plant || "",
          variety: line.variety || "",
          qty: batchLine ? line.qty : line.picks.reduce((sum, pick) => sum + (Number(pick.qty) || 0), 0),
        });
  /** kami/कमी → prefer unload gaps; वाढवा → prefer add; else add-first then minus-only. */
  const pickGapHits = (hits, prefer = line.gapDirection || "") => {
    if (!hits?.length) return [];
    if (prefer === "minus") {
      const minus = hits.filter((hit) => hit.direction === "minus");
      return minus.length ? minus : hits;
    }
    const adds = hits.filter((hit) => hit.direction !== "minus");
    if (prefer === "add") return adds.length ? adds : hits;
    return adds.length ? adds : hits;
  };

  if (batchLine) {
    totalQty = batchLines.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
    const resolvedPrefix = await resolveBarePrefixLines(msg, batchLines);
    if (resolvedPrefix) return resolvedPrefix;
    line = { ...batchLines[0] };
    pickTitle = [line.shed, line.batchNumber].filter(Boolean).join(" ") || line.batchNumber;
    if (batchLines.length === 1) {
      gapMatched = await findDispatchesMatchingPendingGap({
        batchNumber: line.batchNumber,
        plant: line.plant || "",
        variety: line.variety || "",
        qty: line.qty,
      });
    }
    if (batchLines.length === 1 && gapMatched?.hits?.length) {
      matched = { ...gapMatched, hits: pickGapHits(gapMatched.hits) };
    } else {
      // Validate batch + shed stock first so wrong batch/shed shows the exact error + available sheds list.
      try {
        await validateBatchLinesStock(batchLines);
      } catch (err) {
        const note = String(err?.message || err);
        const failedIndex = Number.isInteger(err?.lineIndex) ? err.lineIndex : 0;
        const row = batchLines[failedIndex] || batchLines[0];
        if (/No available shed stock|Batch not found/i.test(note)) {
          const offered = await offerShedBatchChoices(msg, row, batchLines, failedIndex);
          if (offered) return offered;
        }
        await replyChat(msg, `❌ ${note}`);
        return { handled: true, reason: "auto_match_batch_or_shed_invalid" };
      }
      // One banana row can hold every batch on the message. Match the full remaining first.
      if (batchLines.length > 1) {
        matched = await findDispatchesMatchingBatchQtyExact({
          batchNumber: line.batchNumber,
          qty: totalQty,
        });
      }
      if (!matched?.hits?.length) {
        matched = await findDispatchesMatchingBatchQtyExact({
          batchNumber: line.batchNumber,
          qty: line.qty,
        });
      }
    }
  } else {
    totalQty =
      line.picks.reduce((s, p) => s + (Number(p.qty) || 0), 0) ||
      Math.max(0, Math.floor(Number(line.qty) || 0));
    const dateIsos = [
      ...new Set(
        (line.picks || [])
          .filter((pick) => pick?.kind === "date" && pick.dateIso)
          .map((pick) => String(pick.dateIso).slice(0, 10))
      ),
    ];
    const dateLabel = dateIsos
      .map((iso) => `${Number(iso.slice(8))}/${Number(iso.slice(5, 7))}`)
      .join(" ");
    pickTitle = [line.plant, line.variety, dateLabel].filter(Boolean).join(" · ") || line.variety || "Variety";
    if (gapMatched?.hits?.length) {
      matched = { ...gapMatched, hits: pickGapHits(gapMatched.hits) };
    } else matched = await findDispatchesMatchingVarietyQtyExact({
      plant: line.plant || "",
      variety: line.variety || "",
      qty: totalQty,
      dateIsos,
    });
    if (matched.missingDate) {
      const session = getSession(sessionKeyOf(msg));
      let transportId =
        String(session?.transportId || "").trim() ||
        String(matched.hits?.[0]?.transportId || "").trim();
      if (!transportId) {
        const open = await findDispatchesMatchingVarietyQtyExact({
          plant: line.plant || "",
          variety: line.variety || "",
          qty: totalQty,
          dateIsos: [],
        });
        if (open?.hits?.length === 1) {
          transportId = String(open.hits[0].transportId || "").trim();
        }
      }
      const needLine = `❌ *${dateLabel || "sowing"}* सापडली नाही — खाली योग्य तारीख निवडा`;
      return openSowingPickMenu(msg, {
        transportId,
        plant: line.plant || "",
        variety: line.variety || "",
        needLine,
        expectedQty: totalQty,
      });
    }
  }
  if (!matched?.hits?.length && !(batchLine && batchLines.length > 1)) {
    matched = await findDispatchesMatchingPendingGap({
      batchNumber: batchLine?.batchNumber || "",
      plant: line.plant || "",
      variety: line.variety || "",
      qty: totalQty,
    });
  }
  if (matched?.hits?.length) {
    matched = { ...matched, hits: pickGapHits(matched.hits) };
  }
  if (!matched.ok || !matched.hits?.length) return { handled: false };

  if (matched.hits.length > 1) {
    setSession(chatJid, {
      type: "hardening_dispatch_qty_pick",
      transportId: matched.hits[0].transportId,
      dispatchId: matched.hits[0].dispatchId || "",
      pendingLine: { ...line },
      pendingLines: batchLine ? batchLines.map((row) => ({ ...row })) : sowingLines.map((row) => ({ ...row })),
      candidates: matched.hits,
    });
    await replyChat(
      msg,
      formatDispatchQtyPickList(pickTitle, line.shed || "", totalQty, matched.hits)
    );
    return { handled: true, reason: "dispatch_qty_pick" };
  }

  const hit = matched.hits[0];
  try {
    const applied = await applyCrateFollowLoad({
      transportId: hit.transportId,
      lines: loadLinesForHit(hit),
    });
    let reply = applied.reply;
    if (msg.type === "image" && String(reply).includes("✅")) {
      try {
        const media = typeof msg.downloadMedia === "function" ? await msg.downloadMedia() : null;
        const saved = await saveDispatchLoadPhoto({
          transportId: hit.transportId,
          buffer: coercePhotoBuffer(media),
        });
        reply = saved.saved ? withPhotoSaved(reply) : `${reply}\n${saved.reply}`;
      } catch (err) {
        reply = `${reply}\n❌ Photo not saved. ${err?.message || err}`;
      }
    }
    setSessionAfterVehicleLoad(chatJid, {
      ...applied,
      transportId: applied.transportId || hit.transportId,
      dispatchId: applied.dispatchId || hit.dispatchId || "",
    }, hit.transportId);
    await replyChat(msg, reply);
    await afterLoadChatReplies(msg, { ...applied, reply });
    return {
      handled: true,
      reason: "auto_match_batch_qty",
      transportId: hit.transportId,
      senderPhone,
    };
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
    return { handled: true, reason: "auto_match_batch_qty_error" };
  }
}

async function handleUnlinkedShedLoadMessage(msg, text, senderPhone) {
  const chatJid = chatKeyOf(msg);
  const body = inboundMessageText(msg) || String(text || "").trim();
  if (!body && msg.type !== "image") return { handled: false };

  const parsed = body ? parseCrateFollowMessage(body) : null;
  if (!parsed || parsed.kind !== "load" || !parsed.lines?.length) {
    return { handled: false };
  }

  try {
    let photoBuffer = null;
    if (msg.type === "image" && typeof msg.downloadMedia === "function") {
      const media = await msg.downloadMedia();
      photoBuffer = coercePhotoBuffer(media);
    }
    const saved = [];
    for (const line of parsed.lines) {
      const doc = await createUnlinkedShedLoadFromWhatsapp({
        line,
        rawMessage: body,
        chatJid,
        senderPhone: senderPhone || "",
        whatsappMessageId: String(msg.id?._serialized || msg.id?.id || msg.id || "").trim(),
        photoBuffer,
      });
      saved.push(doc);
      photoBuffer = null; // attach photo only to first line
    }
    await replyChat(msg, formatUnlinkedShedLoadSaveReply(saved, { fallbackText: body }));
    const firstSaved = saved[0];
    return {
      handled: true,
      reason: "unlinked_shed_load",
      id: firstSaved?._id ? String(firstSaved._id) : "",
    };
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
    return { handled: true, reason: "unlinked_shed_load_error" };
  }
}

// Fix mistaken import — apply file doesn't export returnPlantsFromVehicleViaPick
export { isRopeReturnGroup, hardeningWhitelist };
