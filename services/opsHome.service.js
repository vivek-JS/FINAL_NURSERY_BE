import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import Dispatch from "../models/dispatch.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import CallTask from "../models/callTask.model.js";
import CropPlan from "../models/cropPlan.model.js";
import DoseMessageLog from "../models/doseMessageLog.model.js";
import Village from "../models/village.model.js";
import { getIstTodayYmd, istDayBoundsFromYmd, parseYmdRange, ORDER_EXCLUDED_STATUSES } from "../utility/istOrderDateStats.js";
import {
  applySowingNames,
  buildAlerts,
  buildAttendance,
  buildBookings,
  buildCallCenter,
  buildCancelled,
  buildCapacity,
  buildDispatch,
  buildSecondaryOut,
  buildSowing,
  viewOrder,
} from "../utility/opsHome.js";
import { askOpsHomeOpenRouter, buildOpsHomeBrief, mergeOpsHomeAlerts } from "../utility/opsHomeAskBrief.js";
import { readOpsHomeIntel, saveOpsHomeIntel } from "../utility/opsHomeIntelCache.js";
import { getFarmerVisitBoard } from "./farmerVisitSummary.service.js";
import { getSalesCommitmentBoard } from "./salesCommitmentWhatsapp.service.js";
import { getHardeningDailyStats } from "./whatsappHardeningDailyStatsInbound.service.js";
import { emptyHardeningDailyStats } from "./hardeningDailyStatsParser.service.js";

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
  "sowingPartialCover.plants",
  "sowingCoverSources.sowingDate",
  "sowingCoverSources.batchId",
  "sowingCoverSources.plantReadyDate",
  "sowingCoverSources.offsetDays",
  "sowingCoverSources.plants",
  "sowingCoverSources.requestNumber",
  "sowingCoverSources.sowingRequestId",
  "leftoverFromIncomplete",
  "sowingDispatchFrom.sowingDate",
  "sowingDispatchFrom.batchId",
  "sowBatchLinks.batchId",
  "dispatchHistory.date",
  "dispatchHistory.quantity",
  "statusChanges.newStatus",
  "statusChanges.createdAt",
  "statusChanges.reason",
  "statusChanges.notes",
  "plantLineItems.plantName",
  "plantLineItems.plantSubtype",
  "plantLineItems.plantNameSnapshot",
  "plantLineItems.plantSubtypeSnapshot",
  "payment.paymentTiming",
  "payment.paymentStatus",
  "payment.paidAmount",
  "orderFor.village",
  "orderFor.taluka",
  "orderFor.talukaName",
].join(" ");

const LIST_CAP = 120;

function capList(pack) {
  const list = pack.list || [];
  return {
    ...pack,
    list: list.slice(0, LIST_CAP).map(publicOrder),
    vehicles: (pack.vehicles || []).map((row) => ({
      ...row,
      instances: (row.instances || []).slice(0, LIST_CAP).map(publicOrder),
    })),
    truncated: list.length > LIST_CAP,
  };
}

function capVarieties(rows) {
  return (rows || []).map((row) => ({ ...row, list: (row.list || []).slice(0, LIST_CAP).map(publicOrder) }));
}

function publicOrder(row) {
  return {
    id: row.id,
    orderId: row.orderId,
    farmerName: row.farmerName,
    plantId: row.plantId,
    subtypeId: row.subtypeId,
    plantName: row.plantName,
    subtypeName: row.subtypeName,
    plants: row.plants,
    status: row.status,
    advance: row.advance,
    advanceAmount: row.advanceAmount,
    sowBy: row.sowBy,
    deliveryYmd: row.deliveryYmd,
    dispatched: row.dispatched,
    out: row.out,
    cancelReason: row.cancelReason || "",
    cancelTag: row.cancelTag || "",
    bookingYmd: row.bookingYmd || "",
    village: row.village || "",
    taluka: row.taluka || "",
    vehicleNumber: row.vehicleNumber || "",
    driverName: row.driverName || "",
    shed: row.shed || "",
  };
}

