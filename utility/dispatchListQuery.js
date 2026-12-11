import { parseCalendarQueryBound } from "./istCalendar.js";

/** Trips that are finished — not part of the Loading list. */
export const CLOSED_TRANSPORT_STATUSES = ["DELIVERED", "CANCELLED"];

/**
 * Complete Orders fresh start. Vehicles created before this instant stay on the Old tab.
 * New is empty until a vehicle is created on or after this time. Stored rows are not changed.
 * 9 Nov 2026, 10:10 IST.
 */
export const DISPATCH_LEDGER_CUTOVER = new Date("2026-11-09T04:40:00.000Z");

/**
 * AND another `_id` constraint onto a dispatch filter.
 * Search already sets `_id: { $in }`; completed-trip exclusion is `$nin`.
 */
export function constrainDispatchIds(filter, constraint) {
  if (!constraint) return filter;
  if (!filter._id) {
    filter._id = constraint;
    return filter;
  }
  filter.$and = [...(filter.$and || []), { _id: filter._id }, { _id: constraint }];
  delete filter._id;
  return filter;
}

/**
 * Inclusive IST calendar-day range on dispatch `createdAt`,
 * combined with `ledger=new|old` around DISPATCH_LEDGER_CUTOVER.
 */
export function buildDispatchCreatedAtFilter(query = {}) {
  const start = parseCalendarQueryBound(query.startDate, false);
  const end = parseCalendarQueryBound(query.endDate, true);
  const createdAt = {};
  if (start) createdAt.$gte = start;
  if (end) createdAt.$lte = end;

  const ledger = String(query.ledger || "").trim().toLowerCase();
  if (ledger === "new" || ledger === "old") {
    const cut = DISPATCH_LEDGER_CUTOVER;
    if (ledger === "new") {
      if (!createdAt.$gte || createdAt.$gte < cut) createdAt.$gte = cut;
    } else if (!(createdAt.$lte && createdAt.$lte < cut)) {
      delete createdAt.$lte;
      createdAt.$lt = cut;
    }
  }

  if (createdAt.$gte == null && createdAt.$lte == null && createdAt.$lt == null) return null;
  return createdAt;
}

function istYmdFromDate(date) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function previousYmd(ymd) {
  const [y, m, d] = String(ymd || "").split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Today's list also keeps yesterday's vehicles that are still loaded or on the road.
 * A past day, the Loading tab, and delivered/cancelled stay on that day only.
 */
export function buildDispatchListMatch(query = {}, now = new Date()) {
  const createdAt = buildDispatchCreatedAtFilter(query);
  const startYmd = String(query.startDate || "").trim();
  const endYmd = String(query.endDate || "").trim();
  const status = String(query.transportStatus || "").toUpperCase();
  const ledger = String(query.ledger || "").trim().toLowerCase();
  const today = istYmdFromDate(now);
  const carryYesterday =
    /^\d{4}-\d{2}-\d{2}$/.test(startYmd) &&
    startYmd === endYmd &&
    startYmd === today &&
    ledger !== "old" &&
    !["PENDING", "DELIVERED", "CANCELLED"].includes(status) &&
    createdAt;

  if (!carryYesterday) return createdAt ? { createdAt } : {};

  const yesterday = previousYmd(today);
  const yStart = parseCalendarQueryBound(yesterday, false);
  const yEnd = parseCalendarQueryBound(yesterday, true);
  const carried =
    status === "LOADED" ? ["LOADED"] : status === "IN_TRANSIT" ? ["IN_TRANSIT"] : ["LOADED", "IN_TRANSIT"];
  return {
    $or: [
      { createdAt },
      { createdAt: { $gte: yStart, $lte: yEnd }, transportStatus: { $in: carried } },
    ],
  };
}
