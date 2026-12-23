import mongoose from "mongoose";
import moment from "moment";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import Village from "../models/village.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import { IST_OFFSET } from "../utility/istSlotDate.js";
import { OVERDUE_LOOKBACK_DAYS } from "../utility/capacityBoardMetrics.js";
import { istDay } from "../utility/dispatchLagwadBuckets.js";
import { sowDayFrom } from "../modules/sowingEntries/mapSowingEntry.js";
import {
  buildDispatchSchedule,
  parseScheduleSplit,
  parseScheduleWindowDays,
  scheduleBounds,
  scheduleCropKey,
  scheduleSowingPlants,
  SCHEDULE_DUE_STATUSES,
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
      "orderId farmer orderFor salesPerson deliveryDate plantName plantSubtype orderStatus numberOfPlants additionalPlants remainingPlants quotaSource vehicleLoaded vehicleLoadedQuantity sowingDone sowingPartialCover sowingCoverSources sowingCoverReversedAt"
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
  const salesIds = [...new Set(rows.map((row) => String(row.salesPerson || "")).filter(isObjectId))];
  const salespeople = salesIds.length ? await User.find({ _id: { $in: salesIds } }).select("name").lean() : [];
  const salesName = new Map(salespeople.map((row) => [String(row._id), text(row.name)]));

  return rows.map((row) => {
    const farmer = farmerById.get(String(row.farmer || ""));
    return {
      ...row,
      plantId: String(row.plantName),
      subtypeId: row.plantSubtype ? String(row.plantSubtype) : "",
      salespersonName: salesName.get(String(row.salesPerson || "")) || "",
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
export async function loadDispatchSchedule(now = moment().utcOffset(IST_OFFSET), windowDays, split) {
  const today = now.clone().startOf("day").format("YYYY-MM-DD");
  const size = parseScheduleWindowDays(windowDays);
  const mode = parseScheduleSplit(split);
  const bounds = scheduleBounds(today);
  const plants = await PlantCms.find({}).select("name sowingAllowed subtypes._id subtypes.name").lean();
  const matched = plants.filter((plant) => scheduleCropKey(plant.name));
  if (!matched.length) {
    return buildDispatchSchedule({ today, crops: [], orders: [], lines: [], windowDays: size, split: mode });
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
          $or: [
            { remainingPlants: { $gt: 0 }, readyPlantsReceived: { $ne: false } },
            { readyPlantsReceived: false },
            { shedName: /^pending/i },
          ],
        })
          .select(
            "plantId subtypeId plantReadyDate remainingPlants requestNumber sowingDate sowDay sowingName shedName readyPlantsReceived plantsSowed destroyedPlants bufferPlants sowingBufferPct mortalityMovedToExcess excessMovedToMortality noMortalityReserve isIrrelevant"
          )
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

  const schedule = buildDispatchSchedule({
    today,
    windowDays: size,
    split: mode,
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
      plants: scheduleSowingPlants(entry),
      requestNumber: entry.requestNumber || "",
      sowingDate: entry.sowDay || sowDayFrom(entry.sowingDate) || entry.sowingDate || "",
      sowingName: entry.sowingName || "",
      shedName: entry.shedName || "",
    })),
    liveCountByPlant,
  });
  return schedule;
}
