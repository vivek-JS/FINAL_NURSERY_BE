import mongoose from "mongoose";
import Order from "../models/order.model.js";
import PlantCms from "../models/plantCms.model.js";
import Tray from "../models/tray.model.js";
import {
  loadTargetQty,
  packQtyFromOrderDispatchRow,
} from "../utility/packCratesFromOrder.js";

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const oid = (value) => {
  const id = String(value || "");
  return mongoose.isValidObjectId(id) ? id : "";
};

function trayIdOf(row, order) {
  for (const crate of row?.crates || []) {
    const id = oid(crate?.cavity);
    if (id) return id;
  }
  return oid(order?.cavity);
}

function cavityOf(row) {
  for (const crate of row?.crates || []) {
    const size = num(crate?.cavitySize);
    if (size) return size;
  }
  return 0;
}

function perCrateOf(row) {
  for (const crate of row?.crates || []) {
    const per = num(crate?.numberPerCrate);
    if (per) return per;
  }
  return 0;
}

/**
 * Remaining plants the shed can still put on each order, including free plants
 * on full crates. Stored crate totals stay the floor so an already-packed
 * dispatch is never tightened.
 */
export async function packRemainingForOrders(dispatchDoc, orderIds) {
  const ids = [...new Set((orderIds || []).map((id) => String(id || "")).filter(Boolean))];
  const details = dispatchDoc?.orderDispatchDetails || [];
  const rowByOrder = new Map(details.map((row) => [String(row?.orderId || ""), row]));
  const orderOids = ids.filter((id) => mongoose.isValidObjectId(id));
  const orders = orderOids.length
    ? await Order.find({ _id: { $in: orderOids } }).select("plantName cavity").lean()
    : [];
  const orderById = new Map(orders.map((order) => [String(order._id), order]));

  const plantIds = new Set();
  const trayIds = new Set();
  for (const id of ids) {
    const order = orderById.get(id);
    const plantId = oid(order?.plantName);
    if (plantId) plantIds.add(plantId);
    const trayId = trayIdOf(rowByOrder.get(id), order);
    if (trayId) trayIds.add(trayId);
  }

  const [plants, trays] = await Promise.all([
    plantIds.size
      ? PlantCms.find({ _id: { $in: [...plantIds] } }).select("name freePlantsPerCrate").lean()
      : [],
    trayIds.size
      ? Tray.find({ _id: { $in: [...trayIds] } }).select("cavity numberPerCrate").lean()
      : [],
  ]);
  const plantById = new Map(plants.map((plant) => [String(plant._id), plant]));
  const trayById = new Map(trays.map((tray) => [String(tray._id), tray]));

  const remaining = new Map();
  for (const id of ids) {
    const row = rowByOrder.get(id);
    const order = orderById.get(id);
    const plant = plantById.get(oid(order?.plantName));
    const tray = trayById.get(trayIdOf(row, order));
    const target = loadTargetQty({
      dispatchQuantity: row?.dispatchQuantity,
      storedPack: row ? packQtyFromOrderDispatchRow(row) : 0,
      cavitySize: cavityOf(row) || num(tray?.cavity),
      numberPerCrate: perCrateOf(row) || num(tray?.numberPerCrate) || 1,
      freePlantsPerCrate: plant?.freePlantsPerCrate,
      plantName: plant?.name || "",
    });
    const loaded = Math.max(0, Number(row?.shedLoadedQuantity) || 0);
    remaining.set(id, Math.max(0, target - loaded));
  }
  return remaining;
}
