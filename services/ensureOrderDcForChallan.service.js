import Order from "../models/order.model.js";
import { allocateOfficialDcNumber, orderDcPlantGroup } from "./officialDeliveryChallan.service.js";
import { hasPendingLinkedAgriLoadForOrder } from "./linkedAgriLoadGuard.service.js";

function orderHasAnyDcNumber(orderDoc) {
  return Boolean(challanLabelOf(orderDoc));
}

export function farmerIdOf(orderDoc) {
  const farmer = orderDoc?.farmer;
  if (!farmer) return "";
  if (typeof farmer === "object" && farmer._id) return String(farmer._id);
  return String(farmer);
}

function regularLabel(orderDoc) {
  return String(orderDoc?.officialDeliveryChallanNumber || "").trim();
}

function pandurangLabel(orderDoc) {
  return String(orderDoc?.officialNonBillableDeliveryChallanNumber || "").trim();
}

export function officialChallanLabelOf(orderDoc) {
  return regularLabel(orderDoc) || pandurangLabel(orderDoc);
}

export function challanLabelOf(orderDoc) {
  return (
    officialChallanLabelOf(orderDoc) ||
    String(orderDoc?.deliveryChallanInvoiceNumber || "").trim()
  );
}

function dcValue(label) {
  const match = String(label || "").trim().match(/(\d+)\s*$/);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function lowestLabel(labels) {
  const rows = labels.filter(Boolean);
  if (!rows.length) return "";
  return rows.slice().sort((a, b) => dcValue(a) - dcValue(b) || a.localeCompare(b))[0];
}

async function farmerOrdersOnDispatch(orderDoc, dispatchDoc, session) {
  const farmerId = farmerIdOf(orderDoc);
  if (!farmerId || !dispatchDoc) return [];
  const ids = dispatchOrderIds(dispatchDoc);
  const dispatchId = dispatchDoc?._id;
  const onThisVehicle = [];
  if (ids.length) onThisVehicle.push({ _id: { $in: ids } });
  if (dispatchId) onThisVehicle.push({ currentDispatchId: dispatchId });
  if (!onThisVehicle.length) return [];
  return Order.find({ farmer: farmerId, $or: onThisVehicle })
    .select(
      "officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber deliveryChallanInvoiceNumber deliveryChallanPdfUrl deliveryChallanPdfGeneratedAt"
    )
    .session(session || null);
}

async function releaseOfficialNumber(orderDoc, keepLabel, session) {
  const released = regularLabel(orderDoc);
  if (!released || released === keepLabel || dcValue(released) <= dcValue(keepLabel)) return false;
  const pdfUrl = String(orderDoc.deliveryChallanPdfUrl || "").trim();
  const update = {
    $unset: { officialDeliveryChallanNumber: "" },
    $set: {
      deliveryChallanInvoiceNumber: keepLabel,
      deliveryChallanPdfUrl: "",
      deliveryChallanPdfGeneratedAt: null,
    },
    $push: {
      deliveryChallanNumberHistory: {
        number: released,
        field: "official",
        status: "CANCELLED",
        reason: "same-farmer-lower-dc-kept",
        dispatchId: orderDoc.currentDispatchId || undefined,
        cancelledAt: new Date(),
        pdfUrl: pdfUrl || "",
      },
    },
  };
  if (pdfUrl) {
    update.$push.deliveryChallanPdfHistory = {
      url: pdfUrl,
      generatedAt: orderDoc.deliveryChallanPdfGeneratedAt || null,
      replacedAt: new Date(),
    };
  }
  await Order.updateOne({ _id: orderDoc._id }, update, { session: session || undefined });
  orderDoc.officialDeliveryChallanNumber = undefined;
  orderDoc.deliveryChallanInvoiceNumber = keepLabel;
  orderDoc.deliveryChallanPdfUrl = "";
  return true;
}

/** One farmer on a vehicle keeps the earlier regular DC. A later regular number stays a gap. Papaya Pandurang numbers are left alone. */
export async function releaseExtraFarmerDcNumbers(orderDoc, dispatchDoc, session = null) {
  const rows = await farmerOrdersOnDispatch(orderDoc, dispatchDoc, session);
  const keep = lowestLabel(rows.map(regularLabel));
  if (!keep) return "";
  for (const row of rows) {
    const label = regularLabel(row);
    if (!label || label === keep) continue;
    await releaseOfficialNumber(row, keep, session);
    if (String(row._id) === String(orderDoc?._id)) {
      orderDoc.officialDeliveryChallanNumber = undefined;
      orderDoc.deliveryChallanInvoiceNumber = keep;
      orderDoc.deliveryChallanPdfUrl = "";
    }
  }
  return keep;
}

function dispatchOrderIds(dispatchDoc) {
  const ids = [];
  for (const order of dispatchDoc?.orderIds || []) {
    const id = order?._id || order;
    if (id) ids.push(String(id));
  }
  for (const row of dispatchDoc?.orderDispatchDetails || []) {
    if (row?.orderId) ids.push(String(row.orderId));
  }
  return [...new Set(ids)];
}

async function siblingOrders(orderDoc, dispatchDoc, session) {
  const farmerId = farmerIdOf(orderDoc);
  if (!farmerId || !dispatchDoc || !orderDoc?._id) return [];
  const ids = dispatchOrderIds(dispatchDoc).filter((id) => id !== String(orderDoc._id));
  const dispatchId = dispatchDoc?._id;
  if (!ids.length && !dispatchId) return [];
  const onThisVehicle = [];
  if (ids.length) onThisVehicle.push({ _id: { $in: ids } });
  if (dispatchId) onThisVehicle.push({ currentDispatchId: dispatchId });
  return Order.find({
    _id: { $ne: orderDoc._id },
    farmer: farmerId,
    $or: onThisVehicle,
  })
    .select(
      "officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber deliveryChallanInvoiceNumber"
    )
    .session(session || null)
    .lean();
}

/** Regular DC already used by this farmer on the vehicle. Papaya Pandurang numbers are not shared here. */
export async function findSharedFarmerChallanLabel(orderDoc, dispatchDoc, session = null) {
  const siblings = await siblingOrders(orderDoc, dispatchDoc, session);
  const official = siblings.map(regularLabel).filter(Boolean);
  if (official.length) return lowestLabel(official);
  return siblings.map((row) => String(row?.deliveryChallanInvoiceNumber || "").trim()).find(Boolean) || "";
}

async function findSharedPandurangLabel(orderDoc, dispatchDoc, session) {
  const siblings = await siblingOrders(orderDoc, dispatchDoc, session);
  return lowestLabel(siblings.map(pandurangLabel));
}

/**
 * One regular DC per farmer on a dispatch.
 * Papaya Pandurang takes the next number on officialNonBillableDeliveryChallanNumber
 * and is not folded into the regular number. Numbers already stored are not changed.
 */
export async function assignDispatchChallanFields(orderDoc, dispatchDoc, session = null) {
  await releaseExtraFarmerDcNumbers(orderDoc, dispatchDoc, session);
  const group = await orderDcPlantGroup(orderDoc, session);
  const setFields = {};
  let primaryLabel = regularLabel(orderDoc) || pandurangLabel(orderDoc) || "";

  if (group !== "pandurang" && !regularLabel(orderDoc)) {
    const shared = await findSharedFarmerChallanLabel(orderDoc, dispatchDoc, session);
    if (shared) {
      if (String(orderDoc?.deliveryChallanInvoiceNumber || "").trim() !== shared) {
        setFields.deliveryChallanInvoiceNumber = shared;
      }
      primaryLabel = shared;
    } else {
      const issued = await allocateOfficialDcNumber(session);
      setFields.officialDeliveryChallanNumber = issued;
      orderDoc.officialDeliveryChallanNumber = issued;
      primaryLabel = issued;
    }
  }

  if ((group === "pandurang" || group === "mixed") && !pandurangLabel(orderDoc)) {
    const shared = await findSharedPandurangLabel(orderDoc, dispatchDoc, session);
    const number = shared || (await allocateOfficialDcNumber(session));
    setFields.officialNonBillableDeliveryChallanNumber = number;
    orderDoc.officialNonBillableDeliveryChallanNumber = number;
    if (!primaryLabel || group === "pandurang") primaryLabel = number;
  }

  return {
    billable: regularLabel(orderDoc) || null,
    nonBillable: pandurangLabel(orderDoc) || null,
    primaryLabel: primaryLabel || null,
    setFields,
    shared: Boolean(setFields.deliveryChallanInvoiceNumber) && !setFields.officialDeliveryChallanNumber,
  };
}

/**
 * Allocate CMS delivery-challan sequence numbers when the order is eligible
 * but official DC fields are still empty.
 * Called only from Dispatched Vehicles → Delivery Challan (ensure endpoint).
 */
export async function ensureOrderDcNumbersIfEligible(orderDoc, session = null, dispatchDoc = null) {
  if (!orderDoc?._id) {
    return { setFields: {}, primaryLabel: null, order: orderDoc };
  }

  if (orderHasAnyDcNumber(orderDoc)) {
    return { setFields: {}, primaryLabel: null, order: orderDoc };
  }

  const status = String(orderDoc.orderStatus || "").toUpperCase();
  if (status === "CANCELLED" || status === "REJECTED") {
    return { setFields: {}, primaryLabel: null, order: orderDoc };
  }

  // On a vehicle: issue when office clicks Delivery Challan.
  // Partial loads stay DISPATCH_PROCESS and still get a number, same as DISPATCHED.
  // Also allow DISPATCHED / remaining=0 orders (instant) even before load.
  const onDispatch = Boolean(dispatchDoc?._id || orderDoc.currentDispatchId);
  const remaining =
    orderDoc.remainingPlants != null && Number.isFinite(Number(orderDoc.remainingPlants))
      ? Number(orderDoc.remainingPlants)
      : null;

  const issueStatuses = new Set([
    "DISPATCHED",
    "DISPATCH_PROCESS",
    "COMPLETED",
    "PARTIALLY_COMPLETED",
  ]);
  let eligible = onDispatch && issueStatuses.has(status);
  if (!eligible && remaining === 0 && (status === "DISPATCHED" || status === "DISPATCH_PROCESS")) {
    eligible = !(await hasPendingLinkedAgriLoadForOrder(orderDoc._id, session));
  }

  if (!eligible) {
    return { setFields: {}, primaryLabel: null, order: orderDoc };
  }

  const ensured = await assignDispatchChallanFields(orderDoc, dispatchDoc, session);
  const setFields = ensured?.setFields || {};
  if (!Object.keys(setFields).length) {
    return { setFields: {}, primaryLabel: ensured?.primaryLabel || null, order: orderDoc };
  }

  return {
    ...ensured,
    setFields,
    order: { ...orderDoc, ...setFields },
  };
}

/** Ensure DC numbers for every order on a dispatch; returns count updated. */
export async function ensureDispatchOrdersDcNumbers(dispatchDoc, session = null) {
  const orders = Array.isArray(dispatchDoc?.orderIds) ? dispatchDoc.orderIds : [];
  let updated = 0;

  for (const order of orders) {
    const orderId = order?._id || order;
    if (!orderId) continue;

    const fullOrder =
      order && typeof order === "object" && (order.plantName || order.plantLineItems || order.farmer)
        ? order
        : await Order.findById(orderId).session(session || null).lean();
    if (!fullOrder) continue;

    const { setFields } = await ensureOrderDcNumbersIfEligible(fullOrder, session, dispatchDoc);
    if (!Object.keys(setFields).length) continue;

    await Order.findByIdAndUpdate(orderId, { $set: setFields }, { session: session || undefined });
    Object.assign(fullOrder, setFields);
    if (order && typeof order === "object" && order !== fullOrder) Object.assign(order, setFields);
    updated += 1;
  }

  return updated;
}
