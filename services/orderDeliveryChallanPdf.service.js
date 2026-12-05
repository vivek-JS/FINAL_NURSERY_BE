import Order from "../models/order.model.js";
import Dispatch from "../models/dispatch.model.js";
import { uploadToS3 } from "./uploadService.js";
import { buildDeliveryChallanPdfBuffer } from "./dispatchPdfDocuments.service.js";
import { assertLinkedAgriLoadForDc } from "./linkedAgriLoadGuard.service.js";
import { ensureOrderDcNumbersIfEligible } from "./ensureOrderDcForChallan.service.js";
import { farmerGroupKey } from "../../shared/dispatch-documents/farmerChallanGroup.js";

/**
 * Load order lean with populates needed for DC HTML.
 */
async function loadOrderLeanForDcPdf(orderId) {
  return applyDcPdfPopulates(Order.findById(orderId)).lean();
}

function applyDcPdfPopulates(query) {
  return query
    .populate({
      path: "farmer",
      select:
        "name mobileNumber village talukaName districtName stateName state taluka district aadharNumber aadhaarNumber",
    })
    .populate({ path: "salesPerson", select: "name phoneNumber" })
    .populate({ path: "plantName", select: "name variety type subtypes" })
    .populate({ path: "cavity", select: "name cavity numberPerCrate" })
    .populate({ path: "bookingSlot", select: "startDay endDay month" });
}

async function sourceDispatchForOrder(order) {
  const dispatches = await Dispatch.find({ orderIds: order._id })
    .select(
      "transportId driverName vehicleName vehicleNumber orderIds orderDispatchDetails transportStatus"
    )
    .sort({ createdAt: -1 })
    .lean();
  if (order?.currentDispatchId) {
    const current = dispatches.find(
      (item) => String(item._id) === String(order.currentDispatchId)
    );
    if (current) return current;
  }
  let source = null;
  for (const dispatch of dispatches) {
    const row = (dispatch.orderDispatchDetails || []).find(
      (item) => String(item.orderId) === String(order._id)
    );
    if (!source) source = dispatch;
    if (Array.isArray(row?.crates) && row.crates.length > 0) {
      source = dispatch;
      break;
    }
  }
  return source;
}

async function challanDispatchForOrder(order) {
  const source = await sourceDispatchForOrder(order);
  const history = Array.isArray(order.dispatchHistory) ? order.dispatchHistory : [];
  const lastHistory =
    [...history].reverse().find((row) => row?.driverName || row?.vehicleName) || null;
  const driverName = String(source?.driverName || lastHistory?.driverName || "").trim();
  const vehicleName = String(
    source?.vehicleNumber || source?.vehicleName || lastHistory?.vehicleName || ""
  ).trim();
  if (!source) {
    return {
      dispatch: {
        _id: null,
        transportId: "INSTANT",
        driverName: driverName || "—",
        vehicleName: vehicleName || "—",
        orderIds: [order],
        orderDispatchDetails: [
          {
            orderId: order._id,
            dispatchQuantity: Number(order.numberOfPlants || order.totalPlants || 0),
            crates: [],
          },
        ],
        plantsDetails: [],
      },
      group: [order],
    };
  }

  const ids = (source.orderIds || []).map((item) => item?._id || item).filter(Boolean);
  const loaded = await applyDcPdfPopulates(Order.find({ _id: { $in: ids } })).lean();
  const key = farmerGroupKey(order);
  const group = loaded.filter((item) => farmerGroupKey(item) === key);
  const members = group.length ? group : [order];
  const memberIds = new Set(members.map((item) => String(item._id)));
  const details = (source.orderDispatchDetails || []).filter((row) =>
    memberIds.has(String(row.orderId))
  );
  for (const member of members) {
    if (details.some((row) => String(row.orderId) === String(member._id))) continue;
    details.push({
      orderId: member._id,
      dispatchQuantity: Number(member.numberOfPlants || member.totalPlants || 0),
      crates: [],
    });
  }
  return {
    dispatch: {
      _id: source._id,
      transportId: source.transportId || "INSTANT",
      transportStatus: source.transportStatus || "",
      driverName: driverName || "—",
      vehicleName: vehicleName || "—",
      orderIds: members,
      orderDispatchDetails: details,
      plantsDetails: [],
    },
    group: members,
  };
}

