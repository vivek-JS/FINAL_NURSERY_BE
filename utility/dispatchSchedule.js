import moment from "moment";
import { deliveryDateToIstMoment } from "./istSlotDate.js";
import { lagwadBoardQty, orderDueQty } from "./dispatchLagwadBuckets.js";
import { sellablePlantsOf } from "../services/sowBatchStock.service.js";

export const SCHEDULE_MONTHS = 6;
export const DEFAULT_WINDOW_DAYS = 10;
export const MIN_WINDOW_DAYS = 1;
export const MAX_WINDOW_DAYS = 30;
/** Orders still waiting to go out. Dispatch process is left out for now. */
export const SCHEDULE_DUE_STATUSES = ["ACCEPTED", "PENDING", "FARM_READY", "READY_FOR_DISPATCH"];
const SCHEDULE_DUE_SET = new Set(SCHEDULE_DUE_STATUSES);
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

function subtypeNameKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/** Pending receive sowings stay off remaining stock until Received complete. */
export function scheduleSowingPending(entry) {
  return entry?.readyPlantsReceived === false || /^pending/i.test(String(entry?.shedName || ""));
}

/** Received sowings count remaining plants. Pending sowings count expected ready plants. */
export function scheduleSowingPlants(entry) {
  if (!entry || entry.isIrrelevant) return 0;
  if (scheduleSowingPending(entry)) return sellablePlantsOf(entry);
  return Math.max(0, Math.floor(Number(entry.remainingPlants) || 0));
}

function subtypeNameOf(crop, subtypeId) {
  const id = String(subtypeId || "");
  return (crop?.subtypes || []).find((row) => String(row.subtypeId) === id)?.subtypeName || "";
}

/** GH15 and GH Taiwan are greenhouse nursery stock. */
export function scheduleGhTag(name) {
  const key = subtypeNameKey(name);
  return key === "gh15" || key === "ghtaiwan" ? "GH" : "";
}

/** GH Taiwan is Taiwan from the greenhouse nursery, so the schedule counts it as Taiwan. */
export function scheduleSubtypeId(crop, subtypeId) {
  const id = String(subtypeId || "");
  if (!crop || !id) return id;
  const subtype = (crop.subtypes || []).find((row) => String(row.subtypeId) === id);
  if (subtypeNameKey(subtype?.subtypeName) !== "ghtaiwan") return id;
  const taiwan = (crop.subtypes || []).find((row) => subtypeNameKey(row.subtypeName) === "taiwan");
  return taiwan ? String(taiwan.subtypeId) : id;
}

/** Whole days from 1 to 30. Missing or invalid values stay on the 10-day default. */
export function parseScheduleWindowDays(value) {
  const days = Math.floor(Number(value));
  if (!Number.isFinite(days) || days < MIN_WINDOW_DAYS) return DEFAULT_WINDOW_DAYS;
  return Math.min(MAX_WINDOW_DAYS, days);
}

/** Date mode splits each month into 1–10, 11–20, and 21 through month end. */
export function parseScheduleSplit(value) {
  return String(value || "").trim().toLowerCase() === "date" ? "date" : "days";
}

