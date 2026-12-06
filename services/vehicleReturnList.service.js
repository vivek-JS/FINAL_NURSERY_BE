import mongoose from "mongoose";
import Dispatch from "../models/dispatch.model.js";
import Order from "../models/order.model.js";

const toInt = (v) => Math.max(0, Math.floor(Number(v) || 0));

function farmerLabel(farmer) {
  if (!farmer) return "";
  const full = [farmer.firstName, farmer.lastName].filter(Boolean).join(" ").trim();
  return String(farmer.name || full || "").trim();
}

/**
 * Every return recorded on a vehicle (shed app, complete form, WhatsApp), newest first,
 * with a running Sr number the office can quote.
 */
export async function listVehicleReturns({ search = "", limit = 500, skip = 0, from, to } = {}) {
  const lim = Math.min(1000, Math.max(1, toInt(limit) || 500));
  const sk = toInt(skip);

  const match = { isDeleted: { $ne: true }, "shedReturns.0": { $exists: true } };
  const rangeMatch = {};
  if (from) {
    const d = new Date(from);
    if (!Number.isNaN(d.getTime())) rangeMatch.$gte = d;
  }
  if (to) {
    const d = new Date(to);
    if (!Number.isNaN(d.getTime())) {
      d.setHours(23, 59, 59, 999);
      rangeMatch.$lte = d;
    }
  }

  const pipeline = [
    { $match: match },
    {
      $project: {
        transportId: 1,
        transportStatus: 1,
        driverName: 1,
        vehicleName: 1,
        vehicleNumber: 1,
        shedReturns: 1,
      },
    },
    { $unwind: "$shedReturns" },
    ...(Object.keys(rangeMatch).length ? [{ $match: { "shedReturns.returnedAt": rangeMatch } }] : []),
    { $sort: { "shedReturns.returnedAt": -1, _id: -1 } },
  ];

  const docs = await Dispatch.aggregate(pipeline).allowDiskUse(true);

  const orderIds = [
    ...new Set(
      docs
        .map((d) => d.shedReturns?.orderId)
        .filter((id) => id && mongoose.isValidObjectId(String(id)))
        .map(String)
    ),
  ];
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } })
        .select("orderId publicOrderCode farmer")
        .populate("farmer", "name firstName lastName")
        .lean()
    : [];
  const orderById = new Map(orders.map((o) => [String(o._id), o]));

  let rows = docs.map((d) => {
    const r = d.shedReturns || {};
    const order = orderById.get(String(r.orderId || ""));
    const reason = String(r.reason || "");
    return {
      dispatchId: String(d._id),
      transportId: d.transportId || "",
      transportStatus: d.transportStatus || "",
      driverName: d.driverName || "",
      vehicleName: d.vehicleName || d.vehicleNumber || "",
      returnedAt: r.returnedAt || null,
      orderObjectId: r.orderId ? String(r.orderId) : "",
      orderNumber: order?.orderId ?? null,
      publicOrderCode: order?.publicOrderCode || "",
      farmerName: farmerLabel(order?.farmer),
      batchNumber: r.batchNumber || "",
      pollyhouse: r.pollyhouse || "",
      quantity: toInt(r.quantity),
      restoredTo: r.sowBucket ? "sowing" : "shed",
      source: /^whatsapp/i.test(reason) ? "whatsapp" : "app",
      reason,
    };
  });

  const q = String(search || "").trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) =>
      [
        r.transportId,
        r.driverName,
        r.vehicleName,
        r.orderNumber,
        r.publicOrderCode,
        r.farmerName,
        r.batchNumber,
        r.pollyhouse,
      ]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ")
        .includes(q)
    );
  }

  const total = rows.length;
  const totalPlants = rows.reduce((s, r) => s + r.quantity, 0);
  const vehicles = new Set(rows.map((r) => r.transportId)).size;
  rows = rows.slice(sk, sk + lim).map((r, i) => ({ ...r, srNo: sk + i + 1 }));

  return { rows, total, totalPlants, vehicles };
}
