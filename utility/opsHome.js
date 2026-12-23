import moment from "moment";
import { excessReadyInWindow } from "./excessCoverWindow.js";
import {
  filterAttendanceVillages,
  isJunkVillageAttendanceRecord,
} from "../services/villageAttendanceParser.service.js";

const CLOSED = new Set(["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED", "DISPATCHED", "COMPLETED"]);
const ADVANCE_OK = new Set(["COLLECTED", "BANK_VERIFIED"]);

export function plantsOf(order) {
  return (Number(order?.numberOfPlants) || 0) + (Number(order?.additionalPlants) || 0);
}

export function istYmd(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const m = moment(value).utcOffset(330);
  return m.isValid() ? m.format("YYYY-MM-DD") : "";
}

export function ymdInRange(ymd, start, end) {
  return Boolean(ymd && start && end && ymd >= start && ymd <= end);
}

/** Office marked the order DISPATCHED on this day. */
export function orderIsDispatched(order, start, end) {
  if (!start || !end) return false;
  return (order?.statusChanges || []).some(
    (row) => row?.newStatus === "DISPATCHED" && ymdInRange(istYmd(row?.createdAt), start, end)
  );
}

export function dispatchedPlantsOnDay(order, start, end) {
  return orderIsDispatched(order, start, end) ? plantsOf(order) : 0;
}

export function hasAdvance(order) {
  return (order?.payment || []).some(
    (row) =>
      row?.paymentTiming === "advance" &&
      ADVANCE_OK.has(row?.paymentStatus) &&
      Number(row?.paidAmount) > 0
  );
}

export function advanceAmount(order) {
  return (order?.payment || []).reduce((sum, row) => {
    if (row?.paymentTiming !== "advance" || !ADVANCE_OK.has(row?.paymentStatus)) return sum;
    return sum + (Number(row?.paidAmount) || 0);
  }, 0);
}

export function sowByYmd(deliveryYmd, readyDays) {
  if (!deliveryYmd) return "";
  const days = Math.max(0, Number(readyDays) || 0);
  return moment(deliveryYmd, "YYYY-MM-DD").subtract(days, "days").format("YYYY-MM-DD");
}

export function sowingBucket(sowBy, today) {
  if (!sowBy || !today) return null;
  if (sowBy < today) return "overdue";
  if (sowBy === today) return "today";
  return "future";
}

/** Ready, Ready - 01/12, Ready Fresh, and Ready Pingat are plants already in hand. Plain Fresh is not. */
export function isAlreadyReadySowingName(name) {
  const text = String(name || "").trim();
  if (!text) return false;
  if (/^ready(\s*-\s*\d{1,2}\/\d{1,2})?$/i.test(text)) return true;
  if (/ready\s*fresh/i.test(text)) return true;
  return /pingat/i.test(text);
}

function readyYmd(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const dmy = /^(\d{2})-(\d{2})-(\d{4})/.exec(text);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return istYmd(value);
}

/** Ready date minus delivery date, in days. Null when the ready date is missing. */
export function coverOffset(source, deliveryYmd) {
  const ready = readyYmd(source?.plantReadyDate);
  if (ready && deliveryYmd) return moment(ready, "YYYY-MM-DD").diff(moment(deliveryYmd, "YYYY-MM-DD"), "days");
  if (source?.plantReadyDate && Number.isFinite(Number(source.offsetDays))) return Number(source.offsetDays);
  return null;
}

/** Outside −12/+3, or ±40 for Papaya. The wide +15 window sits outside −12/+3. */
export function readyGapFar(offsetDays, plantName) {
  const offset = Number(offsetDays);
  if (!Number.isFinite(offset)) return false;
  const papaya = /papaya/i.test(String(plantName || ""));
  return !excessReadyInWindow(offset, papaya ? 40 : 3, papaya ? 40 : 12);
}

