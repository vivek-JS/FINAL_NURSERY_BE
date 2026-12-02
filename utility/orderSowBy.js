import { deliveryDateToIstMoment, slotDayStartMoment } from "./istSlotDate.js";

function calendarMs(day) {
  if (!day?.isValid?.()) return null;
  return Date.UTC(day.year(), day.month(), day.date());
}

export function formatUtcMsAsDmy(ms) {
  if (ms == null || !Number.isFinite(ms)) return null;
  const sd = new Date(ms);
  const dd = String(sd.getUTCDate()).padStart(2, "0");
  const mm = String(sd.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${sd.getUTCFullYear()}`;
}

export function todayIstMs(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(pick("year"), pick("month") - 1, pick("day"));
}

/**
 * Sow-by is this order's delivery day minus ready days.
 * The booking slot is only a fallback when the order has no delivery date —
 * a shared slot start makes every linked order look due on the same day.
 */
export function orderSowBy({
  deliveryDate,
  slotStartDay,
  readyDays = 0,
  todayMs,
} = {}) {
  const ready = Number(readyDays) || 0;
  const delivery = deliveryDateToIstMoment(deliveryDate);
  const slot = delivery ? null : slotDayStartMoment(slotStartDay);
  const windowMs = calendarMs(delivery || slot);
  if (windowMs == null) {
    return {
      windowMs: null,
      sowByMs: null,
      sowByDate: null,
      deliveryDay: null,
      daysUntilSow: null,
    };
  }
  const sowByMs = windowMs - ready * 86400000;
  const daysUntilSow =
    todayMs == null ? null : Math.floor((sowByMs - todayMs) / 86400000);
  return {
    windowMs,
    sowByMs,
    sowByDate: formatUtcMsAsDmy(sowByMs),
    deliveryDay: formatUtcMsAsDmy(windowMs),
    daysUntilSow,
  };
}
