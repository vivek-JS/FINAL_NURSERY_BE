import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import Village from "../models/village.model.js";
import { getIstTodayYmd } from "../utility/istOrderDateStats.js";
import {
  FOLLOW_UP_CLOSED,
  buildFollowUpBoard,
  viewFollowUpOrder,
} from "../utility/followUpBoard.js";

const ORDER_FIELDS = [
  "orderId",
  "farmer",
  "dealer",
  "dealerOrder",
  "orderStatus",
  "numberOfPlants",
  "additionalPlants",
  "remainingPlants",
  "deliveryDate",
  "oldDeliveryDate",
  "orderBookingDate",
  "plantName",
  "plantSubtype",
  "payment.paymentTiming",
  "payment.paymentStatus",
  "payment.paidAmount",
  "orderFor.name",
  "orderFor.mobileNumber",
  "orderFor.village",
  "orderFor.taluka",
  "orderFor.talukaName",
  "plantLineItems.plantName",
  "plantLineItems.plantSubtype",
  "plantLineItems.plantNameSnapshot",
  "plantLineItems.plantSubtypeSnapshot",
  "deliveryChanges.reasonForChange",
  "deliveryChanges.changedBy",
  "deliveryChanges.createdAt",
  "deliveryChanges.newDeliveryDate",
  "deliveryChanges.previousDeliveryDate",
  "orderEditHistory.field",
  "orderEditHistory.previousValue",
  "orderEditHistory.newValue",
  "orderEditHistory.changedBy",
  "orderEditHistory.notes",
  "orderEditHistory.createdAt",
].join(" ");

function isObjectId(value) {
  return /^[a-f\d]{24}$/i.test(String(value || ""));
}

function phone10(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

let plantCatalog = { at: 0, map: new Map() };

async function plantsByKey() {
  if (plantCatalog.map.size && Date.now() - plantCatalog.at < 10 * 60_000) return plantCatalog.map;
  const plants = await PlantCms.find({}).select("name subtypes._id subtypes.name").lean();
  const map = new Map();
  for (const plant of plants) {
    for (const subtype of plant.subtypes || []) {
      map.set(`${plant._id}|${subtype._id}`, {
        plantName: plant.name || "Crop",
        subtypeName: subtype.name || "",
      });
    }
  }
  plantCatalog = { at: Date.now(), map };
  return map;
}

function snapshotPlant(order) {
  const lines = order.plantLineItems || [];
  const line =
    lines.find(
      (row) =>
        String(row.plantName || "") === String(order.plantName || "") &&
        String(row.plantSubtype || "") === String(order.plantSubtype || ""),
    ) || lines[0];
  return {
    plantName: String(line?.plantNameSnapshot || "").trim(),
    subtypeName: String(line?.plantSubtypeSnapshot || "").trim(),
  };
}

async function nameMaps(orders) {
  const farmerIds = [...new Set(orders.map((order) => String(order.farmer || "")).filter(Boolean))];
  const dealerIds = [
    ...new Set(orders.filter((order) => order.dealerOrder).map((order) => String(order.dealer || "")).filter(Boolean)),
  ];
  const [farmers, dealers, plants] = await Promise.all([
    farmerIds.length
      ? Farmer.find({ _id: { $in: farmerIds } }).select("name village talukaName mobileNumber").lean()
      : [],
    dealerIds.length ? User.find({ _id: { $in: dealerIds } }).select("name phoneNumber").lean() : [],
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
      return [
        String(row._id),
        { village: named, taluka: row.talukaName || "", phone: phone10(row.mobileNumber) },
      ];
    }),
  );
  const dealerName = new Map(dealers.map((row) => [String(row._id), row.name]));
  const dealerPhone = new Map(dealers.map((row) => [String(row._id), phone10(row.phoneNumber)]));
  return { farmerName, farmerPlace, dealerName, dealerPhone, plantsByKey: plants };
}

function decorate(order, names) {
  const plant = names.plantsByKey.get(`${order.plantName}|${order.plantSubtype}`) || snapshotPlant(order);
  const bookedFor = order.orderFor || {};
  const bookedVillage = String(bookedFor.village || "").trim();
  const place = names.farmerPlace.get(String(order.farmer || "")) || {};
  const farmerName = order.dealerOrder
    ? names.dealerName.get(String(order.dealer || "")) || "Dealer"
    : String(bookedFor.name || "").trim() || names.farmerName.get(String(order.farmer || "")) || "Farmer";
  return viewFollowUpOrder(order, {
    farmerName,
    phone: phone10(bookedFor.mobileNumber) || (order.dealerOrder ? names.dealerPhone.get(String(order.dealer || "")) : place.phone) || "",
    plantName: plant.plantName || "Crop",
    subtypeName: plant.subtypeName || "",
    village: (isObjectId(bookedVillage) ? "" : bookedVillage) || place.village || "",
    taluka: String(bookedFor.talukaName || bookedFor.taluka || "").trim() || place.taluka || "",
  });
}

export async function fetchFollowUpBoard() {
  const today = getIstTodayYmd();
  const orders = await Order.find({
    orderStatus: { $nin: [...FOLLOW_UP_CLOSED] },
  })
    .select(ORDER_FIELDS)
    .lean();
  const names = await nameMaps(orders);
  const rows = orders.map((order) => decorate(order, names));
  return buildFollowUpBoard(rows, today);
}
