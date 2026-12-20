import mongoose from "mongoose";
import Dispatch from "../models/dispatch.model.js";
import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import User from "../models/user.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import Tray from "../models/tray.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";

/**
 * Fields the Complete Orders list actually renders.
 * Leave shed photos and PDF history off the document — those make each row heavy.
 */
export const DISPATCH_LIST_SELECT = [
  "name",
  "transportId",
  "driverName",
  "driverMobile",
  "vehicleName",
  "vehicleNumber",
  "ownerId",
  "driverId",
  "vehicleId",
  "driverRemark",
  "vehicleRemark",
  "routeNotes",
  "isInstantPickup",
  "plantsDetails",
  "orderDispatchDetails",
  "returnedPlants",
  "damagedPlants",
  "transportStatus",
  "deliveryChallanPdfUrl",
  "deliveryChallanPdfGeneratedAt",
  "completeInvoicePdfUrl",
  "completeInvoicePdfGeneratedAt",
  "createdAt",
  "updatedAt",
  "orderIds",
].join(" ");

/** List rows only. Leave pickup lines, crate grids, and payment history off the wire. */
export const DISPATCH_LIST_SUMMARY_SELECT = [
  "name",
  "transportId",
  "driverName",
  "driverMobile",
  "vehicleName",
  "vehicleNumber",
  "ownerId",
  "driverId",
  "vehicleId",
  "driverRemark",
  "vehicleRemark",
  "routeNotes",
  "isInstantPickup",
  "plantsDetails.name",
  "plantsDetails.quantity",
  "plantsDetails.totalPlants",
  "orderDispatchDetails.orderId",
  "orderDispatchDetails.dispatchQuantity",
  "orderDispatchDetails.shedLoadedQuantity",
  "orderDispatchDetails.shedLoadedBatches.batchNumber",
  "orderDispatchDetails.shedLoadedBatches.plants",
  "orderDispatchDetails.shedLoadedBatches.pollyhouse",
  "orderDispatchDetails.shedLoadedBatches.sowingDate",
  "returnedPlants",
  "damagedPlants",
  "transportStatus",
  "deliveryChallanPdfUrl",
  "completeInvoicePdfUrl",
  "createdAt",
  "updatedAt",
  "orderIds",
].join(" ");

const ORDER_LIST_SELECT = [
  "orderId",
  "farmer",
  "dealer",
  "salesPerson",
  "plantName",
  "plantSubtype",
  "plantLineItems",
  "bookingSlot",
  "numberOfPlants",
  "remainingPlants",
  "deliveryDate",
  "rate",
  "dealerOrder",
  "payment",
  "orderStatus",
  "paymentCompleted",
  "returnedPlants",
  "damagedPlants",
  "returnReason",
  "freight.remark",
  "quotaSource",
  "additionalPlants",
  "notes",
  "dispatchHistory",
  "deliveryChallanInvoiceNumber",
  "officialDeliveryChallanNumber",
  "officialNonBillableDeliveryChallanNumber",
  "deliveryChallanPdfUrl",
  "deliveryChallanPdfGeneratedAt",
  "deliveryChallanPdfHistory",
  "printAdvanceOnDc",
].join(" ");

let dispatchListIndexOnce = null;

/** Date + status list scans. Safe to call on every request; createIndex is a no-op once present. */
export function ensureDispatchListIndexes() {
  if (dispatchListIndexOnce) return dispatchListIndexOnce;
  dispatchListIndexOnce = Promise.all([
    Dispatch.collection.createIndex({ isDeleted: 1, createdAt: -1 }),
    Dispatch.collection.createIndex({ isDeleted: 1, transportStatus: 1, createdAt: -1 }),
    Dispatch.collection.createIndex({
      isDeleted: 1,
      transportStatus: 1,
      isInstantPickup: 1,
      createdAt: -1,
    }),
  ]).catch((err) => {
    dispatchListIndexOnce = null;
    console.error("dispatch list index ensure failed", err?.message || err);
  });
  return dispatchListIndexOnce;
}

function asId(value) {
  if (value == null || value === "") return null;
  const raw = typeof value === "object" && value._id ? value._id : value;
  const s = String(raw);
  return mongoose.isValidObjectId(s) ? new mongoose.Types.ObjectId(s) : null;
}

