import moment from "moment";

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

function filled(value) {
  return String(value || "").trim() !== "";
}

/** Office dispatch. Status only — a dispatched order is not automatically Out. */
export function orderIsDispatched(order) {
  return order?.orderStatus === "DISPATCHED" || order?.orderStatus === "COMPLETED";
}

/**
 * Out is the sowing batch. A leave day (`sowingBatches.out`) or a sowing date
 * on the batch or on the order's cover / dispatch link. Loaded alone is not Out.
 */
export function orderIsOut(order, batchById = new Map()) {
  const covers = order?.sowingCoverSources || [];
  const froms = order?.sowingDispatchFrom || [];
  if (covers.some((row) => filled(row?.sowingDate))) return true;
  if (froms.some((row) => filled(row?.sowingDate))) return true;
  const ids = [
    ...covers.map((row) => row?.batchId),
    ...froms.map((row) => row?.batchId),
    ...(order?.sowBatchLinks || []).map((row) => row?.batchId),
  ];
  for (const id of ids) {
    const batch = batchById.get(String(id || ""));
    if (batch && (filled(batch.out) || filled(batch.sowingDate))) return true;
  }
  return false;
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

export function viewOrder(order, names, readyDays, batchById) {
  const deliveryYmd = istYmd(order.deliveryDate);
  return {
    id: String(order._id || order.id || ""),
    orderId: order.orderId ?? "",
    farmerName: names?.farmerName || "Farmer",
    plantId: String(order.plantName || ""),
    subtypeId: String(order.plantSubtype || ""),
    plantName: names?.plantName || "Crop",
    subtypeName: names?.subtypeName || "",
    plants: plantsOf(order),
    status: order.orderStatus || "",
    deliveryYmd,
    bookingYmd: istYmd(order.orderBookingDate),
    advance: hasAdvance(order),
    advanceAmount: advanceAmount(order),
    sowBy: sowByYmd(deliveryYmd, readyDays),
    sowingDone: Boolean(order.sowingDone),
    dispatched: orderIsDispatched(order),
    out: orderIsOut(order, batchById),
  };
}

export function buildDispatch(rows) {
  return {
    dispatched: pack(rows.filter((row) => row.dispatched)),
    out: pack(rows.filter((row) => row.out)),
    notOut: pack(rows.filter((row) => !row.out)),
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

export function buildAttendance(records) {
  return ATTENDANCE.map((section) => {
    const rows = (records || []).filter((row) => row.section === section.section && row.status !== "rejected");
    const villages = new Map();
    let workers = 0;
    for (const row of rows) {
      workers += Number(row.totalWorkers) || 0;
      for (const village of row.villages || []) {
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

export function buildSowing(rows, today) {
  const buckets = { overdue: [], today: [], future: [] };
  for (const row of rows) {
    if (row.sowingDone || CLOSED.has(row.status) || !row.plants) continue;
    const bucket = sowingBucket(row.sowBy, today);
    if (!bucket) continue;
    buckets[bucket].push(row);
  }
  return {
    overdue: pack(buckets.overdue),
    today: pack(buckets.today),
    future: pack(buckets.future),
  };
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

/** One line per urgent fact. No cap of four. */
export function buildAlerts({ sowing, dispatch, attendance, capacity, bookings, today }) {
  const lines = [];
  for (const group of byVariety(sowing?.overdue?.list || [])) {
    const oldest = group.list.reduce((min, row) => (row.sowBy && row.sowBy < min ? row.sowBy : min), group.list[0]?.sowBy || today);
    const late = daysLate(oldest, today);
    lines.push({
      tone: "rose",
      kind: "sowing",
      bucket: "overdue",
      text: `Sowing overdue: ${varietyLabel(group)} ${group.plants.toLocaleString("en-IN")} plants, ${late} days late.`,
    });
  }
  const notOut = dispatch?.notOut;
  if ((notOut?.plants || 0) > 0) {
    const names = (notOut.list || [])
      .slice(0, 2)
      .map((row) => row.farmerName)
      .filter(Boolean)
      .join(", ");
    lines.push({
      tone: "amber",
      kind: "out",
      text: `Not out: ${notOut.plants.toLocaleString("en-IN")} plants are still on the batch${names ? ` (${names})` : ""}.`,
    });
  }
  const dispatchedNotOut = (dispatch?.dispatched?.list || []).filter((row) => !row.out);
  if (dispatchedNotOut.length) {
    const plants = sumPlants(dispatchedNotOut);
    lines.push({
      tone: "amber",
      kind: "dispatched",
      text: `Dispatched ${plants.toLocaleString("en-IN")} plants, batch not out yet.`,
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
  const ready = new Map((capacity || []).map((row) => [`${row.plantId}|${row.subtypeId}`, row]));
  for (const group of bookings?.varieties || []) {
    const stock = ready.get(`${group.plantId}|${group.subtypeId}`);
    const nowReady = stock?.nowReady || 0;
    if (group.plants > nowReady) {
      lines.push({
        tone: "emerald",
        kind: "capacity",
        plantId: group.plantId,
        subtypeId: group.subtypeId,
        text: `${varietyLabel(group)}: booked ${group.plants.toLocaleString("en-IN")}, now ready ${nowReady.toLocaleString("en-IN")}.`,
      });
    }
  }
  return lines;
}
