import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import { getIstTodayYmd, parseYmdRange, ORDER_EXCLUDED_STATUSES } from "../utility/istOrderDateStats.js";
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
    PlantCms.find({}).select("name subtypes.name subtypes.plantReadyDays").lean(),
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

function decorate(orders, names, batches) {
  return orders.map((order) => {
    const plant = names.plantsByKey.get(`${order.plantName}|${order.plantSubtype}`) || {};
    const farmerName = order.dealerOrder
      ? names.dealerName.get(String(order.dealer || "")) || "Dealer"
      : names.farmerName.get(String(order.farmer || "")) || "Farmer";
    return viewOrder(order, { farmerName, ...plant }, plant.readyDays || 0, batches);
  });
}

export async function fetchOpsHome({ startDate, endDate, today = getIstTodayYmd() } = {}) {
  const range = parseYmdRange(startDate || today, endDate || startDate || today);
  if (range.error) return { error: range.error, statusCode: 400 };

  const open = { orderStatus: { $nin: ORDER_EXCLUDED_STATUSES } };
  const [deliveryOrders, bookingOrders, sowingOrders, attendanceRecords, boardResult] = await Promise.all([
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
      deliveryDate: { $ne: null },
      orderStatus: { $nin: [...ORDER_EXCLUDED_STATUSES, "DISPATCHED", "COMPLETED"] },
    })
      .select(ORDER_FIELDS)
      .limit(3000)
      .lean(),
    GadVillageAttendance.find({ status: "approved", date: today }).select("section totalWorkers villages").lean(),
    loadCapacityBoardPayload().catch((error) => {
      console.error("[ops-home] capacity", error?.message || error);
      return { rows: [] };
    }),
  ]);

  const all = [...deliveryOrders, ...bookingOrders, ...sowingOrders];
  const [names, batches] = await Promise.all([nameMaps(all), batchMap(deliveryOrders)]);
  const dispatch = buildDispatch(decorate(deliveryOrders, names, batches));
  const bookings = buildBookings(decorate(bookingOrders, names, batches));
  const sowing = buildSowing(decorate(sowingOrders, names, batches), today);
  const attendance = buildAttendance(attendanceRecords);
  const capacity = buildCapacity(boardResult?.rows || []);
  const alerts = buildAlerts({ sowing, dispatch, attendance, capacity, bookings, today });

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
