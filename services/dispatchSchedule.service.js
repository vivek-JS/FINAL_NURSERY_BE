import mongoose from "mongoose";
import moment from "moment";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import Village from "../models/village.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import { IST_OFFSET } from "../utility/istSlotDate.js";
import { OVERDUE_LOOKBACK_DAYS } from "../utility/capacityBoardMetrics.js";
import { istDay } from "../utility/dispatchLagwadBuckets.js";
import { sowDayFrom } from "../modules/sowingEntries/mapSowingEntry.js";
import {
  buildDispatchSchedule,
  dispatchedPlantsOn,
  orderCoverLabel,
  orderDispatchDays,
  parseScheduleWindowDays,
  scheduleBounds,
  scheduleCropKey,
  SCHEDULE_DUE_STATUSES,
  weekendDispatchDays,
  WEEKEND_DISPATCH_STATUSES,
} from "../utility/dispatchSchedule.js";
import { physicalCountAsOn } from "./actualStock.service.js";

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const isObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value || ""));

function text(value) {
  return String(value || "").trim();
}

function farmerPlace(farmer, villageName) {
  if (!farmer || typeof farmer !== "object") return { farmerName: "Farmer", village: "", taluka: "", district: "" };
  const rawVillage = text(farmer.village);
  return {
    farmerName: text(farmer.name) || "Farmer",
    village: villageName.get(rawVillage) || (isObjectId(rawVillage) ? "" : rawVillage),
    taluka: text(farmer.talukaName) || (isObjectId(farmer.taluka) ? "" : text(farmer.taluka)),
    district: text(farmer.districtName) || (isObjectId(farmer.district) ? "" : text(farmer.district)),
  };
}

function orderPlace(order, farmer, villageName) {
  const place = farmerPlace(farmer, villageName);
  const booked = order?.orderFor && typeof order.orderFor === "object" ? order.orderFor : {};
  return {
    farmerName: text(booked.name) || place.farmerName,
    village: text(booked.village) || place.village,
    taluka: text(booked.talukaName) || text(booked.taluka) || place.taluka,
    district: text(booked.districtName) || text(booked.district) || place.district,
  };
}

async function loadScheduleOrders({ plantIds, rangeStart, rangeEnd }) {
  if (!plantIds.length) return [];
  const rows = await Order.find({
    plantName: { $in: plantIds.map(oid) },
    orderStatus: { $in: SCHEDULE_DUE_STATUSES },
    deliveryDate: { $gte: rangeStart, $lte: rangeEnd },
    $or: [{ quotaSource: { $ne: "dealer" } }, { quotaSource: { $exists: false } }],
  })
    .select(
      "orderId farmer orderFor deliveryDate plantName plantSubtype orderStatus numberOfPlants additionalPlants remainingPlants quotaSource vehicleLoaded vehicleLoadedQuantity sowingDone sowingPartialCover sowingCoverSources sowingCoverReversedAt"
    )
    .lean();

  const farmerIds = [...new Set(rows.map((row) => String(row.farmer || "")).filter(isObjectId))];
  const farmers = farmerIds.length
    ? await Farmer.find({ _id: { $in: farmerIds } }).select("name village taluka talukaName district districtName").lean()
    : [];
  const farmerById = new Map(farmers.map((row) => [String(row._id), row]));
  const villageIds = [...new Set(farmers.map((row) => text(row.village)).filter(isObjectId))];
  const villages = villageIds.length ? await Village.find({ _id: { $in: villageIds } }).select("village").lean() : [];
  const villageName = new Map(villages.map((row) => [String(row._id), row.village]));

  return rows.map((row) => {
    const farmer = farmerById.get(String(row.farmer || ""));
    return {
      ...row,
      plantId: String(row.plantName),
      subtypeId: row.plantSubtype ? String(row.plantSubtype) : "",
      ...orderPlace(row, farmer, villageName),
    };
  });
}