function normalizeCovers(order) {
  return (order?.sowingCoverSources || []).map((src) => ({
    batchId: String(src?.batchId || ""),
    requestNumber: String(src?.requestNumber || ""),
    sowingRequestId: String(src?.sowingRequestId || ""),
    plants: Number(src?.plants) || 0,
    plantReadyDate: src?.plantReadyDate || "",
    offsetDays: Number(src?.offsetDays) || 0,
    sowingName: String(src?.sowingName || ""),
    readyPlants: src?.readyPlants === true,
  }));
}

/** Latest cancel or temporary cancel inside the selected days. Rejected is ignored. */
export function cancelFact(order, start, end) {
  if (!start || !end) return null;
  const changes = (order?.statusChanges || []).filter(
    (row) =>
      (row?.newStatus === "CANCELLED" || row?.newStatus === "TEMPORARY_CANCELLED") &&
      ymdInRange(istYmd(row?.createdAt), start, end)
  );
  const change = changes[changes.length - 1];
  if (!change) return null;
  const reason = String(change.reason || "").trim() || String(change.notes || "").trim();
  return {
    tag: change.newStatus === "TEMPORARY_CANCELLED" ? "Temp" : "Cancel",
    reason,
  };
}

function sumPlants(rows) {
  return rows.reduce((sum, row) => sum + (Number(row.plants) || 0), 0);
}

function byVariety(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = `${row.plantId}|${row.subtypeId}`;
    let group = map.get(key);
    if (!group) {
      group = {
        plantId: row.plantId,
        subtypeId: row.subtypeId,
        plantName: row.plantName,
        subtypeName: row.subtypeName,
        orders: 0,
        plants: 0,
        advanceOrders: 0,
        list: [],
      };
      map.set(key, group);
    }
    group.orders += 1;
    group.plants += Number(row.plants) || 0;
    if (row.advance) group.advanceOrders += 1;
    group.list.push(row);
  }
  return [...map.values()].sort((a, b) => b.plants - a.plants || a.plantName.localeCompare(b.plantName));
}

function pack(rows) {
  return { orders: rows.length, plants: sumPlants(rows), list: rows };
}

export function viewOrder(order, names, readyDays, _batchById, day = {}) {
  const deliveryYmd = istYmd(order.deliveryDate);
  const start = day.start || "";
  const end = day.end || "";
  const cancel = cancelFact(order, start, end);
  return {
    id: String(order._id || order.id || ""),
    orderId: order.orderId ?? "",
    farmerName: names?.farmerName || "Farmer",
    plantId: String(order.plantName || ""),
    subtypeId: String(order.plantSubtype || ""),
    plantName: names?.plantName || "Crop",
    subtypeName: names?.subtypeName || "",
    village: names?.village || "",
    taluka: names?.taluka || "",
    plants: plantsOf(order),
    dispatchedPlants: dispatchedPlantsOnDay(order, start, end),
    status: order.orderStatus || "",
    deliveryYmd,
    bookingYmd: istYmd(order.orderBookingDate),
    advance: hasAdvance(order),
    advanceAmount: advanceAmount(order),
    sowBy: sowByYmd(deliveryYmd, readyDays),
    sowingDone: Boolean(order.sowingDone),
    sowingAllowed: day.sowingAllowed === true,
    covers: normalizeCovers(order),
    partialPlants: (order?.sowingPartialCover || []).reduce((sum, row) => sum + (Number(row?.plants) || 0), 0),
    leftover: order?.leftoverFromIncomplete === true,
    cancelTag: cancel?.tag || "",
    cancelReason: cancel?.reason || "",
    dispatched: orderIsDispatched(order, start, end),
    out: false,
  };
}

function outInstance(line, plants, index) {
  const orderId = String(line.orderId || "");
  const view = line.order || {};
  return {
    id: String(line.id || `out-${index}`),
    orderId: view.orderId || "",
    farmerName: view.farmerName || line.shed || (orderId ? "Farmer" : "Secondary out"),
    plantId: view.plantId || "",
    subtypeId: view.subtypeId || "",
    plantName: view.plantName || line.plantName || (orderId ? "Crop" : "Secondary out"),
    subtypeName: view.subtypeName || line.subtypeName || "",
    village: view.village || "",
    taluka: view.taluka || "",
    bookingYmd: view.bookingYmd || "",
    plants,
    status: "OUT",
    vehicleNumber: String(line.vehicleNumber || "").trim(),
    driverName: String(line.driverName || "").trim(),
    shed: line.shed || "",
  };
}