function idKey(value) {
  const id = asId(value);
  return id ? String(id) : "";
}

function uniqIds(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const id = asId(value);
    if (!id) continue;
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(id);
  }
  return out;
}

function toIso(value) {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function defined(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function paidSum(payment) {
  if (!Array.isArray(payment)) return 0;
  return payment.reduce((sum, row) => sum + (Number(row?.paidAmount) || 0), 0);
}

function resolvedPaid(order) {
  if (Array.isArray(order?.payment)) return paidSum(order.payment);
  return Number(order?.paidAmount) || 0;
}

/** Same due as the Complete Orders table: dispatch qty × rate + freight − paid. */
export function orderDueOnDispatch(order, dispatchQty) {
  const qty = Number(dispatchQty ?? order?.numberOfPlants ?? order?.quantity ?? 0) || 0;
  const rate = Number(order?.rate) || 0;
  const freight = Math.max(0, Number(order?.freightCharges) || 0);
  const paid = resolvedPaid(order);
  return Math.max(0, qty * rate + freight - paid);
}

/**
 * Dispatch ids that still have at least one order with a payment balance.
 * `candidates` stay in the caller's sort order.
 */
export async function filterDispatchIdsWithOpenDue(candidates = []) {
  const orderIds = uniqIds(candidates.flatMap((d) => d.orderIds || []));
  if (!orderIds.length) return [];
  const orders = await Order.aggregate([
    { $match: { _id: { $in: orderIds } } },
    {
      $project: {
        rate: 1,
        freightCharges: 1,
        numberOfPlants: 1,
        paidAmount: {
          $sum: {
            $map: {
              input: { $ifNull: ["$payment", []] },
              as: "p",
              in: { $ifNull: ["$$p.paidAmount", 0] },
            },
          },
        },
      },
    },
  ]);
  const byId = new Map(orders.map((order) => [String(order._id), order]));
  const kept = [];
  for (const dispatch of candidates) {
    const details = dispatch.orderDispatchDetails || [];
    const open = (dispatch.orderIds || []).some((rawId) => {
      const order = byId.get(String(rawId));
      if (!order) return false;
      const detail = details.find((row) => String(row?.orderId) === String(rawId));
      return orderDueOnDispatch(order, detail?.dispatchQuantity) > 0.009;
    });
    if (open) kept.push(dispatch._id);
  }
  return kept;
}

async function loadSummaryOrders(ids) {
  if (!ids.length) return [];
  return Order.aggregate([
    { $match: { _id: { $in: ids } } },
    {
      $project: {
        orderId: 1,
        farmer: 1,
        dealer: 1,
        salesPerson: 1,
        plantName: 1,
        plantSubtype: 1,
        numberOfPlants: 1,
        remainingPlants: 1,
        deliveryDate: 1,
        rate: 1,
        freightCharges: 1,
        dealerOrder: 1,
        orderStatus: 1,
        paymentCompleted: 1,
        returnedPlants: 1,
        damagedPlants: 1,
        returnReason: 1,
        freightRemark: { $ifNull: ["$freight.remark", ""] },
        quotaSource: 1,
        additionalPlants: 1,
        deliveryChallanInvoiceNumber: 1,
        officialDeliveryChallanNumber: 1,
        officialNonBillableDeliveryChallanNumber: 1,
        deliveryChallanPdfUrl: 1,
        printAdvanceOnDc: 1,
        plantLineItems: {
          $map: {
            input: { $ifNull: ["$plantLineItems", []] },
            as: "line",
            in: {
              plantName: "$$line.plantName",
              plantSubtype: "$$line.plantSubtype",
              plantNameSnapshot: "$$line.plantNameSnapshot",
              plantSubtypeSnapshot: "$$line.plantSubtypeSnapshot",
            },
          },
        },
        paidAmount: {
          $sum: {
            $map: {
              input: { $ifNull: ["$payment", []] },
              as: "p",
              in: { $ifNull: ["$$p.paidAmount", 0] },
            },
          },
        },
      },
    },
  ]);
}

function cavityIdsOf(dispatches) {
  const ids = [];
  for (const dispatch of dispatches) {
    for (const plant of dispatch.plantsDetails || []) {
      for (const pickup of plant.pickupDetails || []) ids.push(pickup?.cavity);
      for (const crate of plant.crates || []) ids.push(crate?.cavity);
    }
  }
  return uniqIds(ids);
}

function withCavity(row, trayMap) {
  if (!row || typeof row !== "object") return row;
  const cavityId = row.cavity ? String(row.cavity) : "";
  const tray = cavityId ? trayMap.get(cavityId) : null;
  return {
    ...row,
    cavity: cavityId || row.cavity,
    cavityName: tray?.name || row.cavityName || "",
    numberPerCrate: tray ? tray.numberPerCrate : row.numberPerCrate ?? null,
    cavitySize: tray ? tray.cavity : row.cavitySize ?? null,
  };
}

function plantsWithTrays(plantsDetails, trayMap) {
  return (plantsDetails || []).map((plant) => {
    const uniqueCavities = new Set();
    for (const pickup of plant.pickupDetails || []) {
      if (pickup?.cavity) uniqueCavities.add(String(pickup.cavity));
    }
    return {
      ...plant,
      cavityCount: uniqueCavities.size,
      pickupDetails: (plant.pickupDetails || []).map((pickup) => withCavity(pickup, trayMap)),
      crates: (plant.crates || []).map((crate) => withCavity(crate, trayMap)),
    };
  });
}

/**
 * One indexed read for every booking slot on the page.
 * The old per-order lookup unwound every plant slot (multi-MB docs, including trails).
 */
export async function loadBookingSlotsByIds(slotIds) {
  const ids = uniqIds(slotIds);
  if (!ids.length) return new Map();
  const rows = await PlantSlot.aggregate([
    { $match: { "subtypeSlots.slots._id": { $in: ids } } },
    {
      $project: {
        subtypeSlots: {
          $map: {
            input: { $ifNull: ["$subtypeSlots", []] },
            as: "st",
            in: {
              subtypeId: "$$st.subtypeId",
              slots: {
                $map: {
                  input: {
                    $filter: {
                      input: { $ifNull: ["$$st.slots", []] },
                      as: "slot",
                      cond: { $in: ["$$slot._id", ids] },
                    },
                  },
                  as: "slot",
                  in: {
                    _id: "$$slot._id",
                    startDay: "$$slot.startDay",
                    endDay: "$$slot.endDay",
                    month: "$$slot.month",
                  },
                },
              },
            },
          },
        },
      },
    },
  ]);

  const map = new Map();
  for (const doc of rows) {
    for (const subtype of doc.subtypeSlots || []) {
      for (const slot of subtype.slots || []) {
        if (!slot?._id) continue;
        map.set(String(slot._id), {
          _id: slot._id,
          startDay: slot.startDay,
          endDay: slot.endDay,
          month: slot.month,
          subtypeId: subtype.subtypeId,
        });
      }
    }
  }
  return map;
}

function shapeOrder(order, lookup) {
  const farmer = lookup.farmersById.get(idKey(order.farmer));
  const dealer = lookup.usersById.get(idKey(order.dealer));
  const salesPerson = lookup.usersById.get(idKey(order.salesPerson));
  const plant = lookup.plantsById.get(idKey(order.plantName));
  const line0 = Array.isArray(order.plantLineItems) ? order.plantLineItems[0] : null;
  const plantNameId = order.plantName || line0?.plantName;
  const plantSubtypeId = order.plantSubtype || line0?.plantSubtype;
  const subtypeDoc = plant?.subtypes?.find(
    (st) => String(st._id) === String(plantSubtypeId)
  );
  const plantName = plant?.name || line0?.plantNameSnapshot || "";
  const subtypeName = subtypeDoc?.name || line0?.plantSubtypeSnapshot || "";
  const slot = lookup.slotsById.get(idKey(order.bookingSlot));
  const quantity = order.numberOfPlants;
  const rate = order.rate;
  const paid = resolvedPaid(order);
  const lineAmount = (Number(rate) || 0) * (Number(quantity) || 0);

  const farmerDetails = farmer
    ? defined({
        name: farmer.name,
        mobileNumber: farmer.mobileNumber,
        village: farmer.village,
        talukaName: farmer.talukaName || farmer.taluka,
        districtName: farmer.districtName || farmer.district,
        stateName: farmer.stateName || farmer.state,
        aadharNumber: farmer.aadharNumber,
        aadhaarNumber: farmer.aadhaarNumber,
      })
    : {};

  const bookingSlot = slot
    ? defined({
        startDay: slot.startDay,
        endDay: slot.endDay,
        month: slot.month,
        subtypeId: slot.subtypeId,
        _id: slot._id,
      })
    : {};

  return {
    _id: order._id,
    order: order.orderId,
    officialDeliveryChallanNumber: order.officialDeliveryChallanNumber,
    officialNonBillableDeliveryChallanNumber:
      order.officialNonBillableDeliveryChallanNumber || "",
    deliveryChallanInvoiceNumber: order.deliveryChallanInvoiceNumber,
    quantity,
    remainingPlants: order.remainingPlants,
    deliveryDate: toIso(order.deliveryDate) || undefined,
    rate,
    freightCharges: order.freightCharges,
    dealerOrder: order.dealerOrder,
    paidAmount: paid,
    payment: order.payment || [],
    orderStatus: order.orderStatus,
    paymentCompleted: order.paymentCompleted,
    returnedPlants: order.returnedPlants,
    damagedPlants: order.damagedPlants,
    returnReason: order.returnReason || "",
    freightRemark: order.freightRemark || order.freight?.remark || "",
    quotaSource: order.quotaSource,
    additionalPlants: order.additionalPlants,
    numberOfPlants: order.numberOfPlants,
    plantLineItems: order.plantLineItems || [],
    plantNameId,
    plantSubtypeId,
    deliveryChallanPdfUrl: order.deliveryChallanPdfUrl || "",
    deliveryChallanPdfGeneratedAt: order.deliveryChallanPdfGeneratedAt || null,
    deliveryChallanPdfHistory: order.deliveryChallanPdfHistory || [],
    printAdvanceOnDc: order.printAdvanceOnDc !== false,
    plantDetails: defined({ name: plantName, subtypeName }),
    farmerName: farmer?.name || "",
    contact: farmer?.mobileNumber,
    sowingAllowed: Boolean(plant?.sowingAllowed),
    plantType: plantNameId
      ? { _id: plantNameId, name: plantName, sowingAllowed: Boolean(plant?.sowingAllowed) }
      : undefined,
    plantSubtype: plantSubtypeId ? { _id: plantSubtypeId, name: subtypeName } : undefined,
    details: {
      farmer: farmerDetails,
      contact: farmer?.mobileNumber,
      orderNotes: order.notes || undefined,
      dealerOrder: order.dealerOrder,
      plantLineItems: order.plantLineItems || [],
      dealer: dealer
        ? defined({
            name: dealer.name,
            phoneNumber: dealer.phoneNumber,
            location: dealer.location,
            jobTitle: dealer.jobTitle,
          })
        : {},
      payment: order.payment || [],
      quotaSource: order.quotaSource,
      orderid: order._id,
      returnedPlants: order.returnedPlants,
      damagedPlants: order.damagedPlants,
      salesPerson: salesPerson
        ? defined({
            name: salesPerson.name,
            phoneNumber: salesPerson.phoneNumber,
          })
        : {},
      dispatchHistory: order.dispatchHistory || [],
      deliveryChallanInvoiceNumber: order.deliveryChallanInvoiceNumber,
      officialDeliveryChallanNumber: order.officialDeliveryChallanNumber,
      officialNonBillableDeliveryChallanNumber:
        order.officialNonBillableDeliveryChallanNumber || "",
      printAdvanceOnDc: order.printAdvanceOnDc !== false,
      deliveryChallanPdfUrl: order.deliveryChallanPdfUrl || "",
      bookingSlot,
      plantID: plantNameId,
      plantSubtypeID: plantSubtypeId,
      plant: plantName ? { name: plantName } : undefined,
      plantSubtype: subtypeName ? { name: subtypeName } : undefined,
      sowingAllowed: Boolean(plant?.sowingAllowed),
    },
    total: `₹ ${lineAmount}`,
    "Paid Amt": `₹ ${paid}`,
    "remaining Amt": `₹ ${lineAmount - paid}`,
    Delivery:
      bookingSlot.startDay != null
        ? `${bookingSlot.startDay} - ${bookingSlot.endDay} ${bookingSlot.month}, ${new Date().getFullYear()}`
        : "",
  };
}

export function assembleDispatchList(dispatches, lookup) {
  const ordersById = lookup.ordersById;
  return dispatches.map((dispatch) => {
    const orderIds = [];
    for (const rawId of dispatch.orderIds || []) {
      const order = ordersById.get(idKey(rawId));
      if (order) orderIds.push(shapeOrder(order, lookup));
    }
    return {
      _id: dispatch._id,
      name: dispatch.name,
      transportId: dispatch.transportId,
      driverName: dispatch.driverName,
      driverMobile: dispatch.driverMobile || "",
      vehicleName: dispatch.vehicleName,
      vehicleNumber: dispatch.vehicleNumber || "",
      ownerId: dispatch.ownerId || null,
      driverId: dispatch.driverId || null,
      vehicleId: dispatch.vehicleId || null,
      driverRemark: dispatch.driverRemark || "",
      vehicleRemark: dispatch.vehicleRemark || "",
      routeNotes: dispatch.routeNotes || "",
      isInstantPickup: Boolean(dispatch.isInstantPickup),
      plantsDetails: plantsWithTrays(dispatch.plantsDetails, lookup.traysById),
      orderDispatchDetails: dispatch.orderDispatchDetails || [],
      returnedPlants: dispatch.returnedPlants,
      damagedPlants: dispatch.damagedPlants,
      transportStatus: dispatch.transportStatus,
      deliveryChallanPdfUrl: dispatch.deliveryChallanPdfUrl || "",
      deliveryChallanPdfGeneratedAt: toIso(dispatch.deliveryChallanPdfGeneratedAt),
      completeInvoicePdfUrl: dispatch.completeInvoicePdfUrl || "",
      completeInvoicePdfGeneratedAt: toIso(dispatch.completeInvoicePdfGeneratedAt),
      createdAt: toIso(dispatch.createdAt),
      updatedAt: toIso(dispatch.updatedAt),
      orderIds,
    };
  });
}

async function findByIds(model, ids, select) {
  if (!ids.length) return [];
  return model.find({ _id: { $in: ids } }).select(select).lean();
}

function indexById(rows) {
  const map = new Map();
  for (const row of rows) map.set(String(row._id), row);
  return map;
}

function sourceKey(row) {
  return `${String(row?.batchNumber || "").trim()}|${String(row?.sowingDate || "").trim()}`;
}

function dedupeLoadSources(rows) {
  const out = [];
  const seen = new Set();
  for (const row of rows || []) {
    const batchNumber = String(row?.batchNumber || "").trim();
    const sowingDate = String(row?.sowingDate || "").trim();
    if (!batchNumber && !sowingDate) continue;
    const key = `${batchNumber}|${sowingDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      batchNumber,
      sowingDate,
      plants: Math.max(0, Number(row?.plants) || 0),
      pollyhouse: String(row?.pollyhouse || "").trim(),
    });
  }
  return out;
}

/** Already-loaded vehicles keep the batch and sowing date on the outward line. */
async function fillLoadedSourcesFromOutward(dispatches) {
  const loaded = (dispatches || []).filter((dispatch) =>
    (dispatch.orderDispatchDetails || []).some((row) => (Number(row?.shedLoadedQuantity) || 0) > 0)
  );
  const dispatchIds = loaded
    .map((dispatch) => dispatch._id)
    .filter((id) => mongoose.isValidObjectId(String(id || "")));
  if (!dispatchIds.length) return;

  const outwards = await PlantOutward.aggregate([
    { $match: { "secondaryOutward.linkedDispatchId": { $in: dispatchIds } } },
    { $unwind: "$secondaryOutward" },
    {
      $match: {
        "secondaryOutward.linkedDispatchId": { $in: dispatchIds },
        "secondaryOutward.linkedOrderId": { $ne: null },
      },
    },
    {
      $project: {
        batchId: 1,
        dispatchId: "$secondaryOutward.linkedDispatchId",
        orderId: "$secondaryOutward.linkedOrderId",
        sowingDate: { $ifNull: ["$secondaryOutward.sowingDate", ""] },
        plants: { $ifNull: ["$secondaryOutward.numberOfPlants", 0] },
        pollyhouse: { $ifNull: ["$secondaryOutward.pollyhouse", ""] },
      },
    },
  ]);
  if (!outwards.length) return;

  const batchIds = [
    ...new Set(outwards.map((row) => String(row.batchId || "")).filter((id) => mongoose.isValidObjectId(id))),
  ];
  const batches = batchIds.length
    ? await DispatchBatch.find({ _id: { $in: batchIds } }).select("batchNumber").lean()
    : [];
  const batchNumberById = new Map(batches.map((batch) => [String(batch._id), String(batch.batchNumber || "").trim()]));

  const byDispatchOrder = new Map();
  for (const row of outwards) {
    const key = `${row.dispatchId}|${row.orderId}`;
    const list = byDispatchOrder.get(key) || [];
    list.push({
      batchNumber: batchNumberById.get(String(row.batchId || "")) || "",
      sowingDate: String(row.sowingDate || "").trim(),
      plants: Number(row.plants) || 0,
      pollyhouse: String(row.pollyhouse || "").trim(),
    });
    byDispatchOrder.set(key, list);
  }

  for (const dispatch of loaded) {
    for (const detail of dispatch.orderDispatchDetails || []) {
      const found = dedupeLoadSources(byDispatchOrder.get(`${dispatch._id}|${detail.orderId}`));
      if (!found.length) continue;
      const existing = Array.isArray(detail.shedLoadedBatches) ? detail.shedLoadedBatches : [];
      if (!existing.length) {
        detail.shedLoadedBatches = found;
        continue;
      }
      const keys = new Set(existing.map(sourceKey));
      for (const src of found) {
        const dated = existing.find(
          (row) =>
            src.sowingDate &&
            !String(row.sowingDate || "").trim() &&
            (!src.batchNumber || String(row.batchNumber || "").trim() === src.batchNumber || existing.length === 1)
        );
        if (dated) {
          dated.sowingDate = src.sowingDate;
          if (!String(dated.batchNumber || "").trim() && src.batchNumber) dated.batchNumber = src.batchNumber;
          keys.add(sourceKey(dated));
          continue;
        }
        const key = sourceKey(src);
        if (keys.has(key)) continue;
        existing.push(src);
        keys.add(key);
      }
      detail.shedLoadedBatches = existing;
    }
  }
}

export async function hydrateDispatchesForList(dispatches, options = {}) {
  if (!dispatches?.length) return [];
  await fillLoadedSourcesFromOutward(dispatches);
  const summary = Boolean(options.summary);

  const orderIdList = uniqIds(dispatches.flatMap((d) => d.orderIds || []));
  const cavityIds = summary ? [] : cavityIdsOf(dispatches);

  const [orders, trays] = await Promise.all([
    orderIdList.length
      ? summary
        ? loadSummaryOrders(orderIdList)
        : Order.find({ _id: { $in: orderIdList } }).select(ORDER_LIST_SELECT).lean()
      : [],
    summary ? [] : findByIds(Tray, cavityIds, "name cavity numberPerCrate"),
  ]);

  const farmerIds = uniqIds(orders.map((o) => o.farmer));
  const userIds = uniqIds(orders.flatMap((o) => [o.dealer, o.salesPerson]));
  const plantIds = uniqIds(
    orders.flatMap((o) => [o.plantName, ...(o.plantLineItems || []).map((line) => line.plantName)])
  );
  const slotIds = summary
    ? []
    : uniqIds(
        orders.flatMap((o) => [
          o.bookingSlot,
          ...(o.plantLineItems || []).map((line) => line.bookingSlot),
        ])
      );

  const [farmers, users, plants, slotsById] = await Promise.all([
    findByIds(
      Farmer,
      farmerIds,
      "name mobileNumber village taluka talukaName district districtName state stateName aadharNumber aadhaarNumber"
    ),
    findByIds(User, userIds, "name phoneNumber location jobTitle"),
    findByIds(PlantCms, plantIds, "name sowingAllowed subtypes._id subtypes.name"),
    loadBookingSlotsByIds(slotIds),
  ]);

  return assembleDispatchList(dispatches, {
    ordersById: indexById(orders),
    farmersById: indexById(farmers),
    usersById: indexById(users),
    plantsById: indexById(plants),
    slotsById,
    traysById: indexById(trays),
  });
}
