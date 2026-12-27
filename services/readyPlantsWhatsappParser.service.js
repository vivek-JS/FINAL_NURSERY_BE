/**
 * WhatsApp pending ready-plant lines (same save as Ready plants · pending receive).
 *   upcoming W-46 AN 7000 12/12
 *   upcoming W-46 AN 7000 12/1/2027
 *   upcoming
 *   W-46 AN 7000 12/12
 *   Vikram 77 AN 5000 15/1/2027
 * Cancel: cancel upcoming 12/12
 *         cancel upcoming 12/1/2027 W-46
 */

import { devanagariToAsciiDigits } from "../utility/devanagariNumerals.js";
import { mapPapayaVarietyLabel } from "./sowingWhatsappSlipParser.service.js";

const LEAD_RE =
  /^\s*(?:upcoming|upcomming|up\s*coming|pending\s+receive|येणारे|अपकामिंग)\b\s*[:\-–—]?\s*/i;
const CANCEL_LEAD_RE =
  /^\s*(?:cancel|रद्द)\s+(?:upcoming|upcomming|up\s*coming|pending\s+receive|येणारे|अपकामिंग)\b\s*[:\-–—]?\s*/i;
const DATE_TOKEN_RE = /^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?$/;
const QTY_RE = /^\d[\d,]*$/;
const NURSERY_RE = /^[A-Za-z]{1,4}$/;

function asciiText(text) {
  return String(devanagariToAsciiDigits(String(text || "")) || "")
    .replace(/\u00a0/g, " ")
    .trim();
}

function istTodayYmd(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(now);
  const [day, month, year] = parts.split("/");
  return `${year}-${month}-${day}`;
}

function validYmd(dd, mm, yyyy) {
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yyyy < 2020 || yyyy > 2100) return null;
  const probe = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (probe.getUTCFullYear() !== yyyy || probe.getUTCMonth() !== mm - 1 || probe.getUTCDate() !== dd) {
    return null;
  }
  return `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/** DD/MM with no year uses this IST year, or next year when that day has already passed. */
export function parseReadyDateToken(token, todayYmd = istTodayYmd()) {
  const match = String(token || "").trim().match(DATE_TOKEN_RE);
  if (!match) return null;
  const dd = Number(match[1]);
  const mm = Number(match[2]);
  if (match[3] != null) {
    let yyyy = Number(match[3]);
    if (yyyy < 100) yyyy += 2000;
    return validYmd(dd, mm, yyyy);
  }
  const year = Number(String(todayYmd || "").slice(0, 4));
  if (!Number.isFinite(year)) return null;
  const thisYear = validYmd(dd, mm, year);
  if (!thisYear) return null;
  if (thisYear >= todayYmd) return thisYear;
  return validYmd(dd, mm, year + 1);
}

function ymdToDmy(ymd) {
  const [year, month, day] = String(ymd || "").split("-");
  if (!year || !month || !day) return "";
  return `${day}-${month}-${year}`;
}

export function readyDateLabels(ymd) {
  return { ymd, dmy: ymdToDmy(ymd) };
}

function stripThousands(text) {
  let next = String(text || "");
  for (let i = 0; i < 4; i += 1) {
    const stripped = next.replace(/(\d),(\d{3})\b/g, "$1$2");
    if (stripped === next) break;
    next = stripped;
  }
  return next;
}

function parseReadyLine(line, todayYmd) {
  const raw = String(line || "").trim();
  if (!raw) return null;
  const parts = stripThousands(raw).split(/\s+/).filter(Boolean);
  if (parts.length < 4) return { raw, error: "line" };
  const dateToken = parts[parts.length - 1];
  const qtyToken = parts[parts.length - 2];
  const nurseryToken = parts[parts.length - 3];
  const readyDate = parseReadyDateToken(dateToken, todayYmd);
  if (!readyDate) return { raw, error: "date" };
  if (!QTY_RE.test(qtyToken)) return { raw, error: "qty" };
  const plants = Number(qtyToken.replace(/,/g, ""));
  if (!Number.isFinite(plants) || plants <= 0) return { raw, error: "qty" };
  if (!NURSERY_RE.test(nurseryToken)) return { raw, error: "nursery" };
  const varietyText = parts.slice(0, -3).join(" ").trim();
  if (!varietyText) return { raw, error: "variety" };
  const mapped = mapPapayaVarietyLabel(varietyText);
  return {
    raw,
    rawCrop: mapped.rawCrop || "papaya",
    rawVariety: mapped.rawVariety || varietyText,
    nurseryCode: nurseryToken.toUpperCase(),
    plants,
    readyDate,
  };
}

function splitLines(rest) {
  return stripThousands(rest)
    .split(/[,，\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function bareReadyLines(ascii, todayYmd) {
  const lines = splitLines(ascii);
  if (!lines.length) return null;
  const parsed = lines.map((line) => parseReadyLine(line, todayYmd));
  if (parsed.some((line) => !line || line.error)) return null;
  return parsed;
}

export function looksLikeReadyPlantsPendingMessage(text, { todayYmd = istTodayYmd() } = {}) {
  const ascii = asciiText(text);
  if (LEAD_RE.test(ascii) || CANCEL_LEAD_RE.test(ascii)) return true;
  return Boolean(bareReadyLines(ascii, todayYmd));
}

/**
 * @returns {{ kind: "add", lines: object[] } | { kind: "cancel", readyDate: string|null, rawVariety: string, nurseryCode: string } | { kind: "usage" } | null}
 */
export function parseReadyPlantsWhatsappMessage(text, { todayYmd = istTodayYmd() } = {}) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const ascii = asciiText(raw);
  const cancel = ascii.match(CANCEL_LEAD_RE);
  if (cancel) {
    const rest = ascii.slice(cancel[0].length).trim();
    if (!rest) return { kind: "usage", action: "cancel" };
    const parts = rest.split(/\s+/).filter(Boolean);
    let readyDate = null;
    const leftover = [];
    for (const part of parts) {
      const asDate = parseReadyDateToken(part, todayYmd);
      if (asDate && !readyDate) {
        readyDate = asDate;
        continue;
      }
      leftover.push(part);
    }
    return {
      kind: "cancel",
      readyDate,
      leftover,
    };
  }

  const lead = ascii.match(LEAD_RE);
  if (!lead) {
    const lines = bareReadyLines(ascii, todayYmd);
    return lines ? { kind: "add", lines } : null;
  }
  const rest = ascii.slice(lead[0].length).trim();
  if (!rest) return { kind: "usage", action: "add" };
  const lines = splitLines(rest).map((line) => parseReadyLine(line, todayYmd));
  if (!lines.length) return { kind: "usage", action: "add" };
  return { kind: "add", lines };
}