/** Secondary outward lines. Orders stay grouped; vehicles keep every load. */
export function buildSecondaryOut(lines) {
  const byOrder = new Map();
  const loose = [];
  const byVehicle = new Map();
  let index = 0;
  for (const line of lines || []) {
    const plants = Number(line.plants) || 0;
    if (plants <= 0) continue;
    const instance = outInstance(line, plants, index);
    index += 1;
    const orderKey = String(line.orderId || "");
    if (!orderKey) loose.push(instance);
    else {
      const existing = byOrder.get(orderKey);
      if (existing) existing.plants += plants;
      else byOrder.set(orderKey, { ...instance, id: orderKey });
    }
    const vehicleKey = instance.vehicleNumber || "No vehicle";
    let vehicle = byVehicle.get(vehicleKey);
    if (!vehicle) {
      vehicle = {
        vehicleNumber: instance.vehicleNumber,
        driverName: instance.driverName,
        plants: 0,
        orders: 0,
        orderIds: new Set(),
        instances: [],
      };
      byVehicle.set(vehicleKey, vehicle);
    }
    if (!vehicle.driverName && instance.driverName) vehicle.driverName = instance.driverName;
    vehicle.plants += plants;
    vehicle.instances.push(instance);
    if (orderKey) vehicle.orderIds.add(orderKey);
  }
  const vehicles = [...byVehicle.values()]
    .map((row) => ({
      vehicleNumber: row.vehicleNumber,
      driverName: row.driverName,
      plants: row.plants,
      orders: row.orderIds.size || row.instances.length,
      instances: row.instances,
    }))
    .sort((a, b) => b.plants - a.plants || a.vehicleNumber.localeCompare(b.vehicleNumber));
  return { ...pack([...byOrder.values(), ...loose].sort((a, b) => b.plants - a.plants)), vehicles };
}

export function buildDispatch(rows, outRows = []) {
  const dispatched = rows
    .filter((row) => row.dispatched)
    .map((row) => ({ ...row, plants: row.dispatchedPlants || row.plants }));
  return {
    dispatched: pack(dispatched),
    sowing: pack([]),
    batch: pack([]),
    out: pack(outRows),
    notOut: pack([]),
  };
}

export function buildBookings(rows) {
  const advance = rows.filter((row) => row.advance);
  return {
    orders: rows.length,
    plants: sumPlants(rows),
    advanceOrders: advance.length,
    advanceAmount: advance.reduce((sum, row) => sum + (row.advanceAmount || 0), 0),
    varieties: byVariety(rows),
    list: rows,
  };
}

const ATTENDANCE = [
  { key: "gad", label: "Gad", section: "secondary" },
  { key: "primary", label: "Primary", section: "primary" },
  { key: "machine", label: "Machine", section: "machine" },
];

/** Telecaller day stats. Talked with is farmers reached, not no-answer attempts. */
export function buildCallCenter({ outcomes = [], messages = [] } = {}) {
  const talked = new Set();
  let callsDone = 0;
  let noAnswer = 0;
  for (const row of outcomes) {
    const count = Math.max(0, Number(row.calls) || 0);
    callsDone += count;
    if (row.outcome === "NO_ANSWER") {
      noAnswer += count;
      continue;
    }
    for (const id of row.farmers || []) {
      if (id) talked.add(String(id));
    }
  }
  let whatsapp = 0;
  let sms = 0;
  for (const row of messages) {
    if (row.status && row.status !== "SENT") continue;
    const count = Math.max(0, Number(row.count) || 0);
    if (String(row.channel || "").toUpperCase() === "SMS") sms += count;
    else whatsapp += count;
  }
  return {
    callsDone,
    talkedWith: talked.size,
    noAnswer,
    messagesSent: whatsapp + sms,
    whatsapp,
    sms,
  };
}

