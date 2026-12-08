import moment from "moment";
import { deliveryDateToIstMoment } from "./istSlotDate.js";
import { lagwadBoardQty, orderDueQty } from "./dispatchLagwadBuckets.js";

export const SCHEDULE_MONTHS = 6;
const YMD = "YYYY-MM-DD";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const CROP_ORDER = [
  { key: "banana", label: "Banana" },
  { key: "papaya", label: "Papaya" },
  { key: "watermelon", label: "Watermelon" },
];

/** Banana, papaya, or watermelon, including the names used on orders. */
export function scheduleCropKey(name) {
  const text = String(name || "").toLowerCase();
  if (/banana|केळी|केळ|keli/.test(text)) return "banana";
  if (/papaya|पपई|papai/.test(text)) return "papaya";
  if (/watermelon|water\s*melon|टरबूज|tarbooj|tarbuj/.test(text)) return "watermelon";
  return "";
}

export function varietyKey(plantId, subtypeId) {
  return `${plantId || ""}|${subtypeId || ""}`;
}

function periodLabel(start, end, todayYear) {
  const month = MONTHS[start.month()];
  const span = `${start.date()}–${end.date()} ${month}`;
  return start.year() === todayYear ? span : `${span} ${start.year()}`;
}

/** Calendar decade containing this day: 1–10, 11–20, or 21 through month end. */
export function decadeOf(ymd, todayYear) {
  const day = moment(ymd, YMD, true);
  if (!day.isValid()) return null;
  const date = day.date();
  const startDay = date <= 10 ? 1 : date <= 20 ? 11 : 21;
  const start = day.clone().date(startDay);
  const end = startDay === 21 ? day.clone().endOf("month").startOf("day") : day.clone().date(startDay === 1 ? 10 : 20);
  const year = todayYear || start.year();
  return {
    key: start.format(YMD),
    from: start.format(YMD),
    to: end.format(YMD),
    label: periodLabel(start, end, year),
  };
}

/** Current decade through the decade that contains today plus `months`. */
export function scheduleBounds(todayYmd, months = SCHEDULE_MONTHS) {
  const today = moment(todayYmd, YMD, true);
  if (!today.isValid()) return null;
  const current = decadeOf(today.format(YMD), today.year());
  const last = decadeOf(today.clone().add(months, "months").format(YMD), today.year());
  return { today: today.format(YMD), from: current.from, to: last.to };
}

export function listDecades(fromYmd, toYmd, todayYear) {
  const periods = [];
  let cursor = moment(fromYmd, YMD, true);
  const end = moment(toYmd, YMD, true);
  while (cursor.isValid() && !cursor.isAfter(end, "day")) {
    const decade = decadeOf(cursor.format(YMD), todayYear);
    if (!decade) break;
    periods.push(decade);
    cursor = moment(decade.to, YMD, true).add(1, "day");
  }
  return periods;
}

function ymdOf(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return deliveryDateToIstMoment(value)?.format(YMD) || "";
}

function emptyCell() {
  return { delivery: 0, willBeReady: 0, alreadyReady: 0, overdue: 0 };
}

function hasPlants(cell) {
  return cell.delivery > 0 || cell.willBeReady > 0 || cell.alreadyReady > 0;
}

function dayLabel(ymd) {
  const day = moment(ymd, YMD, true);
  return `${day.date()} ${MONTHS[day.month()]}`;
}

function present(cell, days) {
  return {
    delivery: cell.delivery,
    willBeReady: cell.willBeReady,
    alreadyReady: cell.alreadyReady,
    overdue: cell.overdue,
    position: cell.alreadyReady + cell.willBeReady - cell.delivery,
    days,
  };
}

function liveCountFor(line, crops, liveCountByPlant) {
  const plant = (crops || []).find((crop) => String(crop.plantId) === String(line.plantId));
  if (typeof liveCountByPlant === "function") return liveCountByPlant(plant?.plantName) || null;
  if (!liveCountByPlant) return null;
  return liveCountByPlant[plant?.plantName] || liveCountByPlant[line.plantId] || null;
}

/**
 * Period rows for banana, papaya, and watermelon.
 * Delivery before the current decade rolls into that decade. Ready-on-or-before today
 * is ready now on the current decade only. Later ready dates stay on their own day.
 */
