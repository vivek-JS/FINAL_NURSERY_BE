import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import { getIstTodayYmd, istDayBoundsFromYmd, parseYmdRange, ORDER_EXCLUDED_STATUSES } from "../utility/istOrderDateStats.js";
import { createShortTtlCache } from "../utility/shortTtlCache.js";
import { loadCapacityBoardPayload } from "../controllers/capacitySheet.controller.js";
import {
  buildAlerts,
  buildAttendance,
  buildBookings,
  buildCapacity,
  buildDispatch,
  buildSowing,
  viewOrder,
} from "../utility/opsHome.js";

const ORDER_FIELDS = [
  "orderId",
  "farmer",
  "dealer",
  "dealerOrder",
  "orderStatus",
  "vehicleLoaded",
  "numberOfPlants",
  "additionalPlants",
  "deliveryDate",
  "orderBookingDate",
  "plantName",
  "plantSubtype",
  "sowingDone",
  "sowingCoverSources.sowingDate",
  "sowingCoverSources.batchId",
  "sowingDispatchFrom.sowingDate",
  "sowingDispatchFrom.batchId",
  "sowBatchLinks.batchId",
  "plantLineItems.plantName",
  "plantLineItems.plantSubtype",
  "plantLineItems.plantNameSnapshot",
  "plantLineItems.plantSubtypeSnapshot",
  "payment.paymentTiming",
  "payment.paymentStatus",
  "payment.paidAmount",
].join(" ");

const LIST_CAP = 120;

function capList(pack) {
  const list = pack.list || [];
  return { ...pack, list: list.slice(0, LIST_CAP), truncated: list.length > LIST_CAP };
}

async function nameMaps(orders) {
  const farmerIds = [...new Set(orders.map((order) => String(order.farmer || "")).filter(Boolean))];
  const dealerIds = [...new Set(orders.filter((order) => order.dealerOrder).map((order) => String(order.dealer || "")).filter(Boolean))];
  const [farmers, dealers, plants] = await Promise.all([
    farmerIds.length ? Farmer.find({ _id: { $in: farmerIds } }).select("name").lean() : [],
    dealerIds.length ? User.find({ _id: { $in: dealerIds } }).select("name").lean() : [],
    PlantCms.find({})
      .select("name subtypes._id subtypes.name subtypes.plantReadyDays")
      .lean(),
  ]);
  const farmerName = new Map(farmers.map((row) => [String(row._id), row.name]));
  const dealerName = new Map(dealers.map((row) => [String(row._id), row.name]));
  const plantsByKey = new Map();
  for (const plant of plants) {
    for (const subtype of plant.subtypes || []) {
      plantsByKey.set(`${plant._id}|${subtype._id}`, {
        plantName: plant.name || "Crop",
        subtypeName: subtype.name || "",
        readyDays: Number(subtype.plantReadyDays) || 0,
      });
    }
  }
  return { farmerName, dealerName, plantsByKey };
}

async function batchMap(orders) {
  const ids = [];
  for (const order of orders) {
    for (const row of order.sowingCoverSources || []) if (row.batchId) ids.push(row.batchId);
    for (const row of order.sowingDispatchFrom || []) if (row.batchId) ids.push(row.batchId);
    for (const row of order.sowBatchLinks || []) if (row.batchId) ids.push(row.batchId);
  }
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) return new Map();
  const slots = await PlantSlot.find({ "sowingBatches._id": { $in: unique } })
    .select("sowingBatches._id sowingBatches.out sowingBatches.sowingDate")
    .lean();
  const map = new Map();
  for (const slot of slots) {
    for (const batch of slot.sowingBatches || []) {
      const id = String(batch._id || "");
      if (unique.includes(id)) map.set(id, { out: batch.out || "", sowingDate: batch.sowingDate || "" });
    }
  }
  return map;
}

function snapshotPlant(order) {
  const lines = order.plantLineItems || [];
  const line =
    lines.find(
      (row) =>
        String(row.plantName || "") === String(order.plantName || "") &&
        String(row.plantSubtype || "") === String(order.plantSubtype || "")
    ) || lines[0];
  return {
    plantName: String(line?.plantNameSnapshot || "").trim(),
    subtypeName: String(line?.plantSubtypeSnapshot || "").trim(),
    readyDays: 0,
  };
}