export function buildAttendance(records) {
  return ATTENDANCE.map((section) => {
    const rows = (records || []).filter(
      (row) => row.section === section.section && row.status !== "rejected" && !isJunkVillageAttendanceRecord(row)
    );
    const villages = new Map();
    let workers = 0;
    for (const row of rows) {
      workers += Number(row.totalWorkers) || 0;
      for (const village of filterAttendanceVillages(row.villages)) {
        const name = String(village.villageName || "").trim();
        if (!name) continue;
        villages.set(name, (villages.get(name) || 0) + (Number(village.count) || 0));
      }
    }
    return {
      ...section,
      workers,
      villages: [...villages.entries()]
        .map(([villageName, count]) => ({ villageName, count }))
        .sort((a, b) => b.count - a.count || a.villageName.localeCompare(b.villageName)),
    };
  });
}

function packBucket(rows) {
  return { ...pack(rows), varieties: byVariety(rows) };
}

export function buildSowing(rows, today) {
  const buckets = { overdue: [], today: [], future: [] };
  for (const row of rows) {
    if (!row.sowingAllowed || row.sowingDone || CLOSED.has(row.status) || !row.plants) continue;
    const bucket = sowingBucket(row.sowBy, today);
    if (!bucket) continue;
    buckets[bucket].push(row);
  }
  return {
    overdue: packBucket(buckets.overdue),
    today: packBucket(buckets.today),
    future: packBucket(buckets.future),
  };
}

export function applySowingNames(rows, entries) {
  const byBatch = new Map();
  const byRequest = new Map();
  for (const entry of entries || []) {
    const info = { sowingName: entry.sowingName || "", readyPlants: entry.readyPlants === true };
    if (entry.sourceBatchId) byBatch.set(String(entry.sourceBatchId), info);
    if (entry.requestNumber) byRequest.set(String(entry.requestNumber), info);
    if (entry.sowingRequestId) byRequest.set(String(entry.sowingRequestId), info);
  }
  return (rows || []).map((row) => ({
    ...row,
    covers: (row.covers || []).map((cover) => {
      const info = byBatch.get(cover.batchId) || byRequest.get(cover.requestNumber) || byRequest.get(cover.sowingRequestId);
      if (!info) return cover;
      return { ...cover, sowingName: info.sowingName || cover.sowingName, readyPlants: info.readyPlants || cover.readyPlants };
    }),
  }));
}

export function buildCancelled(rows) {
  const varieties = byVariety(rows).map((group) => {
    const reasons = [];
    const seen = new Set();
    for (const row of group.list) {
      const text = String(row.cancelReason || "").trim() || "No reason written";
      if (seen.has(text)) continue;
      seen.add(text);
      reasons.push(text);
    }
    return {
      ...group,
      reasons,
      reasonNote: reasons.slice(0, 2).join(" · "),
      tags: [...new Set(group.list.map((row) => row.cancelTag).filter(Boolean))],
    };
  });
  return { orders: rows.length, plants: sumPlants(rows), varieties, list: rows };
}

/** Variety rows. Now-ready is the current slot's free net. Upcoming is later free cells. */
export function buildCapacity(boardRows) {
  return (boardRows || [])
    .map((row) => {
      const nowReady = Math.max(0, Number(row.now?.net) || 0);
      const upcoming = (row.cells || []).reduce((sum, cell) => sum + Math.max(0, Number(cell?.net) || 0), 0);
      const next = (row.cells || []).find((cell) => Number(cell?.net) > 0);
      return {
        plantId: String(row.plantId || ""),
        subtypeId: String(row.subtypeId || ""),
        plantName: row.plantName || "Crop",
        subtypeName: row.subtypeName || "",
        nowReady,
        upcoming,
        nextReady: next?.startDay || next?.endDay || "",
      };
    })
    .filter((row) => row.nowReady > 0 || row.upcoming > 0)
    .sort((a, b) => b.nowReady - a.nowReady || a.plantName.localeCompare(b.plantName));
}