const DC_LOCKED_MESSAGE =
  "This delivery challan is already generated. It cannot be edited or regenerated.";

export function isFinalDcPdf(url) {
  const value = String(url || "").trim();
  if (!/^https?:\/\//i.test(value)) return false;
  if (/mock-reports\.example\.com|example\.com|YOUR_DOMAIN|localhost|127\.0\.0\.1/i.test(value)) {
    return false;
  }
  return true;
}

/**
 * Generate the per-order delivery challan PDF once.
 * A saved PDF is final: force does not replace it.
 * @returns {{ deliveryChallanPdfUrl, deliveryChallanPdfGeneratedAt, deliveryChallanPdfHistory }}
 */
export async function generateAndSaveOrderDeliveryChallanPdf(orderId, options = {}) {
  const force = Boolean(options.force);
  const asCancelled = Boolean(options.asCancelled);
  const generatedBy = options.generatedBy || null;
  /** Numbers are issued only via ensure-delivery-challan-numbers (Dispatched Vehicles → Delivery Challan). */
  const assignNumber = options.assignNumber === true;

  const order = await loadOrderLeanForDcPdf(orderId);
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  await assertLinkedAgriLoadForDc(orderId);

  let packed = null;
  const loadPacked = async () => {
    if (!packed) packed = await challanDispatchForOrder(order);
    return packed;
  };

  if (assignNumber) {
    const ready = await loadPacked();
    const ensured = await ensureOrderDcNumbersIfEligible(order, null, ready.dispatch);
    const setFields = ensured?.setFields || {};
    if (Object.keys(setFields).length) {
      await Order.updateOne({ _id: order._id }, { $set: setFields });
      Object.assign(order, setFields);
    }
  }

  const hasDc =
    String(order.officialDeliveryChallanNumber || "").trim() ||
    String(order.officialNonBillableDeliveryChallanNumber || "").trim() ||
    String(order.deliveryChallanInvoiceNumber || "").trim();
  if (!hasDc) {
    const err = new Error("Order has no delivery challan number yet");
    err.statusCode = 400;
    throw err;
  }

  const existingUrl = String(order.deliveryChallanPdfUrl || "").trim();
  if (isFinalDcPdf(existingUrl) && !asCancelled) {
    if (force) {
      const err = new Error(DC_LOCKED_MESSAGE);
      err.statusCode = 409;
      throw err;
    }
    return {
      number: currentDcNumber(order),
      deliveryChallanPdfUrl: existingUrl,
      deliveryChallanPdfGeneratedAt: order.deliveryChallanPdfGeneratedAt || null,
      deliveryChallanPdfHistory: Array.isArray(order.deliveryChallanPdfHistory)
        ? order.deliveryChallanPdfHistory
        : [],
    };
  }

  const ready = await loadPacked();
  const { dispatch: fakeDispatch, group } = ready;
  const buf = await buildDeliveryChallanPdfBuffer(fakeDispatch);
  const oid = String(order._id);
  const stamp = Date.now();
  const url = await uploadToS3(buf, `order-delivery-challan-${oid}-${stamp}.pdf`, {
    folder: `order-pdfs/${oid}`,
  });
  const now = new Date();

  const update = {
    $set: {
      deliveryChallanPdfUrl: url,
      deliveryChallanPdfGeneratedAt: now,
    },
  };

  if (existingUrl) {
    update.$push = {
      deliveryChallanPdfHistory: {
        url: existingUrl,
        generatedAt: order.deliveryChallanPdfGeneratedAt || null,
        replacedAt: now,
        generatedBy: generatedBy || undefined,
      },
    };
  }

  const updated = await Order.findByIdAndUpdate(order._id, update, { new: true })
    .select("deliveryChallanPdfUrl deliveryChallanPdfGeneratedAt deliveryChallanPdfHistory")
    .lean();

  for (const member of group) {
    if (String(member._id) === String(order._id)) continue;
    const previous = String(member.deliveryChallanPdfUrl || "").trim();
    const siblingUpdate = {
      $set: {
        deliveryChallanPdfUrl: url,
        deliveryChallanPdfGeneratedAt: now,
      },
    };
    if (previous && previous !== url) {
      siblingUpdate.$push = {
        deliveryChallanPdfHistory: {
          url: previous,
          generatedAt: member.deliveryChallanPdfGeneratedAt || null,
          replacedAt: now,
          generatedBy: generatedBy || undefined,
        },
      };
    }
    await Order.findByIdAndUpdate(member._id, siblingUpdate);
  }

  return {
    number: currentDcNumber(order),
    deliveryChallanPdfUrl: updated?.deliveryChallanPdfUrl || url,
    deliveryChallanPdfGeneratedAt: updated?.deliveryChallanPdfGeneratedAt || now,
    deliveryChallanPdfHistory: Array.isArray(updated?.deliveryChallanPdfHistory)
      ? updated.deliveryChallanPdfHistory
      : [],
  };
}

function currentDcNumber(order) {
  return (
    String(order?.officialDeliveryChallanNumber || "").trim() ||
    String(order?.officialNonBillableDeliveryChallanNumber || "").trim() ||
    String(order?.deliveryChallanInvoiceNumber || "").trim()
  );
}

/**
 * First print keeps the current number.
 * Regenerating a challan that already has a PDF cancels that number and generates the next one.
 */
export async function regenerateOrCreateDeliveryChallanPdf(orderId, { generatedBy = null } = {}) {
  const order = await Order.findById(orderId)
    .select(
      "deliveryChallanPdfUrl officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber deliveryChallanInvoiceNumber"
    )
    .lean();
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  const previousNumber = currentDcNumber(order);
  if (!previousNumber) {
    const err = new Error(
      "Delivery challan number is issued only from Dispatched Vehicles → Delivery Challan"
    );
    err.statusCode = 400;
    throw err;
  }
  if (!isFinalDcPdf(order.deliveryChallanPdfUrl)) {
    const data = await generateAndSaveOrderDeliveryChallanPdf(orderId, {
      force: false,
      assignNumber: false,
      generatedBy,
    });
    return {
      ...data,
      number: previousNumber,
      previousNumber: "",
      message: `Delivery challan ${previousNumber} generated.`,
    };
  }

  const { reissueDeliveryChallanNumber } = await import("./voidDeliveryChallan.service.js");
  const reissued = await reissueDeliveryChallanNumber({
    orderId,
    userId: generatedBy,
    reason: "ledger:regenerate",
  });
  let data = {};
  try {
    data = await generateAndSaveOrderDeliveryChallanPdf(orderId, {
      force: true,
      assignNumber: false,
      generatedBy,
    });
  } catch (error) {
    error.message = `New delivery challan ${reissued.number} generated. ${reissued.previousNumber} is cancelled. The PDF was not saved.`;
    throw error;
  }
  return {
    ...data,
    number: reissued.number,
    previousNumber: reissued.previousNumber,
    message: `New delivery challan ${reissued.number} generated. ${reissued.previousNumber} is cancelled.`,
  };
}

export function scheduleOrderDeliveryChallanPdf(orderId) {
  if (!orderId) return;
  setImmediate(() => {
    (async () => {
      try {
        await generateAndSaveOrderDeliveryChallanPdf(orderId, {
          force: false,
          assignNumber: false,
        });
        const { ensureOrderDispatchWhatsAppOnce } = await import(
          "./orderDispatchWhatsApp.service.js"
        );
        await ensureOrderDispatchWhatsAppOnce(orderId, { allowManualResend: false });
      } catch (err) {
        console.error(
          `[scheduleOrderDeliveryChallanPdf] order=${orderId}:`,
          err?.message || err
        );
      }
    })();
  });
}