function decorate(orders, names, batches) {
  return orders.map((order) => {
    const plant = names.plantsByKey.get(`${order.plantName}|${order.plantSubtype}`) || snapshotPlant(order);
    const farmerName = order.dealerOrder
      ? names.dealerName.get(String(order.dealer || "")) || "Dealer"
      : names.farmerName.get(String(order.farmer || "")) || "Farmer";
    return viewOrder(
      order,
      {
        farmerName,
        plantName: plant.plantName || "Crop",
        subtypeName: plant.subtypeName || "",
      },
      plant.readyDays || 0,
      batches
    );
  });
}

const capacityCache = createShortTtlCache(60_000);
let capacityInflight = null;

function loadCapacityRows() {
  const hit = capacityCache.get("board");
  if (hit) return Promise.resolve(hit);
  if (!capacityInflight) {
    capacityInflight = loadCapacityBoardPayload()
      .then((board) => {
        const rows = board?.rows || [];
        capacityCache.set("board", rows);
        return rows;
      })
      .catch((error) => {
        console.error("[ops-home] capacity", error?.message || error);
        return capacityCache.get("board") || [];
      })
      .finally(() => {
        capacityInflight = null;
      });
  }
  return capacityInflight;
}

function shiftYmd(ymd, days) {
  const date = new Date(`${ymd}T12:00:00+05:30`);
  date.setUTCDate(date.getUTCDate() + days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
}

export async function fetchOpsHome({ startDate, endDate, today = getIstTodayYmd() } = {}) {
  const range = parseYmdRange(startDate || today, endDate || startDate || today);
  if (range.error) return { error: range.error, statusCode: 400 };

  const open = { orderStatus: { $nin: ORDER_EXCLUDED_STATUSES } };
  const sowFrom = istDayBoundsFromYmd(shiftYmd(today, -200)).start;
  const sowTo = istDayBoundsFromYmd(shiftYmd(today, 220)).end;
  const started = Date.now();
  const [deliveryOrders, bookingOrders, sowingOrders, attendanceRecords] = await Promise.all([
    Order.find({ ...open, deliveryDate: { $gte: range.rangeStart, $lte: range.rangeEnd } })
      .select(ORDER_FIELDS)
      .limit(3000)
      .lean(),
    Order.find({ ...open, orderBookingDate: { $gte: range.rangeStart, $lte: range.rangeEnd } })
      .select(ORDER_FIELDS)
      .limit(3000)
      .lean(),
    Order.find({
      sowingDone: { $ne: true },
      deliveryDate: { $gte: sowFrom, $lte: sowTo },
      orderStatus: { $nin: [...ORDER_EXCLUDED_STATUSES, "DISPATCHED", "COMPLETED"] },
    })
      .select(ORDER_FIELDS)
      .limit(3000)
      .lean(),
    GadVillageAttendance.find({ status: "approved", date: today }).select("section totalWorkers villages").lean(),
  ]);
  const cachedCapacity = capacityCache.get("board");
  const boardResult = cachedCapacity || [];

  const all = [...deliveryOrders, ...bookingOrders, ...sowingOrders];
  const [names, batches] = await Promise.all([nameMaps(all), batchMap(deliveryOrders)]);
  const dispatch = buildDispatch(decorate(deliveryOrders, names, batches));
  const bookings = buildBookings(decorate(bookingOrders, names, batches));
  const sowing = buildSowing(decorate(sowingOrders, names, batches), today);
  const attendance = buildAttendance(attendanceRecords);
  const capacity = buildCapacity(boardResult || []);
  const alerts = buildAlerts({ sowing, dispatch, attendance, capacity, bookings, today });
  if (!cachedCapacity) setTimeout(() => loadCapacityRows(), 0);
  console.log(
    "[ops-home]",
    Date.now() - started,
    "ms",
    "delivery",
    deliveryOrders.length,
    "booking",
    bookingOrders.length,
    "sowing",
    sowingOrders.length,
    "capacity",
    capacity.length
  );

  return {
    data: {
      today,
      startDate: range.startYmd,
      endDate: range.endYmd,
      alerts,
      alertSource: "rules",
      dispatch: {
        dispatched: capList(dispatch.dispatched),
        out: capList(dispatch.out),
        notOut: capList(dispatch.notOut),
      },
      bookings: {
        ...bookings,
        list: bookings.list.slice(0, LIST_CAP),
        truncated: bookings.list.length > LIST_CAP,
        varieties: bookings.varieties.map((row) => ({ ...row, list: row.list.slice(0, LIST_CAP) })),
      },
      attendance,
      sowing: {
        overdue: capList(sowing.overdue),
        today: capList(sowing.today),
        future: capList(sowing.future),
      },
      capacity,
    },
  };
}