export function buildDispatchSchedule({ today, crops, orders, lines, sowings, liveCountByPlant, months = SCHEDULE_MONTHS }) {
  const bounds = scheduleBounds(today, months);
  if (!bounds) return { today: "", from: "", to: "", crops: [] };
  const todayYear = Number(bounds.today.slice(0, 4));
  const periods = listDecades(bounds.from, bounds.to, todayYear);
  const knownPeriods = new Set(periods.map((period) => period.key));
  const current = decadeOf(bounds.today, todayYear);
  const cells = new Map();
  const daysByVariety = new Map();

  const prepared = (crops || []).map((crop) => ({
    ...crop,
    plantId: String(crop.plantId),
    sowingAllowed: crop.sowingAllowed === true,
    subtypes: (crop.subtypes || []).map((subtype) => ({
      subtypeId: String(subtype.subtypeId),
      subtypeName: subtype.subtypeName || "Variety",
    })),
  }));
  const sowingPlantIds = new Set(prepared.filter((crop) => crop.sowingAllowed).map((crop) => crop.plantId));

  function cropOf(plantId) {
    return prepared.find((crop) => crop.plantId === String(plantId));
  }

  function ensureSubtype(plantId, subtypeId) {
    const crop = cropOf(plantId);
    if (!crop || !subtypeId) return;
    if (!crop.subtypes.some((subtype) => subtype.subtypeId === String(subtypeId))) {
      crop.subtypes.push({ subtypeId: String(subtypeId), subtypeName: "Variety" });
    }
  }

  function cellFor(periodKey, key) {
    if (!cells.has(periodKey)) cells.set(periodKey, new Map());
    const row = cells.get(periodKey);
    if (!row.has(key)) row.set(key, emptyCell());
    return row.get(key);
  }

  function dayFor(key, ymd) {
    if (!daysByVariety.has(key)) daysByVariety.set(key, new Map());
    const days = daysByVariety.get(key);
    if (!days.has(ymd)) days.set(ymd, { delivery: 0, willBeReady: 0 });
    return days.get(ymd);
  }

  for (const order of orders || []) {
    const qty = orderDueQty(order);
    const subtypeId = String(order.subtypeId || order.plantSubtype || "");
    if (!qty || !order.plantId || !subtypeId) continue;
    ensureSubtype(order.plantId, subtypeId);
    const key = varietyKey(order.plantId, subtypeId);
    const ymd = ymdOf(order.deliveryDate);
    if (!ymd || ymd > bounds.to) continue;
    if (ymd < bounds.from) {
      const cell = cellFor(current.key, key);
      cell.delivery += qty;
      cell.overdue += qty;
      continue;
    }
    const decade = decadeOf(ymd, todayYear);
    if (!decade || !knownPeriods.has(decade.key)) continue;
    const cell = cellFor(decade.key, key);
    cell.delivery += qty;
    if (ymd < bounds.today) cell.overdue += qty;
    dayFor(key, ymd).delivery += qty;
  }

  function placeStock(plantId, subtypeId, ymd, qty) {
    if (!qty || !plantId || !subtypeId) return;
    ensureSubtype(plantId, subtypeId);
    const key = varietyKey(plantId, subtypeId);
    if (!ymd || ymd <= bounds.today) {
      cellFor(current.key, key).alreadyReady += qty;
      return;
    }
    if (ymd > bounds.to) return;
    const decade = decadeOf(ymd, todayYear);
    if (!decade || !knownPeriods.has(decade.key)) return;
    cellFor(decade.key, key).willBeReady += qty;
    dayFor(key, ymd).willBeReady += qty;
  }

  for (const line of lines || []) {
    const subtypeId = String(line.subtypeId || "");
    if (!line.plantId || !subtypeId || sowingPlantIds.has(String(line.plantId))) continue;
    placeStock(
      line.plantId,
      subtypeId,
      ymdOf(line.expectedReadyDate),
      lagwadBoardQty(line, liveCountFor(line, prepared, liveCountByPlant))
    );
  }

  // Sowing-allowed crops have no lagwad. Stock is plants still expected from the sowing, after mortality.
  for (const sowing of sowings || []) {
    const subtypeId = String(sowing.subtypeId || "");
    if (!sowingPlantIds.has(String(sowing.plantId))) continue;
    placeStock(sowing.plantId, subtypeId, ymdOf(sowing.expectedReadyDate), Math.floor(Number(sowing.plants) || 0));
  }

  const payload = [];
  for (const spec of CROP_ORDER) {
    const matches = prepared.filter((crop) => scheduleCropKey(crop.plantName) === spec.key);
    if (!matches.length) continue;
    const varieties = matches
      .flatMap((crop) =>
        crop.subtypes.map((subtype) => ({
          plantId: crop.plantId,
          plantName: crop.plantName,
          subtypeId: subtype.subtypeId,
          subtypeName: subtype.subtypeName,
          key: varietyKey(crop.plantId, subtype.subtypeId),
        }))
      )
      .filter((variety) => periods.some((period) => hasPlants(cells.get(period.key)?.get(variety.key) || emptyCell())))
      .sort((a, b) => a.subtypeName.localeCompare(b.subtypeName) || a.plantName.localeCompare(b.plantName));

    const periodRows = periods
      .filter((period) => {
        if (!varieties.length) return false;
        if (period.key === current.key) return true;
        return varieties.some((variety) => hasPlants(cells.get(period.key)?.get(variety.key) || emptyCell()));
      })
      .map((period) => {
        const byVariety = {};
        for (const variety of varieties) {
          const cell = cells.get(period.key)?.get(variety.key) || emptyCell();
          const days = [];
          for (const [date, day] of [...(daysByVariety.get(variety.key) || new Map()).entries()].sort((a, b) =>
            a[0].localeCompare(b[0])
          )) {
            if (date < period.from || date > period.to) continue;
            if (!day.delivery && !day.willBeReady) continue;
            days.push({
              date,
              label: dayLabel(date),
              delivery: day.delivery,
              willBeReady: day.willBeReady,
              alreadyReady: 0,
              overdue: 0,
              position: day.willBeReady - day.delivery,
            });
          }
          byVariety[variety.key] = present(cell, days);
        }
        return {
          key: period.key,
          from: period.from,
          to: period.to,
          label: period.label,
          current: period.key === current.key,
          varieties: byVariety,
        };
      });

    payload.push({
      key: spec.key,
      label: spec.label,
      plantName: matches.length === 1 ? matches[0].plantName : spec.label,
      varieties: varieties.map(({ key, plantId, subtypeId, subtypeName }) => ({
        key,
        plantId,
        subtypeId,
        subtypeName,
      })),
      periods: periodRows,
    });
  }

  return { today: bounds.today, from: bounds.from, to: bounds.to, crops: payload };
}
