import moment from "moment";
import { getIstTodayYmd, getIstYesterdayYmd, parseYmdRange } from "../utility/istOrderDateStats.js";

const PERIODS = new Set(["today", "yesterday", "parva", "last5", "all"]);

export function normalizeLiveSummaryPeriod(raw) {
  const period = String(raw || "today").toLowerCase().trim();
  return PERIODS.has(period) ? period : "today";
}

/** IST date range for Ram Live public-link summary. */
export function liveSummaryPeriodRange(period = "today") {
  const key = normalizeLiveSummaryPeriod(period);
  const today = getIstTodayYmd();
  if (key === "all") return { period: key, startDate: null, endDate: null };
  if (key === "yesterday") {
    const ymd = getIstYesterdayYmd();
    return { period: key, startDate: ymd, endDate: ymd };
  }
  if (key === "parva") {
    const ymd = moment(today, "YYYY-MM-DD").utcOffset(330).subtract(2, "day").format("YYYY-MM-DD");
    return { period: key, startDate: ymd, endDate: ymd };
  }
  if (key === "last5") {
    const startDate = moment(today, "YYYY-MM-DD").utcOffset(330).subtract(4, "day").format("YYYY-MM-DD");
    return { period: key, startDate, endDate: today };
  }
  return { period: "today", startDate: today, endDate: today };
}

export function leadCreatedAtFilter({ startDate, endDate } = {}) {
  if (!startDate || !endDate) return null;
  const range = parseYmdRange(startDate, endDate);
  if (range.error) return { error: range.error };
  return { createdAt: { $gte: range.rangeStart, $lte: range.rangeEnd } };
}