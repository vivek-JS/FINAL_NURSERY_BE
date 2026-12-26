import moment from "moment";
import { hasAdvance, advanceAmount, istYmd, plantsOf } from "./opsHome.js";

export const FOLLOW_UP_CLOSED = new Set([
  "CANCELLED",
  "REJECTED",
  "TEMPORARY_CANCELLED",
  "DISPATCHED",
  "COMPLETED",
]);

export const FOLLOW_UP_BUCKETS = [
  { key: "90", days: 90, minDays: 90, maxDays: Infinity, label: "90+ days", hint: "Original date 90+ days ago" },
  { key: "30", days: 30, minDays: 30, maxDays: 89, label: "30 days", hint: "Original date 30–89 days ago" },
  { key: "20", days: 20, minDays: 20, maxDays: 29, label: "20 days", hint: "Original date 20–29 days ago" },
  { key: "10", days: 10, minDays: 10, maxDays: 19, label: "10 days", hint: "Original date 10–19 days ago" },
];

const AUTO_DATE_RE = /past[-\s]?due|rollover|auto realign|dispatch[-\s]?day/i;

export function isAutoDateChange(row) {
  const text = `${row?.reasonForChange || ""} ${row?.notes || ""} ${row?.reason || ""}`;
  return AUTO_DATE_RE.test(text);
}

function slotDayToYmd(slot) {
  const start = String(slot?.startDay || "").trim();
  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(start);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return istYmd(start);
}