function daysLate(sowBy, today) {
  if (!sowBy || !today || sowBy >= today) return 0;
  return moment(today, "YYYY-MM-DD").diff(moment(sowBy, "YYYY-MM-DD"), "days");
}

function varietyLabel(row) {
  return row.subtypeName ? `${row.plantName} ${row.subtypeName}` : row.plantName;
}

const fmtCount = (value) => Math.round(Number(value) || 0).toLocaleString("en-IN");

function stillOpen(row) {
  return !CLOSED.has(row?.status);
}

function coverIsHandReady(cover) {
  return isAlreadyReadySowingName(cover?.sowingName) || cover?.readyPlants === true;
}

function rowHandReady(row) {
  return (row.covers || []).some(coverIsHandReady);
}

function deliveryPassed(row, today) {
  return Boolean(row?.deliveryYmd && today && row.deliveryYmd <= today);
}

function rowFarGap(row) {
  let worst = null;
  for (const cover of row.covers || []) {
    const gap = coverOffset(cover, row.deliveryYmd);
    if (gap == null || !readyGapFar(gap, row.plantName)) continue;
    if (worst == null || Math.abs(gap) > Math.abs(worst)) worst = gap;
  }
  return worst;
}

function lineFrom(group, extra) {
  return {
    plantId: group.plantId,
    subtypeId: group.subtypeId,
    plants: group.plants,
    orders: group.orders,
    list: group.list,
    ...extra,
  };
}

