import { devanagariToAsciiDigits } from "../../../utility/devanagariNumerals.js";
import { normalizePackToken } from "../shared/units.js";

const CONFIRM = new Set(["होय", "yes", "y", "ha", "हं"]);
const CANCEL = new Set(["रद्द", "cancel", "c"]);
const EDIT = new Set(["बदल", "edit"]);
const HELP = new Set(["help", "मदत", "?"]);
const ONBOARD = new Set(["onboard", "नोंदणी", "merchant", "पार्टी"]);
const SELL = new Set(["sell", "विक्री", "sell order"]);
const PURCHASE = new Set(["purchase", "खरेदी", "po"]);

function lines(raw) {
  return String(raw || "")
    .split(/\r?\n/)
    .map((l) => devanagariToAsciiDigits(l).replace(/\*/g, "").trim())
    .filter(Boolean);
}

function compact(s) {
  return String(s || "").trim().toLowerCase();
}

/** C01 */
export function parseDigitsLine(line) {
  return devanagariToAsciiDigits(line);
}

/** @param {string} first */
export function detectCommand(first) {
  const c = compact(first);
  if (HELP.has(c)) return { cmd: "HELP" };
  if (ONBOARD.has(c)) return { cmd: "ONBOARD" };
  if (SELL.has(c)) return { cmd: "SELL_STRICT" };
  if (PURCHASE.has(c)) return { cmd: "PURCHASE_STRICT" };
  if (CONFIRM.has(c)) return { cmd: "CONFIRM" };
  if (CANCEL.has(c)) return { cmd: "CANCEL" };
  if (EDIT.has(c)) return { cmd: "EDIT" };
  if (/^stock\b|^स्टॉक/i.test(first)) return { cmd: "QUERY_STOCK", rest: first.replace(/^stock\s*|^स्टॉक\s*/i, "") };
  if (/^balance\b|^बाकी/i.test(first)) return { cmd: "QUERY_BALANCE", rest: first.replace(/^balance\s*|^बाकी\s*/i, "") };
  return null;
}

function parseLabelValue(line) {
  const m = line.match(/^([^:]+):\s*(.+)$/i);
  if (!m) return null;
  return { key: compact(m[1]).replace(/\*/g, ""), value: m[2].trim() };
}

/** Parse ONBOARD block */
export function parseOnboardBlock(body) {
  const L = lines(body);
  if (!L.length || !ONBOARD.has(compact(L[0]))) return null;
  const draft = { type: "onboard", fields: {} };
  for (let i = 1; i < L.length; i++) {
    const lv = parseLabelValue(L[i]);
    if (!lv) continue;
    draft.fields[lv.key] = lv.value;
  }
  return draft;
}

function parseOrderLine(line) {
  const priced = line.match(/^(.+?)\s+-\s+(\d+(?:\.\d+)?)\s+(\S+)(?:\s+-\s+(\d+(?:\.\d+)?))?$/i);
  if (!priced) return null;
  return {
    name: priced[1].trim(),
    qty: priced[2],
    unit: normalizePackToken(priced[3]),
    rate: priced[4] || null,
  };
}

/** SELL / PURCHASE strict blocks */
export function parseSellBlock(body) {
  const L = lines(body);
  if (!L.length || !SELL.has(compact(L[0]))) return null;
  const draft = { type: "sell", party: "", lines: [], payMode: "", deliveryDate: "" };
  for (let i = 1; i < L.length; i++) {
    const lv = parseLabelValue(L[i]);
    if (lv) {
      if (lv.key === "party") draft.party = lv.value;
      if (lv.key === "payment") draft.payMode = compact(lv.value);
      if (lv.key === "date") draft.deliveryDate = lv.value;
      continue;
    }
    const ol = parseOrderLine(L[i]);
    if (ol) draft.lines.push(ol);
  }
  return draft;
}

export function parsePurchaseBlock(body) {
  const L = lines(body);
  if (!L.length || !PURCHASE.has(compact(L[0]))) return null;
  const draft = { type: "purchase", party: "", lines: [], expectedDate: "" };
  for (let i = 1; i < L.length; i++) {
    const lv = parseLabelValue(L[i]);
    if (lv) {
      if (lv.key === "party") draft.party = lv.value;
      if (lv.key === "date") draft.expectedDate = lv.value;
      continue;
    }
    const ol = parseOrderLine(L[i]);
    if (ol) draft.lines.push(ol);
  }
  return draft;
}

/** C07 qty edit "डीएपी 12 कर" */
export function parseLineQtyEdit(text) {
  const t = parseDigitsLine(text).trim();
  const m = t.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*(कर|karo)?$/i);
  if (!m) return null;
  return { itemHint: m[1].trim(), qty: m[2] };
}

/** C11 */
export function isUnsupportedMediaType(type) {
  return ["image", "document", "location", "video", "audio"].includes(String(type || "").toLowerCase());
}

export function strictFormatHelp() {
  return `ONBOARD / SELL / PURCHASE — पहिल्या ओळीत प्रकार लिहा.`;
}