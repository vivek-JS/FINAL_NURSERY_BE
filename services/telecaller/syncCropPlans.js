import Order from "../../models/order.model.js";
import Farmer from "../../models/farmer.model.js";
import PlantCms from "../../models/plantCms.model.js";
import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import { last10, startOfDayIST } from "./istDay.js";

const CANCEL_STATUSES = new Set(["CANCELLED", "REJECTED"]);

function linesOf(order) {
  if (Array.isArray(order.plantLineItems) && order.plantLineItems.length) {
    return order.plantLineItems.map((line) => ({
      lineKey: String(line._id),
      plantId: line.plantName,
      subtypeId: line.plantSubtype,
      quantity: line.numberOfPlants,
      dispatchDate: line.deliveryDate || order.deliveryDate,
      plantSnap: line.plantNameSnapshot || "",
      subtypeSnap: line.plantSubtypeSnapshot || "",
    }));
  }
  return [
    {
      lineKey: "root",
      plantId: order.plantName,
      subtypeId: order.plantSubtype,
      quantity: order.numberOfPlants,
      dispatchDate: order.deliveryDate,
      plantSnap: "",
      subtypeSnap: "",
    },
  ];
}

async function cancelPlans(planIds) {
  if (!planIds.length) return;
  await CropPlan.updateMany({ _id: { $in: planIds } }, { $set: { status: "CANCELLED" } });
  await DoseTask.updateMany(
    { cropPlanId: { $in: planIds }, status: "PENDING" },
    { $set: { status: "SKIPPED", skipReason: "order cancelled" } }
  );
}

/** Idempotent. One indexed read of the order, one farmer, one plant lookup. */
export async function syncCropPlansForOrder(orderId) {
  const order = await Order.findById(orderId)
    .select(
      "dealerOrder farmer plantName plantSubtype plantLineItems deliveryDate numberOfPlants orderId orderStatus returnedPlants remainingPlants"
    )
    .lean();
  if (!order || order.dealerOrder || !order.farmer) return { skipped: true };

  const farmer = await Farmer.findById(order.farmer).select("name village mobileNumber").lean();
  if (!farmer) return { skipped: true };

  const lines = linesOf(order).filter((line) => line.plantId && line.subtypeId);
  const plantIds = [...new Set(lines.map((line) => String(line.plantId)))];
  const plants = await PlantCms.find({ _id: { $in: plantIds } }).select("name subtypes._id subtypes.name").lean();
  const plantMap = new Map(plants.map((plant) => [String(plant._id), plant]));

  const fullyReturned = Number(order.returnedPlants) > 0 && Number(order.remainingPlants) === 0;
  const cancel = CANCEL_STATUSES.has(order.orderStatus) || fullyReturned;
  const liveKeys = new Set(lines.map((line) => line.lineKey));

  if (cancel) {
    const existing = await CropPlan.find({ orderRef: order._id, status: { $ne: "CANCELLED" } }).select("_id").lean();
    await cancelPlans(existing.map((row) => row._id));
    return { cancelled: existing.length };
  }

  let upserts = 0;
  for (const line of lines) {
    const plant = plantMap.get(String(line.plantId));
    const subtype = plant?.subtypes?.find((row) => String(row._id) === String(line.subtypeId));
    const varietyLabel = [line.plantSnap || plant?.name || "", line.subtypeSnap || subtype?.name || ""]
      .filter(Boolean)
      .join(" · ");
    const patch = {
      orderRef: order._id,
      orderNo: order.orderId,
      lineKey: line.lineKey,
      farmerId: order.farmer,
      farmerName: farmer.name || "",
      village: farmer.village || "",
      mobile: last10(farmer.mobileNumber),
      plantId: line.plantId,
      subtypeId: line.subtypeId,
      varietyLabel,
      quantity: Number(line.quantity) || 0,
      dispatchDate: startOfDayIST(line.dispatchDate),
    };
    await CropPlan.updateOne(
      { orderRef: order._id, lineKey: line.lineKey },
      { $set: patch, $setOnInsert: { status: "PENDING", lagwadDate: null, doseChips: [], attemptNo: 0 } },
      { upsert: true }
    );
    await CropPlan.updateOne(
      { orderRef: order._id, lineKey: line.lineKey, status: "CANCELLED", lagwadDate: null },
      { $set: { status: "PENDING" } }
    );
    await CropPlan.updateOne(
      { orderRef: order._id, lineKey: line.lineKey, status: "CANCELLED", lagwadDate: { $ne: null } },
      { $set: { status: "PLANTED" } }
    );
    upserts += 1;
  }

  const stale = await CropPlan.find({
    orderRef: order._id,
    lineKey: { $nin: [...liveKeys] },
    status: { $ne: "CANCELLED" },
  })
    .select("_id")
    .lean();
  await cancelPlans(stale.map((row) => row._id));
  return { upserts, cancelled: stale.length };
}