function periodLabel(start, end, todayYear) {
  if (start.isSame(end, "day")) {
    const one = `${start.date()} ${MONTHS[start.month()]}`;
    return start.year() === todayYear ? one : `${one} ${start.year()}`;
  }
  if (start.month() === end.month() && start.year() === end.year()) {
    const span = `${start.date()}–${end.date()} ${MONTHS[start.month()]}`;
    return start.year() === todayYear ? span : `${span} ${start.year()}`;
  }
  const left = `${start.date()} ${MONTHS[start.month()]}`;
  const right = `${end.date()} ${MONTHS[end.month()]}`;
  if (start.year() === todayYear && end.year() === todayYear) return `${left}–${right}`;
  if (start.year() === end.year()) return `${left}–${right} ${start.year()}`;
  return `${left} ${start.year()}–${right} ${end.year()}`;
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

/** Today through today plus `months`. */
export function scheduleBounds(todayYmd, months = SCHEDULE_MONTHS) {
  const today = moment(todayYmd, YMD, true);
  if (!today.isValid()) return null;
  return {
    today: today.format(YMD),
    from: today.format(YMD),
    to: today.clone().add(months, "months").format(YMD),
  };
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

/** Contiguous windows of `windowDays` from `fromYmd` through `toYmd`. */
export function listWindows(fromYmd, toYmd, windowDays, todayYear) {
  const periods = [];
  let cursor = moment(fromYmd, YMD, true);
  const end = moment(toYmd, YMD, true);
  const size = parseScheduleWindowDays(windowDays);
  const year = todayYear || cursor.year();
  while (cursor.isValid() && !cursor.isAfter(end, "day")) {
    const start = cursor.clone();
    const last = moment.min(start.clone().add(size - 1, "days"), end);
    periods.push({
      key: start.format(YMD),
      from: start.format(YMD),
      to: last.format(YMD),
      label: periodLabel(start, last, year),
    });
    cursor = last.clone().add(1, "day");
  }
  return periods;
}

function windowFor(ymd, periods) {
  if (!ymd) return null;
  return periods.find((period) => ymd >= period.from && ymd <= period.to) || null;
}

function ymdOf(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return deliveryDateToIstMoment(value)?.format(YMD) || "";
}

function emptyCell() {
  return { delivery: 0, willBeReady: 0, alreadyReady: 0, overdue: 0, orders: [], stock: [] };
}

function hasPlants(cell) {
  return cell.delivery > 0 || cell.willBeReady > 0 || cell.alreadyReady > 0;
}

function dayLabel(ymd) {
  const day = moment(ymd, YMD, true);
  return `${day.date()} ${MONTHS[day.month()]}`;
}

function presentOrder(order, plants, ymd, today) {
  return {
    orderId: order.orderId ?? "",
    farmerName: order.farmerName || "Farmer",
    salespersonName: order.salespersonName || "",
    village: order.village || "",
    taluka: order.taluka || "",
    district: order.district || "",
    deliveryDate: ymd,
    plants,
    pastDue: Boolean(ymd && ymd < today),
    cover: orderCoverLabel(order),
    ghTag: order.ghTag || "",
  };
}

const positivePlants = (value) => Math.max(0, Math.floor(Number(value) || 0));

function coveredPlants(order) {
  const partial = (order?.sowingPartialCover || []).reduce((sum, row) => sum + positivePlants(row?.plants), 0);
  if (order?.sowingCoverReversedAt) return partial;
  const fromSources = (order?.sowingCoverSources || []).reduce((sum, row) => sum + positivePlants(row?.plants), 0);
  if (fromSources > 0) return fromSources;
  return partial;
}

/** Covered when sowing is done, or the covered plants meet the booked plants. */
export function orderCoverLabel(order) {
  if (order?.sowingDone) return "Covered";
  const booked = positivePlants(order?.numberOfPlants) + positivePlants(order?.additionalPlants);
  if (booked > 0 && coveredPlants(order) >= booked) return "Covered";
  return "Not covered";
}

/** Latest Friday on or before today, and the Saturday after it. */
export function weekendDispatchDays(today) {
  const day = moment(today, YMD, true);
  if (!day.isValid()) return null;
  const friday = day.clone().subtract((day.isoWeekday() + 2) % 7, "days");
  return { friday: friday.format(YMD), saturday: friday.clone().add(1, "day").format(YMD) };
}

function istYmd(value) {
  if (!value) return "";
  return deliveryDateToIstMoment(value)?.format(YMD) || "";
}

/** Days this order actually left, from dispatch history or the dispatched status change. */
export function orderDispatchDays(order) {
  const days = new Set();
  for (const leg of order?.dispatchHistory || []) {
    if (!leg?.date || leg.source === "SECONDARY_SHED_UNLOAD") continue;
    if (positivePlants(leg.quantity) < 1) continue;
    const ymd = istYmd(leg.date);
    if (ymd) days.add(ymd);
  }
  if (days.size) return [...days];
  for (const change of order?.statusChanges || []) {
    if (!["DISPATCHED", "COMPLETED"].includes(change?.newStatus) || !change?.createdAt) continue;
    const ymd = istYmd(change.createdAt);
    if (ymd) days.add(ymd);
  }
  return [...days];
}

export function dispatchedPlantsOn(order, ymd) {
  let qty = 0;
  let sawLeg = false;
  for (const leg of order?.dispatchHistory || []) {
    if (!leg?.date || istYmd(leg.date) !== ymd) continue;
    sawLeg = true;
    const plants = positivePlants(leg.quantity);
    qty += leg.source === "SECONDARY_SHED_UNLOAD" ? -plants : plants;
  }
  if (sawLeg) return Math.max(0, qty);
  return positivePlants(order?.numberOfPlants) + positivePlants(order?.additionalPlants);
}

function presentStock(entry) {
  return {
    kind: entry.kind,
    title: entry.title || "",
    subtitle: entry.subtitle || "",
    readyDate: entry.readyDate || "",
    shed: entry.shed || "",
    plants: entry.plants,
    ghTag: entry.ghTag || "",
  };
}

function present(cell, days, overdueDays, readyStock) {
  return {
    delivery: cell.delivery,
    willBeReady: cell.willBeReady,
    alreadyReady: cell.alreadyReady,
    overdue: cell.overdue,
    position: cell.alreadyReady + cell.willBeReady - cell.delivery,
    days,
    overdueDays,
    readyStock,
  };
}

function liveCountFor(line, crops, liveCountByPlant) {
  const plant = (crops || []).find((crop) => String(crop.plantId) === String(line.plantId));
  if (typeof liveCountByPlant === "function") return liveCountByPlant(plant?.plantName) || null;
  if (!liveCountByPlant) return null;
  return liveCountByPlant[plant?.plantName] || liveCountByPlant[line.plantId] || null;
}

function eachDay(fromYmd, toYmd) {
  const days = [];
  let cursor = moment(fromYmd, YMD, true);
  const end = moment(toYmd, YMD, true);
  while (cursor.isValid() && !cursor.isAfter(end, "day")) {
    days.push(cursor.format(YMD));
    cursor.add(1, "day");
  }
  return days;
}

/**
 * Period rows for banana, papaya, and watermelon.
 * Delivery before today rolls into the current window. Ready-on-or-before today
 * is ready now on the current window only. Later ready dates stay on their own day.
 */
export function buildDispatchSchedule({
  today,
  crops,
  orders,
  lines,
  sowings,
  liveCountByPlant,
  months = SCHEDULE_MONTHS,
  windowDays = DEFAULT_WINDOW_DAYS,
  split = "days",
}) {
  const bounds = scheduleBounds(today, months);
  const mode = parseScheduleSplit(split);
  if (!bounds) return { today: "", from: "", to: "", windowDays: parseScheduleWindowDays(windowDays), split: mode, crops: [] };
  const size = parseScheduleWindowDays(windowDays);
  const todayYear = Number(bounds.today.slice(0, 4));
  const periods = mode === "date" ? listDecades(bounds.from, bounds.to, todayYear) : listWindows(bounds.from, bounds.to, size, todayYear);
  const current = periods[0] || null;
  const cells = new Map();
  const daysByVariety = new Map();
  const overdueByVariety = new Map();
  const readyStockByVariety = new Map();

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
    if (!days.has(ymd)) days.set(ymd, { delivery: 0, willBeReady: 0, orders: [], stock: [] });
    return days.get(ymd);
  }

  function overdueFor(key, ymd) {
    if (!overdueByVariety.has(key)) overdueByVariety.set(key, new Map());
    const days = overdueByVariety.get(key);
    if (!days.has(ymd)) days.set(ymd, { delivery: 0, orders: [] });
    return days.get(ymd);
  }

  function pushReadyStock(key, entry) {
    if (!readyStockByVariety.has(key)) readyStockByVariety.set(key, []);
    readyStockByVariety.get(key).push(entry);
  }

  for (const order of orders || []) {
    const qty = SCHEDULE_DUE_SET.has(order.orderStatus) ? orderDueQty(order) : 0;
    const rawSubtypeId = String(order.subtypeId || order.plantSubtype || "");
    const subtypeId = scheduleSubtypeId(cropOf(order.plantId), rawSubtypeId);
    if (!qty || !order.plantId || !subtypeId) continue;
    ensureSubtype(order.plantId, subtypeId);
    const key = varietyKey(order.plantId, subtypeId);
    const ymd = ymdOf(order.deliveryDate);
    if (!ymd || ymd > bounds.to) continue;
    const shown = presentOrder(
      { ...order, ghTag: scheduleGhTag(subtypeNameOf(cropOf(order.plantId), rawSubtypeId)) },
      qty,
      ymd,
      bounds.today
    );
    if (ymd < bounds.from) {
      if (!current) continue;
      const cell = cellFor(current.key, key);
      cell.delivery += qty;
      cell.overdue += qty;
      const day = overdueFor(key, ymd);
      day.delivery += qty;
      day.orders.push(shown);
      continue;
    }
    const period = windowFor(ymd, periods);
    if (!period) continue;
    const cell = cellFor(period.key, key);
    cell.delivery += qty;
    if (ymd < bounds.today) cell.overdue += qty;
    const day = dayFor(key, ymd);
    day.delivery += qty;
    day.orders.push(shown);
  }

  function placeStock(plantId, subtypeId, ymd, qty, entry) {
    const rawSubtypeId = String(subtypeId || "");
    const ghTag = scheduleGhTag(subtypeNameOf(cropOf(plantId), rawSubtypeId));
    subtypeId = scheduleSubtypeId(cropOf(plantId), rawSubtypeId);
    if (!qty || !plantId || !subtypeId) return;
    ensureSubtype(plantId, subtypeId);
    const key = varietyKey(plantId, subtypeId);
    const stock = presentStock({ ...entry, plants: qty, readyDate: ymd || bounds.today, ghTag });
    if (!ymd || ymd <= bounds.today) {
      if (!current) return;
      cellFor(current.key, key).alreadyReady += qty;
      pushReadyStock(key, stock);
      return;
    }
    if (ymd > bounds.to) return;
    const period = windowFor(ymd, periods);
    if (!period) return;
    cellFor(period.key, key).willBeReady += qty;
    const day = dayFor(key, ymd);
    day.willBeReady += qty;
    day.stock.push(stock);
  }

  for (const line of lines || []) {
    const subtypeId = String(line.subtypeId || "");
    if (!line.plantId || !subtypeId || sowingPlantIds.has(String(line.plantId))) continue;
    placeStock(
      line.plantId,
      subtypeId,
      ymdOf(line.expectedReadyDate),
      lagwadBoardQty(line, liveCountFor(line, prepared, liveCountByPlant)),
      {
        kind: "lagwad",
        title: line.batchNumber ? `Batch ${line.batchNumber}` : "Lagwad",
        subtitle: line.shed || "",
        shed: line.shed || "",
      }
    );
  }

  // Sowing-allowed crops have no lagwad. Stock is plants still expected from the sowing, after mortality.
  for (const sowing of sowings || []) {
    const subtypeId = String(sowing.subtypeId || "");
    if (!sowingPlantIds.has(String(sowing.plantId))) continue;
    const sown = sowing.sowingDate || sowing.sowDay || "";
    placeStock(sowing.plantId, subtypeId, ymdOf(sowing.expectedReadyDate), Math.floor(Number(sowing.plants) || 0), {
      kind: "sowing",
      title: sowing.requestNumber || sowing.sowingName || "Sowing",
      subtitle: sown ? `Sown ${sown}` : "",
      shed: sowing.shedName || sowing.shed || "",
    });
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
          sowingAllowed: crop.sowingAllowed,
          key: varietyKey(crop.plantId, subtype.subtypeId),
        }))
      )
      .filter((variety) => periods.some((period) => hasPlants(cells.get(period.key)?.get(variety.key) || emptyCell())))
      .sort((a, b) => a.subtypeName.localeCompare(b.subtypeName) || a.plantName.localeCompare(b.plantName));

    const periodRows = periods
      .filter((period) => {
        if (!varieties.length) return false;
        if (period.key === current?.key) return true;
        return varieties.some((variety) => hasPlants(cells.get(period.key)?.get(variety.key) || emptyCell()));
      })
      .map((period) => {
        const byVariety = {};
        const span = eachDay(period.from, period.to);
        for (const variety of varieties) {
          const cell = cells.get(period.key)?.get(variety.key) || emptyCell();
          const days = span.map((date) => {
            const day = daysByVariety.get(variety.key)?.get(date) || { delivery: 0, willBeReady: 0, orders: [], stock: [] };
            return {
              date,
              label: dayLabel(date),
              delivery: day.delivery,
              willBeReady: day.willBeReady,
              alreadyReady: 0,
              overdue: 0,
              position: day.willBeReady - day.delivery,
              orders: day.orders,
              stock: day.stock,
            };
          });
          const overdueDays =
            period.key === current?.key
              ? [...(overdueByVariety.get(variety.key) || new Map()).entries()]
                  .sort((a, b) => a[0].localeCompare(b[0]))
                  .map(([date, day]) => ({
                    date,
                    label: dayLabel(date),
                    delivery: day.delivery,
                    willBeReady: 0,
                    alreadyReady: 0,
                    overdue: day.delivery,
                    position: -day.delivery,
                    orders: day.orders,
                    stock: [],
                  }))
              : [];
          const readyStock = period.key === current?.key ? readyStockByVariety.get(variety.key) || [] : [];
          byVariety[variety.key] = present(cell, days, overdueDays, readyStock);
        }
        return {
          key: period.key,
          from: period.from,
          to: period.to,
          label: period.label,
          current: period.key === current?.key,
          varieties: byVariety,
        };
      });

    payload.push({
      key: spec.key,
      label: spec.label,
      plantName: matches.length === 1 ? matches[0].plantName : spec.label,
      sowingAllowed: matches.some((crop) => crop.sowingAllowed),
      varieties: varieties.map(({ key, plantId, subtypeId, subtypeName, sowingAllowed }) => ({
        key,
        plantId,
        subtypeId,
        subtypeName,
        sowingAllowed,
      })),
      periods: periodRows,
    });
  }

  return { today: bounds.today, from: bounds.from, to: bounds.to, windowDays: size, split: mode, crops: payload };
}

export const WEEKEND_DISPATCH_STATUSES = ["DISPATCHED", "COMPLETED", "PARTIALLY_COMPLETED"];
