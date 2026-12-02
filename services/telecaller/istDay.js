import moment from "moment";
import { IST_OFFSET, deliveryDateToIstMoment } from "../../utility/istSlotDate.js";

/** IST midnight as a Date. DST does not apply, so day math is exact. */
export function startOfDayIST(input) {
  if (input == null || input === "") return null;
  const m = deliveryDateToIstMoment(input);
  return m ? m.toDate() : null;
}

export function todayStartIST(now = new Date()) {
  const m = moment(now).utcOffset(IST_OFFSET).startOf("day");
  return m.toDate();
}

export function addDaysIST(day, days) {
  const base = startOfDayIST(day);
  if (!base) return null;
  return moment(base).utcOffset(IST_OFFSET).add(Number(days) || 0, "days").toDate();
}

export function formatIstDay(day) {
  const m = day ? moment(day).utcOffset(IST_OFFSET) : null;
  return m && m.isValid() ? m.format("DD MMM YYYY") : "";
}

export function daysBetweenIST(earlier, later) {
  const a = startOfDayIST(earlier);
  const b = startOfDayIST(later);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function last10(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return digits.length <= 10 ? digits : digits.slice(-10);
}
