/**
 * Day-wise pending sowing follow-up for the sowing WhatsApp group.
 * Open requests stay in the message until a matching sowing is recorded.
 */

const MR_DIGITS = ["०", "१", "२", "३", "४", "५", "६", "७", "८", "९"];

const CROP_MR = {
  papaya: "पपई",
  watermelon: "टरबूज",
  muskmelon: "खरबूज",
  banana: "केळी",
};

const VARIETY_MR = {
  pandurang: "पांडुरंग",
  vikram77: "विक्रम ७७",
  vikrum77: "विक्रम ७७",
  superson: "सुपरसन",
};

function key(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function mrDigits(value) {
  return String(value ?? "").replace(/\d/g, (d) => MR_DIGITS[d]);
}

export function cropLabel(name) {
  return CROP_MR[key(name)] || name || "Plant";
}

export function varietyLabel(name) {
  return VARIETY_MR[key(name)] || name || "Variety";
}

export function istYmd(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function sowDateFromNotes(notes) {
  const match = String(notes || "").match(/\bsow\s+(\d{4}-\d{2}-\d{2})\b/i);
  return match ? match[1] : "";
}

export function requestDateYmd(request) {
  return sowDateFromNotes(request?.notes) || istYmd(request?.requestedDate) || istYmd(request?.issuedDate);
}

export function daysLate(requestYmd, todayYmd) {
  if (!requestYmd || !todayYmd) return 0;
  const from = Date.parse(`${requestYmd}T00:00:00+05:30`);
  const to = Date.parse(`${todayYmd}T00:00:00+05:30`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.round((to - from) / 86400000));
}

export function plantsOf(request) {
  const packets = Number(request?.packetsIssued || request?.packetsRequested || 0);
  const per = Number(request?.tentativePlantsPerPacket || 0);
  if (per > 0) return Math.round(packets * per);
  const notes = String(request?.notes || "").match(/(\d[\d,]*)\s*plants/i);
  if (notes) return Number(String(notes[1]).replace(/,/g, "")) || 0;
  return 0;
}

export function requestHasMatchingSowing(request, matchedIds = new Set()) {
  if (!request) return false;
  if (request.sowingCompleted) return true;
  if (Number(request.sowedQuantity) > 0) return true;
  const id = String(request._id || request.id || "");
  return Boolean(id) && matchedIds.has(id);
}

function dmyLabel(ymd) {
  const match = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return ymd || "";
  return mrDigits(`${match[3]}/${match[2]}/${match[1]}`);
}

function headingOf(ymd, todayYmd, yesterdayYmd) {
  const date = dmyLabel(ymd);
  if (ymd === yesterdayYmd) return `*काल (${date})*`;
  if (ymd === todayYmd) return `*आज (${date})*`;
  return `*${date}*`;
}

function delayOf(days) {
  if (days <= 0) return "";
  return `${mrDigits(days)} दिवस उशीर`;
}

function plantsLabel(plants) {
  return mrDigits((Number(plants) || 0).toLocaleString("en-IN"));
}

function lineOf(request) {
  const crop = cropLabel(request.plantName);
  const variety = varietyLabel(request.subtypeName);
  const plants = plantsLabel(plantsOf(request));
  const orders = Array.isArray(request.linkedOrderIds) ? request.linkedOrderIds.length : Number(request.orderCount) || 0;
  const excess = Boolean(request.isExcessiveSowing) && orders === 0;
  const tail = excess ? "Excess" : orders > 0 ? `${mrDigits(orders)} ऑर्डर` : "";
  return `• ${crop} ${variety} — ~${plants} रोपे${tail ? ` — ${tail}` : ""}`;
}

export function pendingFollowupRequests(requests = [], matchedIds = new Set()) {
  return (requests || []).filter((request) => !requestHasMatchingSowing(request, matchedIds));
}

export function buildPendingSowingFollowupMessage({
  requests = [],
  todayYmd,
  yesterdayYmd,
} = {}) {
  const rows = [...(requests || [])].sort((a, b) => {
    const da = requestDateYmd(a);
    const db = requestDateYmd(b);
    if (da !== db) return da < db ? -1 : 1;
    return String(a.subtypeName || "").localeCompare(String(b.subtypeName || ""));
  });
  if (!rows.length) return "";

  const groups = new Map();
  for (const request of rows) {
    const ymd = requestDateYmd(request) || "unknown";
    if (!groups.has(ymd)) groups.set(ymd, []);
    groups.get(ymd).push(request);
  }

  const blocks = [];
  for (const [ymd, list] of groups) {
    const late = daysLate(ymd, todayYmd);
    const delay = delayOf(late);
    const head = delay
      ? `${headingOf(ymd, todayYmd, yesterdayYmd)} · ही sowing देऊन *${delay}*`
      : headingOf(ymd, todayYmd, yesterdayYmd);
    blocks.push([head, ...list.map(lineOf)].join("\n"));
  }

  return [`*आतापर्यंतच्या pending sowings*`, "", blocks.join("\n\n")].join("\n").trim();
}
