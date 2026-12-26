import mongoose from "mongoose";
import moment from "moment";
import Order from "../models/order.model.js";
import Village from "../models/village.model.js";
import PlantCms from "../models/plantCms.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { IST_OFFSET, deliveryDateToIstMoment } from "../utility/istSlotDate.js";
import { OVERDUE_LOOKBACK_DAYS } from "../utility/capacityBoardMetrics.js";
import { DISPATCH_DUE_STATUSES, istDay, lagwadBoardQty, orderDueQty } from "../utility/dispatchLagwadBuckets.js";
import { lagwadInSlot, orderInSlot } from "../utility/dispatchSlotWindow.js";
import { sowDayFrom } from "../modules/sowingEntries/mapSowingEntry.js";
import { physicalCountAsOn } from "./actualStock.service.js";
import { lastManualDeliveryYmd } from "../utility/followUpBoard.js";
import { loadSlotIdSet, loadSlotLagwadLines, resolveCropContext } from "./dispatchLagwadSources.js";

const YMD = "YYYY-MM-DD";
const asId = (id) => new mongoose.Types.ObjectId(String(id));

function ymdOf(value) {
  return value ? deliveryDateToIstMoment(value)?.format(YMD) || "" : "";
}

const isObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value || ""));
const text = (value) => String(value || "").trim();

function farmerName(order) {
  const booked = text(order?.orderFor?.name);
  if (booked) return booked;
  const farmer = order?.farmer;
  if (farmer && typeof farmer === "object" && farmer.name) return String(farmer.name).trim();
  return "Farmer";
}

function placeOf(order, villageName) {
  const farmer = order?.farmer && typeof order.farmer === "object" ? order.farmer : {};
  const booked = order?.orderFor && typeof order.orderFor === "object" ? order.orderFor : {};
  const rawVillage = text(farmer.village);
  return {
    village: text(booked.village) || villageName.get(rawVillage) || (isObjectId(rawVillage) ? "" : rawVillage),
    taluka: text(booked.talukaName) || text(booked.taluka) || text(farmer.talukaName) || (isObjectId(farmer.taluka) ? "" : text(farmer.taluka)),
    district:
      text(booked.districtName) ||
      text(booked.district) ||
      text(farmer.districtName) ||
      (isObjectId(farmer.district) ? "" : text(farmer.district)),
  };
}

/**
 * Orders still to give and lagwad lines for one can-sell card.
 * includeOverdue matches the first window, which rolls past-due orders and ready lagwad in.
 */
