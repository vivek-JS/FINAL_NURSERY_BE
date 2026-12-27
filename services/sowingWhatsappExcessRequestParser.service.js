/**
 * Compact WhatsApp excess-sowing request lines.
 * Lead is required: "excess 23/12/26 W-46 15000"
 * Same date, several varieties: "excess 28/12/26 W-46 30000, Vikram 77 30000"
 * Cancel: "cancel sowing 23-12-2026 w46"
 * Dashed sowing-completion slips stay on the existing pending-approval parser.
 */

import { devanagariToAsciiDigits } from "../utility/devanagariNumerals.js";
import { looksLikeWorkOfMessage } from "./workOfWhatsappSlipParser.service.js";
import {
  isPapayaSowingQtyVarietyLine,
  mapPapayaVarietyLabel,
  parseSowDate,
  resolvePlantAndSubtype,
} from "./sowingWhatsappSlipParser.service.js";

const EXCESS_LEAD_RE =
  /^\s*(?:excess(?:\s+sowing)?|एक्सेस(?:\s*सो(?:विं|ईं|इं)ग)?)\s*[:\-–—]?\s*/i;
const CANCEL_SOW_LEAD_RE =
  /^\s*(?:cancel\s+sow(?:ing|in|ings)?|रद्द(?:\s*सो(?:विं|ईं|इं)ग)?)\s*[:\-–—]?\s*/i;
const CANCEL_DATE_LEAD_RE = /^\s*cancel\s*[:\-–—]?\s*/i;
const PENDING_FOLLOWUP_RE = /pending sowings|आतापर्यंतच्या pending/i;
const LEADING_DATE_RE =
  /^\s*(?:दिनांक|दिनाक|date)?\s*[:\-–—]?\s*\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}\b/i;
const DATE_STRIP_RE =
  /(?:दिनांक|दिनाक|date)?\s*[:\-–—]?\s*\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}/i;
const VARIETY_QTY_RE = /^(.+?)\s+(\d[\d,]*)\s*$/;
const DASHED_QTY_RE = /^.+\s*[-–—]\s*\d[\d,]*\s*$/;
const NUMBERED_ITEM_RE = /^\s*\d+\s*[).:\-]\s*\S/;
const COMPLETION_RE =
  /(?:सोविंग|सोईंग|सोइंग|सॉइंग|\bsowing\b|पेरणी|लेड[ीि][जज़]\u093C?|gents|स्टार्ट\s*(?:टाइम|टाईम)|स्ट[ॉा][ॅ]?प\s*(?:टाइम|टाईम)|पाकिट|पाकीट|\bpkt\b|आज\s*टोटल)/i;
const KOMB_RE = /(?:^|\s)(?:komb\b|कोंब|कोम्ब)/i;

function asciiText(text) {
  return String(devanagariToAsciiDigits(String(text || "")) || "").trim();
}

function stripExcessLead(ascii) {
  return String(ascii || "").replace(EXCESS_LEAD_RE, "").trim();
}

function hasExcessLead(ascii) {
  return EXCESS_LEAD_RE.test(String(ascii || ""));
}

function looksLikeCompletionSlip(ascii) {
  if (COMPLETION_RE.test(ascii)) return true;
  const lines = ascii.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // "28.12.26 W-46 30000" starts with a date, not a numbered slip item.
  if (lines.some((line) => NUMBERED_ITEM_RE.test(line) && !LEADING_DATE_RE.test(line))) return true;
  if (lines.some((line) => DASHED_QTY_RE.test(line))) return true;
  if (lines.some((line) => isPapayaSowingQtyVarietyLine(line))) return true;
  return false;
}

function parseVarietyQtyChunk(chunk) {
  const trimmed = String(chunk || "").trim();
  if (!trimmed) return null;
  const match = trimmed.match(VARIETY_QTY_RE);
  if (!match) return null;
  const plants = Number(String(match[2] || "").replace(/,/g, ""));
  if (!Number.isFinite(plants) || plants <= 0) return null;
  const mapped = mapPapayaVarietyLabel(match[1].trim());
  if (!mapped.rawVariety) return null;
  return {
    rawCrop: mapped.rawCrop,
    rawVariety: mapped.rawVariety,
    plants,
    rawLine: trimmed,
  };
}

/**
 * Fast fingerprint for compact excess-request messages.
 * Requires the excess lead, a date, and at least one "variety qty" pair.
 */
export function looksLikeSowingExcessRequestMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 10) return false;
  if (looksLikeWorkOfMessage(raw)) return false;
  if (KOMB_RE.test(raw)) return false;
  const asciiRaw = asciiText(raw);
  if (!hasExcessLead(asciiRaw)) return false;
  const ascii = stripExcessLead(asciiRaw);
  if (!LEADING_DATE_RE.test(ascii)) return false;
  if (looksLikeCompletionSlip(ascii)) return false;
  return Boolean(parseSowingExcessRequest(raw)?.items?.length);
}

export function isPendingSowingFollowupQuote(quotedBody) {
  return PENDING_FOLLOWUP_RE.test(String(quotedBody || ""));
}

function quoteSowDate(quotedBody) {
  if (!isPendingSowingFollowupQuote(quotedBody)) return null;
  return parseSowDate(asciiText(quotedBody));
}

/**
 * Cancel a pending excess sowing.
 * "cancel sowing 12/12/26" / "cancel sowin 23-12-2026 w46"
 * A reply to the pending-sowings reminder may omit cancel: "23-12-2026 w46"
 * A reply may also be just "cancel" or "cancel W-46".
 */
export function parseSowingExcessCancel(text, { quotedBody = "" } = {}) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const ascii = asciiText(raw);
  const quotedPending = isPendingSowingFollowupQuote(quotedBody);
  const quotedDate = quoteSowDate(quotedBody);
  const sowLead = ascii.match(CANCEL_SOW_LEAD_RE);
  const dateLead = !sowLead && ascii.match(CANCEL_DATE_LEAD_RE);
  if (!sowLead && !dateLead && !quotedPending) return null;

  const rest = (sowLead || dateLead ? ascii.slice((sowLead || dateLead)[0].length) : ascii)
    .replace(/^(?:sowing|sowin|sowings)\s+/i, "")
    .trim();
  const dateInText = rest ? parseSowDate(rest) : null;
  const sowDate = dateInText || quotedDate || null;
  let rawVariety = "";
  if (dateInText) {
    rawVariety = rest.replace(DATE_STRIP_RE, " ").replace(/^[\s:\-–—]+/, "").trim();
  } else if (rest) {
    rawVariety = rest.replace(/^[\s:\-–—]+/, "").trim();
  }

  if (!sowDate) {
    if (sowLead || quotedPending) return { sowDate: null, rawVariety };
    return null;
  }
  if (!sowLead && !dateLead && !dateInText) return null;
  return { sowDate, rawVariety };
}

export function looksLikeSowingExcessCancelMessage(text, opts = {}) {
  return Boolean(parseSowingExcessCancel(text, opts)?.sowDate);
}

/**
 * Parse a compact excess-request message into sow date + variety/plant rows.
 * Returns null when the text is not this format.
 */
export function parseSowingExcessRequest(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  if (looksLikeWorkOfMessage(raw) || KOMB_RE.test(raw)) return null;

  const asciiRaw = asciiText(raw);
  if (!hasExcessLead(asciiRaw)) return null;
  const ascii = stripExcessLead(asciiRaw);
  if (!LEADING_DATE_RE.test(ascii) || looksLikeCompletionSlip(ascii)) return null;

  const sowDate = parseSowDate(ascii);
  if (!sowDate) return null;

  const rest = ascii.replace(DATE_STRIP_RE, " ").trim();
  if (!rest) return null;

  // Keep thousand separators (60,000) from splitting variety chunks.
  let withoutThousands = rest;
  for (let i = 0; i < 4; i += 1) {
    const next = withoutThousands.replace(/(\d),(\d{3})\b/g, "$1$2");
    if (next === withoutThousands) break;
    withoutThousands = next;
  }

  const chunks = withoutThousands
    .split(/[,，\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!chunks.length) return null;

  const items = [];
  for (const chunk of chunks) {
    const item = parseVarietyQtyChunk(chunk);
    if (!item) return null;
    items.push(item);
  }
  if (!items.length) return null;
  return { sowDate, items };
}

/**
 * Parse + resolve each variety against the PlantCms catalog.
 */
export function parseSowingExcessRequestWithCatalog(text, catalog = []) {
  const parsed = parseSowingExcessRequest(text);
  if (!parsed) return null;
  const items = parsed.items.map((item) => {
    const { plant, subtype } = resolvePlantAndSubtype(item.rawCrop, item.rawVariety, catalog);
    return {
      ...item,
      plantId: plant ? String(plant._id) : null,
      plantName: plant?.name || item.rawCrop,
      subtypeId: subtype ? String(subtype._id) : null,
      subtypeName: subtype?.name || item.rawVariety,
      plantReadyDays: Number(subtype?.plantReadyDays) || null,
    };
  });
  return { ...parsed, items };
}