async function loadScheduleLagwadLines() {
  const rows = await PlantOutward.aggregate([
    { $match: { "secondaryInward.availableQuantity": { $gt: 0 } } },
    { $unwind: "$secondaryInward" },
    { $match: { "secondaryInward.availableQuantity": { $gt: 0 }, "secondaryInward.linkedBookingSlotId": { $ne: null } } },
    {
      $project: {
        _id: 0,
        batchId: 1,
        slotId: "$secondaryInward.linkedBookingSlotId",
        availableQuantity: "$secondaryInward.availableQuantity",
        expectedReadyDate: "$secondaryInward.expectedReadyDate",
        inwardDate: "$secondaryInward.secondaryInwardDate",
        shed: "$secondaryInward.pollyhouse",
      },
    },
  ]);
  const batchIds = [...new Set(rows.map((row) => String(row.batchId || "")).filter(isObjectId))];
  const batches = batchIds.length
    ? await DispatchBatch.find({ _id: { $in: batchIds.map(oid) } }).select("batchNumber secondaryPlantReadyDays").lean()
    : [];
  const byId = new Map(batches.map((batch) => [String(batch._id), batch]));
  return rows.map((row) => {
    const batch = byId.get(String(row.batchId));
    return {
      slotId: String(row.slotId),
      availableQuantity: row.availableQuantity,
      inwardDate: row.inwardDate || null,
      expectedReadyDate:
        row.expectedReadyDate ||
        (row.inwardDate ? moment(row.inwardDate).add(Number(batch?.secondaryPlantReadyDays) || 0, "days").toDate() : null),
      batchNumber: batch?.batchNumber || "",
      shed: row.shed || "",
    };
  });
}

/**
 * Banana, papaya, and watermelon. Deliveries are orders still to hand over.
 * A sowing-allowed crop takes stock from its sowings (plants left after mortality).
 * A crop that is not sowing-allowed takes stock from lagwad.
 */
export async function loadDispatchSchedule(now = moment().utcOffset(IST_OFFSET), windowDays) {
  const today = now.clone().startOf("day").format("YYYY-MM-DD");
  const size = parseScheduleWindowDays(windowDays);
  const bounds = scheduleBounds(today);
  const plants = await PlantCms.find({}).select("name sowingAllowed subtypes._id subtypes.name").lean();
  const matched = plants.filter((plant) => scheduleCropKey(plant.name));
  if (!matched.length) {
    const weekend = weekendDispatchDays(today);
    return {
      ...buildDispatchSchedule({ today, crops: [], orders: [], lines: [], windowDays: size }),
      weekendDispatched: { friday: weekend?.friday || "", saturday: weekend?.saturday || "", orders: [] },
    };
  }

  const fromYear = Number(bounds.from.slice(0, 4));
  const toYear = Number(bounds.to.slice(0, 4));
  const years = [];
  for (let year = fromYear - 1; year <= toYear; year += 1) years.push(year);

  const rangeStart = istDay(bounds.from).subtract(OVERDUE_LOOKBACK_DAYS, "days").utc().toDate();
  const rangeEnd = istDay(bounds.to).endOf("day").utc().toDate();

  const sowingPlantIds = matched.filter((plant) => plant.sowingAllowed).map((plant) => plant._id);
  const lagwadPlantIds = matched.filter((plant) => !plant.sowingAllowed).map((plant) => plant._id);
  const [slotDocs, orders, allLines, sowingEntries] = await Promise.all([
    PlantSlot.find({ plantId: { $in: matched.map((plant) => plant._id) }, year: { $in: years } })
      .select("plantId subtypeSlots.subtypeId subtypeSlots.slots._id")
      .lean(),
    loadScheduleOrders({ plantIds: matched.map((plant) => plant._id), rangeStart, rangeEnd }),
    lagwadPlantIds.length ? loadScheduleLagwadLines() : [],
    sowingPlantIds.length
      ? SowingEntry.find({
          plantId: { $in: sowingPlantIds },
          isIrrelevant: { $ne: true },
          remainingPlants: { $gt: 0 },
          readyPlantsReceived: { $ne: false },
        })
          .select("plantId subtypeId plantReadyDate remainingPlants requestNumber sowingDate sowDay sowingName shedName")
          .lean()
      : [],
  ]);

  const slotVariety = new Map();
  for (const doc of slotDocs) {
    const plantId = String(doc.plantId);
    for (const subtype of doc.subtypeSlots || []) {
      const subtypeId = String(subtype.subtypeId || "");
      for (const slot of subtype.slots || []) {
        if (slot?._id) slotVariety.set(String(slot._id), { plantId, subtypeId });
      }
    }
  }

  const lines = [];
  for (const line of allLines) {
    const variety = slotVariety.get(String(line.slotId));
    if (!variety) continue;
    lines.push({ ...line, plantId: variety.plantId, subtypeId: variety.subtypeId });
  }

  const liveCountByPlant = {};
  for (const plant of matched) liveCountByPlant[plant.name] = physicalCountAsOn(plant.name);

  const weekend = weekendDispatchDays(today);
  const weekendDispatched = weekend
    ? await loadWeekendDispatched({
        plants: matched,
        friday: weekend.friday,
        saturday: weekend.saturday,
      })
    : { friday: "", saturday: "", orders: [] };

  const schedule = buildDispatchSchedule({
    today,
    windowDays: size,
    crops: matched.map((plant) => ({
      plantId: String(plant._id),
      plantName: plant.name,
      sowingAllowed: plant.sowingAllowed === true,
      subtypes: (plant.subtypes || []).map((subtype) => ({
        subtypeId: String(subtype._id),
        subtypeName: subtype.name || "Variety",
      })),
    })),
    orders,
    lines,
    sowings: (sowingEntries || []).map((entry) => ({
      plantId: String(entry.plantId),
      subtypeId: entry.subtypeId ? String(entry.subtypeId) : "",
      expectedReadyDate: sowDayFrom(entry.plantReadyDate),
      plants: Math.floor(Number(entry.remainingPlants) || 0),
      requestNumber: entry.requestNumber || "",
      sowingDate: entry.sowDay || sowDayFrom(entry.sowingDate) || entry.sowingDate || "",
      sowingName: entry.sowingName || "",
      shedName: entry.shedName || "",
    })),
    liveCountByPlant,
  });
  return { ...schedule, weekendDispatched };
}

