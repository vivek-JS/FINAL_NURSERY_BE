import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import { getIstTodayYmd, istDayBoundsFromYmd, parseYmdRange, ORDER_EXCLUDED_STATUSES } from "../utility/istOrderDateStats.js";
import {
  buildAlerts,
  buildAttendance,
  buildBookings,
  buildCapacity,
  buildDispatch,
  buildSecondaryOut,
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
  "sowingDoneAt",
  "sowingPartialCover.at",
  "sowingCoverSources.sowingDate",
  "sowingCoverSources.batchId",
  "sowingDispatchFrom.sowingDate",
  "sowingDispatchFrom.batchId",
  "sowBatchLinks.batchId",
  "dispatchHistory.date",
  "dispatchHistory.quantity",
  "statusChanges.newStatus",
  "statusChanges.createdAt",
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
  const [farmers, dealers, plantsByKeyMap] = await Promise.all([
    farmerIds.length ? Farmer.find({ _id: { $in: farmerIds } }).select("name").lean() : [],
    dealerIds.length ? User.find({ _id: { $in: dealerIds } }).select("name").lean() : [],
    plantsByKey(),
  ]);
  const farmerName = new Map(farmers.map((row) => [String(row._id), row.name]));
  const dealerName = new Map(dealers.map((row) => [String(row._id), row.name]));
  return { farmerName, dealerName, plantsByKey: plantsByKeyMap };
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

function decorate(orders, names, day, batchIds = new Set()) {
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
      null,
      {
        ...day,
        sowingAllowed: Boolean(plant.sowingAllowed),
        batchAssigned: batchIds.has(String(order._id)),
      }
    );
  });
}

async function secondaryOutLines(range) {
  try {
    return await PlantOutward.aggregate([
      { $match: { "secondaryOutward.secondaryOutwardDate": { $gte: range.rangeStart, $lte: range.rangeEnd } } },
      { $unwind: "$secondaryOutward" },
      { $match: { "secondaryOutward.secondaryOutwardDate": { $gte: range.rangeStart, $lte: range.rangeEnd } } },
      {
        $project: {
          _id: 0,
          id: "$secondaryOutward._id",
          orderId: "$secondaryOutward.linkedOrderId",
          plants: { $ifNull: ["$secondaryOutward.numberOfPlants", "$secondaryOutward.totalQuantity"] },
          shed: "$secondaryOutward.pollyhouse",
        },
      },
    ]).option({ maxTimeMS: 2000 });
  } catch (error) {
    console.error("[ops-home] secondary out", error?.message || error);
    return [];
  }
}

let plantCatalog = { at: 0, map: new Map() };

async function plantsByKey() {
  if (plantCatalog.map.size && Date.now() - plantCatalog.at < 10 * 60_000) return plantCatalog.map;
  const plants = await PlantCms.find({})
      .select("name sowingAllowed subtypes._id subtypes.name subtypes.plantReadyDays")
      .lean();
  const map = new Map();
  for (const plant of plants) {
    for (const subtype of plant.subtypes || []) {
      map.set(`${plant._id}|${subtype._id}`, {
        plantName: plant.name || "Crop",
        subtypeName: subtype.name || "",
        readyDays: Number(subtype.plantReadyDays) || 0,
        sowingAllowed: Boolean(plant.sowingAllowed),
      });
    }
  }
  plantCatalog = { at: Date.now(), map };
  return map;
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
  const [dispatchedOrders, bookingOrders, sowingOrders, attendanceRecords, outwardLines] = await Promise.all([
    Order.find({
      statusChanges: {
        $elemMatch: {
          newStatus: "DISPATCHED",
          createdAt: { $gte: range.rangeStart, $lte: range.rangeEnd },
        },
      },
    })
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
    secondaryOutLines(range),
  ]);
  const queried = Date.now();
  const outwardOrderIds = [...new Set(outwardLines.map((line) => String(line.orderId || "")).filter(Boolean))];
  const known = new Set(dispatchedOrders.map((order) => String(order._id)));
  const missingOutIds = outwardOrderIds.filter((id) => !known.has(id));
  const outwardOrders = missingOutIds.length
    ? await Order.find({ _id: { $in: missingOutIds } }).select(ORDER_FIELDS).limit(3000).lean()
    : [];
  const names = await nameMaps([...dispatchedOrders, ...outwardOrders, ...bookingOrders, ...sowingOrders]);
  const day = { start: range.startYmd, end: range.endYmd };
  const outwardViews = new Map(decorate([...dispatchedOrders, ...outwardOrders], names, {}).map((row) => [row.id, row]));
  const outPack = buildSecondaryOut(
    outwardLines.map((line) => ({
      id: line.id,
      orderId: line.orderId,
      plants: line.plants,
      shed: line.shed,
      order: line.orderId ? outwardViews.get(String(line.orderId)) : null,
    }))
  );
  const dispatch = buildDispatch(decorate(dispatchedOrders, names, day), outPack.list);
  const bookings = buildBookings(decorate(bookingOrders, names, {}));
  const sowing = buildSowing(decorate(sowingOrders, names, {}), today);
  const attendance = buildAttendance(attendanceRecords);
  const capacity = buildCapacity([]);
  const alerts = buildAlerts({ sowing, dispatch, attendance, capacity, bookings, today });
  console.log(
    "[ops-home]",
    Date.now() - started,
    "ms",
    "queries",
    queried - started,
    "dispatched",
    dispatchedOrders.length,
    "secondaryOut",
    outwardLines.length,
    "booking",
    bookingOrders.length,
    "sowing",
    sowingOrders.length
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
        sowing: capList(dispatch.sowing),
        batch: capList(dispatch.batch),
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