export async function getDispatchSlotDetail({ plantId, subtypeId, from, to, includeOverdue }) {
  const today = moment().utcOffset(IST_OFFSET).format(YMD);
  const start = istDay(from);
  const end = istDay(to);
  const lookbackStart = moment(today, YMD).subtract(OVERDUE_LOOKBACK_DAYS, "days").format(YMD);
  const orderStart = includeOverdue ? moment.min(start.clone(), istDay(lookbackStart)) : start.clone();
  const [slotIds, context] = await Promise.all([
    loadSlotIdSet(plantId, subtypeId, start.year(), end.year()),
    resolveCropContext(plantId, subtypeId),
  ]);
  const liveCountAsOn = physicalCountAsOn(context.plantName);

  const filter = {
    plantName: asId(plantId),
    orderStatus: { $in: DISPATCH_DUE_STATUSES },
    deliveryDate: { $gte: orderStart.clone().utc().toDate(), $lte: end.clone().endOf("day").utc().toDate() },
    $or: [{ quotaSource: { $ne: "dealer" } }, { quotaSource: { $exists: false } }],
  };
  if (subtypeId) filter.plantSubtype = asId(subtypeId);

  const plant = await PlantCms.findById(plantId).select("sowingAllowed").lean();
  const sowingAllowed = plant?.sowingAllowed === true;
  const [orderRows, lineRows, sowingRows] = await Promise.all([
    Order.find(filter)
      .select(
        "orderId farmer orderFor deliveryDate oldDeliveryDate orderBookingDate createdAt orderStatus numberOfPlants additionalPlants remainingPlants quotaSource vehicleLoaded vehicleLoadedQuantity orderEditHistory.field orderEditHistory.previousValue orderEditHistory.newValue orderEditHistory.changedBy orderEditHistory.notes orderEditHistory.createdAt deliveryChanges"
      )
      .populate("farmer", "name village taluka talukaName district districtName")
      .lean(),
    sowingAllowed ? [] : loadSlotLagwadLines(slotIds),
    sowingAllowed
      ? SowingEntry.find({
          plantId: asId(plantId),
          ...(subtypeId ? { subtypeId: asId(subtypeId) } : {}),
          isIrrelevant: { $ne: true },
          remainingPlants: { $gt: 0 },
          readyPlantsReceived: { $ne: false },
        })
          .select("requestNumber sowingDate sowDay sowingName shedName plantReadyDate remainingPlants")
          .lean()
      : [],
  ]);
  const villageIds = [
    ...new Set(orderRows.map((order) => text(order?.farmer?.village)).filter(isObjectId)),
  ];
  const villages = villageIds.length ? await Village.find({ _id: { $in: villageIds } }).select("village").lean() : [];
  const villageName = new Map(villages.map((row) => [String(row._id), row.village]));

  const window = { from, to, includeOverdue, lookbackStart };
  const orders = [];
  for (const order of orderRows) {
    const plants = orderDueQty(order);
    if (!plants) continue;
    const deliveryDate = ymdOf(order.deliveryDate);
    if (!orderInSlot(deliveryDate, window)) continue;
    const bookingDate = ymdOf(order.orderBookingDate) || ymdOf(order.createdAt);
    const originalDeliveryDate = ymdOf(order.oldDeliveryDate) || deliveryDate;
    const manualDeliveryDate = lastManualDeliveryYmd(order);
    orders.push({
      orderId: order.orderId,
      farmerName: farmerName(order),
      ...placeOf(order, villageName),
      bookingDate,
      deliveryDate,
      originalDeliveryDate,
      manualDeliveryDate: manualDeliveryDate || undefined,
      plants,
      pastDue: Boolean(deliveryDate && deliveryDate < today),
    });
  }
  orders.sort((a, b) => Number(b.pastDue) - Number(a.pastDue) || a.deliveryDate.localeCompare(b.deliveryDate) || a.orderId - b.orderId);

  const lines = [];
  for (const line of lineRows) {
    const quantity = lagwadBoardQty(line, liveCountAsOn);
    if (!quantity) continue;
    const readyDate = ymdOf(line.expectedReadyDate);
    if (!lagwadInSlot(readyDate, window)) continue;
    lines.push({
      kind: "lagwad",
      readyDate,
      quantity,
      batchNumber: line.batchNumber || "",
      shed: line.shed || "",
      label: line.label || "",
      remarks: line.remarks || "",
    });
  }

  const sowings = [];
  for (const entry of sowingRows) {
    const quantity = Math.floor(Number(entry.remainingPlants) || 0);
    if (!quantity) continue;
    const readyDate = sowDayFrom(entry.plantReadyDate);
    if (!lagwadInSlot(readyDate, window)) continue;
    sowings.push({
      kind: "sowing",
      readyDate,
      quantity,
      requestNumber: entry.requestNumber || entry.sowingName || "",
      sowingDate: entry.sowDay || sowDayFrom(entry.sowingDate) || entry.sowingDate || "",
      shed: entry.shedName || "",
    });
  }

  const stock = sowingAllowed ? sowings : lines;
  return {
    from,
    to,
    today,
    sowingAllowed,
    orders,
    lines: stock,
    sowings,
    stillToGive: orders.reduce((sum, order) => sum + order.plants, 0),
    plants: stock.reduce((sum, line) => sum + line.quantity, 0),
  };
}