async function loadWeekendDispatched({ plants, friday, saturday }) {
  const plantIds = plants.map((plant) => plant._id);
  if (!plantIds.length) return { friday, saturday, orders: [] };
  const start = istDay(friday).utc().toDate();
  const end = istDay(saturday).endOf("day").utc().toDate();
  const rows = await Order.find({
    plantName: { $in: plantIds.map(oid) },
    orderStatus: { $in: WEEKEND_DISPATCH_STATUSES },
    $or: [{ quotaSource: { $ne: "dealer" } }, { quotaSource: { $exists: false } }],
    $and: [
      {
        $or: [
          { dispatchHistory: { $elemMatch: { date: { $gte: start, $lte: end } } } },
          { statusChanges: { $elemMatch: { newStatus: { $in: ["DISPATCHED", "COMPLETED"] }, createdAt: { $gte: start, $lte: end } } } },
        ],
      },
    ],
  })
    .select(
      "orderId farmer orderFor deliveryDate plantName plantSubtype orderStatus numberOfPlants additionalPlants sowingDone sowingPartialCover sowingCoverSources sowingCoverReversedAt dispatchHistory statusChanges"
    )
    .lean();

  const farmerIds = [...new Set(rows.map((row) => String(row.farmer || "")).filter(isObjectId))];
  const farmers = farmerIds.length
    ? await Farmer.find({ _id: { $in: farmerIds } }).select("name village taluka talukaName district districtName").lean()
    : [];
  const farmerById = new Map(farmers.map((row) => [String(row._id), row]));
  const villageIds = [...new Set(farmers.map((row) => text(row.village)).filter(isObjectId))];
  const villages = villageIds.length ? await Village.find({ _id: { $in: villageIds } }).select("village").lean() : [];
  const villageName = new Map(villages.map((row) => [String(row._id), row.village]));

  const plantById = new Map(plants.map((plant) => [String(plant._id), plant]));
  const wanted = new Set([friday, saturday]);
  const orders = [];
  for (const row of rows) {
    const plant = plantById.get(String(row.plantName));
    const subtype = (plant?.subtypes || []).find((item) => String(item._id) === String(row.plantSubtype || ""));
    const place = orderPlace(row, farmerById.get(String(row.farmer || "")), villageName);
    for (const day of orderDispatchDays(row)) {
      if (!wanted.has(day)) continue;
      const plantsOut = dispatchedPlantsOn(row, day);
      if (!plantsOut) continue;
      orders.push({
        orderId: row.orderId ?? "",
        day,
        dayLabel: day === friday ? "Friday" : "Saturday",
        crop: scheduleCropKey(plant?.name) || "",
        plantName: plant?.name || "",
        subtypeName: subtype?.name || "Variety",
        farmerName: place.farmerName,
        village: place.village,
        taluka: place.taluka,
        district: place.district,
        plants: plantsOut,
        sowingAllowed: plant?.sowingAllowed === true,
        cover: orderCoverLabel(row),
      });
    }
  }
  orders.sort((a, b) => a.day.localeCompare(b.day) || a.plantName.localeCompare(b.plantName) || String(a.farmerName).localeCompare(String(b.farmerName)));
  return { friday, saturday, orders };
}