/** One line per urgent fact. Rules are the facts. Capacity is not guessed from an empty board. */
export function buildAlerts({
  sowing,
  dispatch,
  attendance,
  today,
  covered = [],
  dispatchedUnsown = [],
  cancelled,
  deliveryOpen = [],
}) {
  const lines = [];
  for (const bucket of ["overdue", "today"]) {
    const groups = sowing?.[bucket]?.varieties || byVariety(sowing?.[bucket]?.list || []);
    for (const group of groups) {
      const oldest = (group.list || []).reduce(
        (min, row) => (row.sowBy && row.sowBy < min ? row.sowBy : min),
        group.list?.[0]?.sowBy || today
      );
      const late = daysLate(oldest, today);
      lines.push(
        lineFrom(group, {
          tone: bucket === "overdue" ? "rose" : "amber",
          kind: "sowing",
          bucket,
          gapDays: bucket === "overdue" ? late : 0,
          text:
            bucket === "overdue"
              ? `Sowing overdue: ${varietyLabel(group)} ${fmtCount(group.plants)} plants, ${late} days late.`
              : `Sow today: ${varietyLabel(group)} ${fmtCount(group.plants)} plants.`,
        })
      );
    }
  }

  const openCovered = (covered || []).filter(stillOpen);
  const readyBooked = openCovered.filter((row) => rowHandReady(row) && !deliveryPassed(row, today));
  const readyLate = openCovered.filter((row) => rowHandReady(row) && deliveryPassed(row, today));
  const sowLate = openCovered.filter(
    (row) => deliveryPassed(row, today) && !rowHandReady(row) && (row.sowingDone || (row.covers || []).length)
  );
  const partial = openCovered.filter((row) => !row.sowingDone && row.partialPlants > 0);
  const leftover = openCovered.filter((row) => row.leftover);
  const far = openCovered.filter((row) => rowFarGap(row) != null);

  for (const group of byVariety(readyBooked)) {
    lines.push(
      lineFrom(group, {
        tone: "amber",
        kind: "ready_sowing_booked",
        text: `${varietyLabel(group)} booked from Ready stock, ${fmtCount(group.plants)} plants not dispatched. Rope mothi hou shaktat.`,
      })
    );
  }
  for (const group of byVariety(readyLate)) {
    lines.push(
      lineFrom(group, {
        tone: "rose",
        kind: "ready_cover_late",
        text: `${varietyLabel(group)} ready cover not dispatched, ${fmtCount(group.plants)} plants. Rope mothi hou shaktat.`,
      })
    );
  }
  for (const group of byVariety(far)) {
    const gap = (group.list || []).reduce((worst, row) => {
      const next = rowFarGap(row);
      if (next == null) return worst;
      if (worst == null || Math.abs(next) > Math.abs(worst)) return next;
      return worst;
    }, null);
    const way = gap < 0 ? "before" : "after";
    lines.push(
      lineFrom(group, {
        tone: "amber",
        kind: "ready_gap_far",
        gapDays: gap,
        text: `Ready date is ${Math.abs(gap)} days ${way} delivery for ${varietyLabel(group)}, ${fmtCount(group.plants)} plants.`,
      })
    );
  }
  for (const group of byVariety(sowLate)) {
    lines.push(
      lineFrom(group, {
        tone: "rose",
        kind: "sowing_cover_late",
        text: `${varietyLabel(group)} sowing covered and not dispatched, ${fmtCount(group.plants)} plants. Make komb and check every 3–4 hours.`,
      })
    );
  }
  for (const group of byVariety(partial)) {
    lines.push(
      lineFrom(group, {
        tone: "amber",
        kind: "sowing_partial",
        text: `Partial sow: ${varietyLabel(group)} ${fmtCount(group.plants)} plants still need a full sow.`,
      })
    );
  }
  for (const group of byVariety(leftover)) {
    lines.push(
      lineFrom(group, {
        tone: "amber",
        kind: "sowing_leftover",
        text: `Leftover sow: ${varietyLabel(group)} ${fmtCount(group.plants)} plants still need a new request.`,
      })
    );
  }

  const unsown = (dispatchedUnsown || []).filter(
    (row) => row.sowingAllowed && !row.sowingDone && !(row.covers || []).length && !(row.partialPlants > 0)
  );
  for (const group of byVariety(unsown)) {
    lines.push(
      lineFrom(group, {
        tone: "rose",
        kind: "dispatched_unsown",
        text: `Dispatched without sowing or excess: ${varietyLabel(group)} ${fmtCount(group.plants)} plants. Other orders of this variety may be short.`,
      })
    );
  }

  for (const group of cancelled?.varieties || []) {
    const reason = group.reasonNote || "No reason written";
    lines.push(
      lineFrom(group, {
        tone: "rose",
        kind: "cancelled",
        reason: reason === "No reason written" ? "" : reason,
        text: `Cancelled: ${varietyLabel(group)} ${group.orders} orders, ${fmtCount(group.plants)} plants. Reason: ${reason}.`,
      })
    );
  }

  const openDelivery = (deliveryOpen || []).filter(stillOpen);
  for (const group of byVariety(openDelivery)) {
    lines.push(
      lineFrom(group, {
        tone: "amber",
        kind: "delivery_open",
        text: `Delivery still open: ${varietyLabel(group)} ${fmtCount(group.plants)} plants, ${group.orders} orders.`,
      })
    );
  }

  const outIds = new Set();
  for (const row of dispatch?.out?.list || []) {
    if (row.orderId) outIds.add(String(row.orderId));
    if (row.id) outIds.add(String(row.id));
  }
  const missingOut = (dispatch?.dispatched?.list || []).filter((row) => !outIds.has(String(row.id)));
  if (missingOut.length) {
    const plants = sumPlants(missingOut);
    lines.push({
      tone: "amber",
      kind: "dispatched_no_out",
      plants,
      orders: missingOut.length,
      list: missingOut,
      text: `Dispatched ${fmtCount(plants)} plants with no secondary out yet.`,
    });
  }

  for (const section of attendance || []) {
    if (!section.workers) {
      lines.push({
        tone: "stone",
        kind: "attendance",
        section: section.key,
        text: `${section.label}: none reported today.`,
      });
    }
  }
  return lines;
}