function eventTime(value) {
  const ms = new Date(value || 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function historyDate(value) {
  if (value && typeof value === "object" && value.deliveryDate) return istYmd(value.deliveryDate);
  return istYmd(value);
}

/** Date-change events from edit history and slot deliveryChanges, oldest first. */
export function followUpDateEvents(order) {
  const events = [];
  for (const row of order?.orderEditHistory || []) {
    if (!String(row?.field || "").includes("deliveryDate")) continue;
    events.push({
      at: eventTime(row.createdAt),
      auto: isAutoDateChange(row),
      nextYmd: historyDate(row.newValue),
      prevYmd: historyDate(row.previousValue),
      fromHistory: true,
    });
  }
  for (const row of order?.deliveryChanges || []) {
    events.push({
      at: eventTime(row.createdAt),
      auto: isAutoDateChange(row),
      nextYmd: slotDayToYmd(row.newDeliveryDate),
      prevYmd: slotDayToYmd(row.previousDeliveryDate),
      fromHistory: false,
    });
  }
  return events.sort((a, b) => a.at - b.at);
}

/**
 * Follow-up date:
 * - last manual delivery change, even if a later auto-roll moved the live date
 * - otherwise the booked date kept in oldDeliveryDate after auto-roll
 * - otherwise the current deliveryDate
 *
 * Booked 5 Dec, auto-rolled to 31 Dec → 5 Dec.
 * Manually moved after that → the manual date.
 */
export function lastManualDeliveryYmd(order) {
  const events = followUpDateEvents(order);
  let lastManual = -1;
  events.forEach((event, index) => {
    if (!event.auto) lastManual = index;
  });
  if (lastManual < 0) return "";
  const manual = events[lastManual];
  if (manual.fromHistory && manual.nextYmd) return manual.nextYmd;
  const laterAuto = events.slice(lastManual + 1).find((event) => event.auto && event.fromHistory && event.prevYmd);
  if (laterAuto?.prevYmd) return laterAuto.prevYmd;
  return istYmd(order?.deliveryDate) || manual.nextYmd || "";
}

export function followUpOriginalYmd(order) {
  const events = followUpDateEvents(order);
  let lastManual = -1;
  events.forEach((event, index) => {
    if (!event.auto) lastManual = index;
  });
  if (lastManual >= 0) {
    const manual = events[lastManual];
    if (manual.fromHistory && manual.nextYmd) return manual.nextYmd;
    const laterAuto = events.slice(lastManual + 1).find((event) => event.auto && event.fromHistory && event.prevYmd);
    if (laterAuto?.prevYmd) return laterAuto.prevYmd;
    return istYmd(order?.deliveryDate) || manual.nextYmd || "";
  }
  const autoPrevs = events.filter((event) => event.auto && event.prevYmd).map((event) => event.prevYmd);
  if (autoPrevs.length) return autoPrevs.sort()[0];
  return istYmd(order?.oldDeliveryDate) || istYmd(order?.deliveryDate) || "";
}

export function daysLate(originalYmd, todayYmd) {
  if (!originalYmd || !todayYmd) return null;
  const days = moment(todayYmd, "YYYY-MM-DD").diff(moment(originalYmd, "YYYY-MM-DD"), "days");
  return Number.isFinite(days) ? days : null;
}

export function followUpBucketKey(originalYmd, todayYmd, deliveryYmd) {
  const lateOriginal = daysLate(originalYmd, todayYmd);
  const lateDelivery = daysLate(deliveryYmd, todayYmd);
  const late = Math.max(lateOriginal ?? -1, lateDelivery ?? -1);
  if (late < 10) return null;
  if (late >= 90) return "90";
  if (late >= 30) return "30";
  if (late >= 20) return "20";
  return "10";
}

export function followUpPlants(order) {
  if (order?.orderStatus === "PARTIALLY_COMPLETED") {
    return Math.max(0, Number(order.remainingPlants) || 0);
  }
  return plantsOf(order);
}

export function isFollowUpOpen(order) {
  return !FOLLOW_UP_CLOSED.has(String(order?.orderStatus || order?.status || "").toUpperCase());
}

function emptyPack() {
  return { orders: 0, plants: 0, advanceOrders: 0, noAdvanceOrders: 0, advanceAmount: 0, list: [] };
}

function addOrder(pack, row) {
  pack.orders += 1;
  pack.plants += row.plants;
  pack.advanceAmount += row.advanceAmount;
  if (row.advance) pack.advanceOrders += 1;
  else pack.noAdvanceOrders += 1;
  pack.list.push(row);
}

export function viewFollowUpOrder(order, names = {}) {
  const originalYmd = followUpOriginalYmd(order);
  const deliveryYmd = istYmd(order?.deliveryDate);
  return {
    id: String(order?._id || order?.id || ""),
    orderId: order?.orderId ?? "",
    farmerName: names.farmerName || "Farmer",
    phone: names.phone || "",
    village: names.village || "",
    taluka: names.taluka || "",
    plantId: String(order?.plantName || ""),
    subtypeId: String(order?.plantSubtype || ""),
    plantName: names.plantName || "Crop",
    subtypeName: names.subtypeName || "",
    plants: followUpPlants(order),
    status: order?.orderStatus || "",
    originalYmd,
    deliveryYmd,
    dateRolled: Boolean(originalYmd && deliveryYmd && originalYmd !== deliveryYmd),
    bookingYmd: istYmd(order?.orderBookingDate),
    advance: hasAdvance(order),
    advanceAmount: advanceAmount(order),
  };
}

export function buildFollowUpBoard(orders, todayYmd) {
  const buckets = FOLLOW_UP_BUCKETS.map((bucket) => ({ ...bucket, ...emptyPack() }));
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const totals = emptyPack();

  for (const order of orders || []) {
    if (!isFollowUpOpen(order)) continue;
    const row = order.originalYmd ? order : viewFollowUpOrder(order, order.names);
    if (!row.plants) continue;
    const key = followUpBucketKey(row.originalYmd, todayYmd, row.deliveryYmd);
    const bucket = key ? byKey.get(key) : null;
    if (!bucket) continue;
    addOrder(bucket, row);
    addOrder(totals, row);
  }

  for (const bucket of buckets) {
    bucket.list.sort(
      (a, b) =>
        String(a.taluka).localeCompare(String(b.taluka)) ||
        String(a.village).localeCompare(String(b.village)) ||
        String(a.originalYmd).localeCompare(String(b.originalYmd)) ||
        Number(a.orderId) - Number(b.orderId),
    );
  }

  return {
    today: todayYmd,
    buckets: buckets.map(({ list, ...bucket }) => ({ ...bucket, list })),
    totals: {
      orders: totals.orders,
      plants: totals.plants,
      advanceOrders: totals.advanceOrders,
      noAdvanceOrders: totals.noAdvanceOrders,
      advanceAmount: totals.advanceAmount,
    },
  };
}