function publicAlerts(alerts) {
  return (alerts || []).map((row) => ({
    ...row,
    list: (row.list || []).slice(0, LIST_CAP).map(publicOrder),
  }));
}

function isObjectId(value) {
  return /^[a-f\d]{24}$/i.test(String(value || ""));
}

async function nameMaps(orders) {
  const farmerIds = [...new Set(orders.map((order) => String(order.farmer || "")).filter(Boolean))];
  const dealerIds = [...new Set(orders.filter((order) => order.dealerOrder).map((order) => String(order.dealer || "")).filter(Boolean))];
  const [farmers, dealers, plantsByKeyMap] = await Promise.all([
    farmerIds.length ? Farmer.find({ _id: { $in: farmerIds } }).select("name village talukaName").lean() : [],
    dealerIds.length ? User.find({ _id: { $in: dealerIds } }).select("name").lean() : [],
    plantsByKey(),
  ]);
  const villageIds = [...new Set(farmers.map((row) => String(row.village || "")).filter(isObjectId))];
  const villages = villageIds.length ? await Village.find({ _id: { $in: villageIds } }).select("village").lean() : [];
  const villageName = new Map(villages.map((row) => [String(row._id), row.village]));
  const farmerName = new Map(farmers.map((row) => [String(row._id), row.name]));
  const farmerPlace = new Map(
    farmers.map((row) => {
      const raw = String(row.village || "");
      const named = villageName.get(raw) || (isObjectId(raw) ? "" : raw);
      return [String(row._id), { village: named, taluka: row.talukaName || "" }];
    })
  );
  const dealerName = new Map(dealers.map((row) => [String(row._id), row.name]));
  return { farmerName, dealerName, farmerPlace, plantsByKey: plantsByKeyMap };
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
    const place = names.farmerPlace?.get(String(order.farmer || "")) || {};
    const bookedFor = order.orderFor || {};
    const bookedVillage = String(bookedFor.village || "").trim();
    return viewOrder(
      order,
      {
        farmerName,
        plantName: plant.plantName || "Crop",
        subtypeName: plant.subtypeName || "",
        village: (isObjectId(bookedVillage) ? "" : bookedVillage) || place.village || "",
        taluka: String(bookedFor.talukaName || bookedFor.taluka || "").trim() || place.taluka || "",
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

function callReason(outcome, notes) {
  const written = String(notes || "").trim();
  if (written) return written;
  if (outcome === "NO_ANSWER") return "No answer";
  if (outcome === "CALL_LATER") return "Call later";
  if (outcome === "NOT_YET") return "Lagwad not yet";
  return "Call";
}

async function callCenterStats(range) {
  try {
    const [outcomes, messages, tasks] = await Promise.all([
      CallTask.aggregate([
        { $match: { createdAt: { $gte: range.rangeStart, $lte: range.rangeEnd } } },
        { $group: { _id: "$outcome", calls: { $sum: 1 }, farmers: { $addToSet: "$farmerId" } } },
      ]).option({ maxTimeMS: 2000 }),
      DoseMessageLog.aggregate([
        { $match: { sentAt: { $gte: range.rangeStart, $lte: range.rangeEnd }, status: "SENT" } },
        { $group: { _id: "$channel", count: { $sum: 1 } } },
      ]).option({ maxTimeMS: 2000 }),
      CallTask.find({ createdAt: { $gte: range.rangeStart, $lte: range.rangeEnd } })
        .select("cropPlanId outcome notes")
        .sort({ createdAt: -1 })
        .limit(120)
        .lean()
        .maxTimeMS(2000),
    ]);
    const planIds = [...new Set(tasks.map((row) => String(row.cropPlanId || "")).filter(Boolean))];
    const plans = planIds.length
      ? await CropPlan.find({ _id: { $in: planIds } }).select("farmerName village lagwadDate status").lean()
      : [];
    const planById = new Map(plans.map((row) => [String(row._id), row]));
    const stats = buildCallCenter({
      outcomes: outcomes.map((row) => ({ outcome: row._id, calls: row.calls, farmers: row.farmers })),
      messages: messages.map((row) => ({ channel: row._id, count: row.count, status: "SENT" })),
    });
    stats.list = tasks.map((task) => {
      const plan = planById.get(String(task.cropPlanId || ""));
      return {
        id: String(task._id),
        farmerName: plan?.farmerName || "Farmer",
        village: plan?.village || "",
        outcome: task.outcome || "",
        reason: callReason(task.outcome, task.notes),
        lagwadDone: Boolean(plan?.lagwadDate) || plan?.status === "PLANTED",
      };
    });
    return stats;
  } catch (error) {
    console.error("[ops-home] call center", error?.message || error);
    return { ...buildCallCenter(), list: [] };
  }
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
          dispatchId: "$secondaryOutward.linkedDispatchId",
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

async function sowingAllowedPlantIds() {
  const map = await plantsByKey();
  const ids = new Set();
  for (const [key, value] of map) {
    if (value.sowingAllowed) ids.add(key.split("|")[0]);
  }
  return [...ids];
}

async function loadSowingEntries(rows) {
  const batchIds = new Set();
  const requestNumbers = new Set();
  const requestIds = new Set();
  for (const row of rows) {
    for (const cover of row.covers || []) {
      if (cover.batchId) batchIds.add(cover.batchId);
      if (cover.requestNumber) requestNumbers.add(cover.requestNumber);
      if (cover.sowingRequestId) requestIds.add(cover.sowingRequestId);
    }
  }
  const or = [];
  if (batchIds.size) or.push({ sourceBatchId: { $in: [...batchIds] } });
  if (requestNumbers.size) or.push({ requestNumber: { $in: [...requestNumbers] } });
  if (requestIds.size) or.push({ sowingRequestId: { $in: [...requestIds] } });
  if (!or.length) return [];
  return SowingEntry.find({ $or: or })
    .select("sowingName readyPlants sourceBatchId requestNumber sowingRequestId")
    .limit(2000)
    .lean();
}

async function phraseAlerts(brief, rules, timeoutMs, cacheKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let lines = await askOpsHomeOpenRouter(brief, controller.signal);
    if (!lines) lines = await askOpsHomeOpenRouter(brief, controller.signal);
    if (!lines) return null;
    const merged = mergeOpsHomeAlerts(rules, lines);
    if (merged.alertSource === "ai") saveOpsHomeIntel(cacheKey, lines, "ai");
    return merged;
  } catch (error) {
    if (error?.name !== "AbortError") console.error("[ops-home] openrouter", error?.message || error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function shiftYmd(ymd, days) {
  const date = new Date(`${ymd}T12:00:00+05:30`);
  date.setUTCDate(date.getUTCDate() + days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
}

export async function fetchOpsHome({ startDate, endDate, today = getIstTodayYmd(), aiTimeoutMs = 1500 } = {}) {
  const range = parseYmdRange(startDate || today, endDate || startDate || today);
  if (range.error) return { error: range.error, statusCode: 400 };

  const open = { orderStatus: { $nin: ORDER_EXCLUDED_STATUSES } };
  const notGone = { orderStatus: { $nin: [...ORDER_EXCLUDED_STATUSES, "DISPATCHED", "COMPLETED"] } };
  const sowFrom = istDayBoundsFromYmd(shiftYmd(today, -200)).start;
  const sowTo = istDayBoundsFromYmd(shiftYmd(today, 220)).end;
  const allowedPlantIds = await sowingAllowedPlantIds();
  const sowPlant = allowedPlantIds.length ? { plantName: { $in: allowedPlantIds } } : { plantName: { $in: [] } };
  const started = Date.now();
  const [dispatchedOrders, bookingOrders, sowingOrders, coveredOrders, cancelledOrders, deliveryOrders, attendanceRecords, outwardLines, callCenter] =
    await Promise.all([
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
        ...notGone,
        ...sowPlant,
        sowingDone: { $ne: true },
        deliveryDate: { $gte: sowFrom, $lte: sowTo },
      })
        .select(ORDER_FIELDS)
        .limit(3000)
        .lean(),
      Order.find({
        ...notGone,
        ...sowPlant,
        deliveryDate: { $gte: sowFrom, $lte: sowTo },
        $or: [
          { sowingDone: true },
          { "sowingCoverSources.0": { $exists: true } },
          { "sowingPartialCover.0": { $exists: true } },
          { leftoverFromIncomplete: true },
        ],
      })
        .select(ORDER_FIELDS)
        .limit(1500)
        .lean(),
      Order.find({
        statusChanges: {
          $elemMatch: {
            newStatus: { $in: ["CANCELLED", "TEMPORARY_CANCELLED"] },
            createdAt: { $gte: range.rangeStart, $lte: range.rangeEnd },
          },
        },
      })
        .select(ORDER_FIELDS)
        .limit(1500)
        .lean(),
      Order.find({
        ...notGone,
        deliveryDate: { $gte: range.rangeStart, $lte: range.rangeEnd },
      })
        .select(ORDER_FIELDS)
        .limit(1500)
        .lean(),
      GadVillageAttendance.find({ status: "approved", date: today }).select("section totalWorkers villages").lean(),
      secondaryOutLines(range),
      callCenterStats(range),
    ]);
  const queried = Date.now();
  const outwardOrderIds = [...new Set(outwardLines.map((line) => String(line.orderId || "")).filter(Boolean))];
  const known = new Set(dispatchedOrders.map((order) => String(order._id)));
  const missingOutIds = outwardOrderIds.filter((id) => !known.has(id));
  const outwardOrders = missingOutIds.length
    ? await Order.find({ _id: { $in: missingOutIds } }).select(ORDER_FIELDS).limit(3000).lean()
    : [];
  const names = await nameMaps([
    ...dispatchedOrders,
    ...outwardOrders,
    ...bookingOrders,
    ...sowingOrders,
    ...coveredOrders,
    ...cancelledOrders,
    ...deliveryOrders,
  ]);
  const day = { start: range.startYmd, end: range.endYmd };
  const outwardViews = new Map(decorate([...dispatchedOrders, ...outwardOrders], names, {}).map((row) => [row.id, row]));
  const dispatchIds = [...new Set(outwardLines.map((line) => String(line.dispatchId || "")).filter(Boolean))];
  const vehicleById = new Map();
  if (dispatchIds.length) {
    const trucks = await Dispatch.find({ _id: { $in: dispatchIds } }).select("vehicleNumber driverName").lean();
    for (const truck of trucks) vehicleById.set(String(truck._id), truck);
  }
  const outPack = buildSecondaryOut(
    outwardLines.map((line) => {
      const truck = vehicleById.get(String(line.dispatchId || ""));
      return {
        id: line.id,
        orderId: line.orderId,
        plants: line.plants,
        shed: line.shed,
        vehicleNumber: truck?.vehicleNumber || "",
        driverName: truck?.driverName || "",
        order: line.orderId ? outwardViews.get(String(line.orderId)) : null,
      };
    })
  );
  const dispatch = buildDispatch(decorate(dispatchedOrders, names, day), outPack.list);
  const bookings = buildBookings(decorate(bookingOrders, names, {}));
  const sowing = buildSowing(decorate(sowingOrders, names, {}), today);
  const coveredViews = decorate(coveredOrders, names, {});
  const namedCovered = applySowingNames(coveredViews, await loadSowingEntries(coveredViews));
  const cancelled = buildCancelled(decorate(cancelledOrders, names, day).filter((row) => row.cancelTag));
  const attendance = buildAttendance(attendanceRecords);
  const capacity = buildCapacity([]);
  const dispatchedUnsown = dispatch.dispatched.list.filter((row) => row.sowingAllowed);
  const rules = buildAlerts({
    sowing,
    dispatch,
    attendance,
    today,
    covered: namedCovered,
    dispatchedUnsown,
    cancelled,
    deliveryOpen: decorate(deliveryOrders, names, {}),
  });
  let alerts = rules;
  let alertSource = "rules";
  const brief = buildOpsHomeBrief({
    today,
    startDate: range.startYmd,
    endDate: range.endYmd,
    dispatch,
    bookings,
    sowing,
    attendance,
    cancelled,
    alerts: rules,
  });
  const cacheKey = `${range.startYmd}|${range.endYmd}`;
  if (aiTimeoutMs > 0 && process.env.OPENROUTER_API_KEY) {
    const phrased = await phraseAlerts(brief, rules, aiTimeoutMs, cacheKey);
    if (phrased) {
      alerts = phrased.alerts;
      alertSource = phrased.alertSource;
    }
  }
  if (alertSource !== "ai") {
    const stored = readOpsHomeIntel(cacheKey);
    if (stored?.lines?.length) {
      const merged = mergeOpsHomeAlerts(rules, stored.lines);
      alerts = merged.alerts;
      alertSource = merged.alertSource;
    }
  }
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
    sowingOrders.length,
    "cancelled",
    cancelled.orders,
    "source",
    alertSource
  );

  return {
    data: {
      today,
      startDate: range.startYmd,
      endDate: range.endYmd,
      alerts: publicAlerts(alerts),
      alertSource,
      dispatch: {
        dispatched: capList(dispatch.dispatched),
        sowing: capList(dispatch.sowing),
        batch: capList(dispatch.batch),
        out: {
          ...capList(dispatch.out),
          vehicles: (outPack.vehicles || []).map((row) => ({
            ...row,
            instances: (row.instances || []).slice(0, LIST_CAP).map(publicOrder),
          })),
        },
        notOut: capList(dispatch.notOut),
      },
      bookings: {
        ...bookings,
        list: bookings.list.slice(0, LIST_CAP).map(publicOrder),
        truncated: bookings.list.length > LIST_CAP,
        varieties: capVarieties(bookings.varieties),
      },
      cancelled: {
        orders: cancelled.orders,
        plants: cancelled.plants,
        list: cancelled.list.slice(0, LIST_CAP).map(publicOrder),
        truncated: cancelled.list.length > LIST_CAP,
        varieties: capVarieties(cancelled.varieties),
      },
      attendance,
      farmerVisits: await getFarmerVisitBoard({ visitDate: today }).catch((err) => {
        console.warn("[ops-home] farmerVisits:", err?.message || err);
        return { visitDate: today, uniqueFarmers: 0, visitCount: 0, employeeCount: 0, employees: [] };
      }),
      salesCommitments: await getSalesCommitmentBoard({ commitmentDate: today }).catch((err) => {
        console.warn("[ops-home] salesCommitments:", err?.message || err);
        return { commitmentDate: today, count: 0, employees: [] };
      }),
      hardeningDailyStats: await getHardeningDailyStats({
        reportDate: range.startYmd === range.endYmd ? range.endYmd : today,
      }).catch((err) => {
        console.warn("[ops-home] hardeningDailyStats:", err?.message || err);
        return emptyHardeningDailyStats(range.startYmd === range.endYmd ? range.endYmd : today);
      }),
      callCenter,
      sowing: {
        overdue: { ...capList(sowing.overdue), varieties: capVarieties(sowing.overdue.varieties) },
        today: { ...capList(sowing.today), varieties: capVarieties(sowing.today.varieties) },
        future: { ...capList(sowing.future), varieties: capVarieties(sowing.future.varieties) },
      },
      capacity,
    },
  };
}
