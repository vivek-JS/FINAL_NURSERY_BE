import { devanagariToAsciiDigits } from "../../../utility/devanagariNumerals.js";
import { normalizePackToken } from "../shared/units.js";

const CONFIRM = new Set(["होय", "yes", "y", "ha", "हं"]);
const CANCEL = new Set(["रद्द", "cancel", "c"]);
const EDIT = new Set(["बदल", "edit"]);
const HELP = new Set(["help", "मदत", "?"]);
const ONBOARD = new Set(["onboard", "नोंदणी", "merchant", "पार्टी"]);
const SELL = new Set(["sell", "विक्री", "sell order"]);
const PURCHASE = new Set(["purchase", "खरेदी", "po"]);
const RECEIVE = new Set(["receive", "grn", "माल आला", "goods received", "received"]);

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
  if (RECEIVE.has(c) || /^receive\b|^grn\b|^goods received\b|^माल आला/i.test(first)) return { cmd: "RECEIVE" };
  if (CONFIRM.has(c) || /^(होय|yes)\b/i.test(c)) return { cmd: "CONFIRM" };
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

export function parseOrderLineForFollowup(line) {
  return parseOrderLine(line);
}

function parseOrderLine(line) {
  const priced = line.match(
    /^(.+?)\s+-\s+(\d+(?:\.\d+)?)\s+(\S+)(?:\s+-\s+(\d+(?:\.\d+)?))?(?:\s+-\s+(\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?))?(?:\s+-\s+(.+))?$/i
  );
  if (!priced) return null;
  return {
    name: priced[1].trim(),
    qty: priced[2],
    unit: normalizePackToken(priced[3]),
    rate: priced[4] || null,
    expiry: priced[5] || null,
    batchNo: priced[6] ? priced[6].trim() : "",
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
  const draft = { type: "purchase", party: "", invoiceNo: "", deliveryDate: "", expectedDate: "", lines: [] };
  for (let i = 1; i < L.length; i++) {
    const lv = parseLabelValue(L[i]);
    if (lv) {
      if (lv.key === "party" || lv.key === "merchant" || lv.key === "supplier") draft.party = lv.value;
      if (lv.key === "invoice" || lv.key === "invoice no" || lv.key === "invoice number" || lv.key === "bill") {
        draft.invoiceNo = lv.value;
      }
      if (lv.key === "date" || lv.key === "delivery" || lv.key === "delivery date") {
        draft.deliveryDate = lv.value;
        draft.expectedDate = lv.value;
      }
      continue;
    }
    const ol = parseOrderLine(L[i]);
    if (ol) draft.lines.push(ol);
  }
  return draft;
}

export function parseReceiveBlock(body) {
  const L = lines(body);
  if (!L.length) return null;
  const first = compact(L[0]);
  const looks =
    RECEIVE.has(first) ||
    /^receive\b|^grn\b|^goods received\b|^माल आला/i.test(L[0]);
  if (!looks) return null;
  const draft = { type: "receive", poNo: "", invoiceNo: "", q: "" };
  const restFirst = L[0].replace(/^(receive|grn|goods received|माल आला)\s*/i, "").trim();
  if (restFirst) {
    const poHit = restFirst.match(/\b(PO[-A-Z0-9]+)\b/i);
    const invHit = restFirst.match(/(?:invoice|inv|बिल)\s*[:.]?\s*(\S+)/i);
    if (poHit) draft.poNo = poHit[1];
    else if (invHit) draft.invoiceNo = invHit[1];
    else draft.q = restFirst;
  }
  for (let i = 1; i < L.length; i++) {
    const lv = parseLabelValue(L[i]);
    if (!lv) {
      if (/^PO[-A-Z0-9]+/i.test(L[i])) draft.poNo = L[i];
      else if (!draft.q) draft.q = L[i];
      continue;
    }
    if (lv.key === "po" || lv.key === "po no" || lv.key === "purchase order") draft.poNo = lv.value;
    if (lv.key === "invoice" || lv.key === "invoice no" || lv.key === "invoice number" || lv.key === "bill") {
      draft.invoiceNo = lv.value;
    }
  }
  return draft;
}

/** Follow-up lines after a PURCHASE session has started. */
export function applyPurchaseFollowup(draft, body) {
  const next = {
    type: "purchase",
    party: draft?.party || "",
    supplierId: draft?.supplierId || "",
    invoiceNo: draft?.invoiceNo || "",
    deliveryDate: draft?.deliveryDate || draft?.expectedDate || "",
    expectedDate: draft?.expectedDate || draft?.deliveryDate || "",
    lines: Array.isArray(draft?.lines) ? [...draft.lines] : [],
    _choices: draft?._choices,
  };
  const L = lines(body);
  for (const line of L) {
    const lv = parseLabelValue(line);
    if (lv) {
      if (lv.key === "party" || lv.key === "merchant" || lv.key === "supplier") next.party = lv.value;
      if (lv.key === "invoice" || lv.key === "invoice no" || lv.key === "invoice number" || lv.key === "bill") {
        next.invoiceNo = lv.value;
      }
      if (lv.key === "date" || lv.key === "delivery" || lv.key === "delivery date") {
        next.deliveryDate = lv.value;
        next.expectedDate = lv.value;
      }
      continue;
    }
    const ol = parseOrderLine(line);
    if (ol) next.lines.push(ol);
  }
  return next;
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
  return ["image", "document", "location", "video"].includes(String(type || "").toLowerCase());
}

export function isVoiceType(type) {
  return ["voice", "audio", "ptt"].includes(String(type || "").toLowerCase());
}

export function strictFormatHelp() {
  return `PURCHASE
Merchant: <supplier name>
Invoice: <invoice number>
Delivery: dd-mm-yyyy
<item> - <qty> <unit> - <rate> - <expiry> - <batch optional>
नंतर होय पाठवा. Voice note चालेल. Batch नसेल तर date वरून auto बनेल.
माल आल्यावर:
RECEIVE
PO: PO-FY2526-000001
किंवा Invoice: <नंबर>`;
}