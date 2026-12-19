import Order from "../models/order.model.js";
import Farmer from "../models/farmer.model.js";
import generateResponse from "./responseFormat.js";
import escapeRegex from "./escapeRegex.js";
import {
  parseOrderListDateDdMmYyyy,
  parseOrderStatusList,
  resolveOrderStatusTokens,
} from "./orderListQuery.js";

const LIST_FIELDS = [
  "orderId",
  "publicOrderCode",
  "orderStatus",
  "numberOfPlants",
  "additionalPlants",
  "totalPlants",
  "remainingPlants",
  "rate",
  "freightCharges",
  "freight",
  "payment.paidAmount",
  "payment.paymentStatus",
  "payment.remark",
  "orderPaymentStatus",
  "deliveryDate",
  "orderBookingDate",
  "farmReadyDate",
  "dispatchDayKey",
  "dispatchTargetDate",
  "bookingSlot",
  "farmer",
  "plantName",
  "plantSubtype",
  "cavity",
  "dealerOrder",
  "dealer",
  "salesPerson",
].join(" ");

const isSet = (value) => value != null && String(value).trim() !== "";

/** Board list and the calling-queue URL. Skips slot/history joins. */
export function shouldFastOrderList(query = {}) {
  if (isSet(query.search)) return false;
  if (isSet(query.slotId) || isSet(query.orderIds) || isSet(query.salesPerson) || isSet(query.dealer)) return false;
  if (String(query.exportAll) === "true" || String(query.unsown) === "true") return false;
  if (String(query.plantTotals) === "true" || String(query.farmReady) === "true") return false;
  if (String(query.view || "") === "board") return true;

  const statuses = parseOrderStatusList(query.status);
  return (
    String(query.dispatched) !== "true" &&
    String(query.ready_for_dispatch) !== "true" &&
    String(query.dateRangeField || "").toLowerCase() === "delivery" &&
    statuses.includes("ACCEPTED") &&
    statuses.includes("FARM_READY")
  );
}

function roleFilter(user) {
  const title = user?.jobTitle || user?.role;
  if (title === "SALES" && user?._id) return { salesPerson: user._id };
  if (title === "DEALER" && user?._id) {
    return { $or: [{ dealer: user._id }, { salesPerson: user._id }] };
  }
  return null;
}

function exactName(value) {
  return new RegExp(`^${escapeRegex(String(value).trim())}$`, "i");
}

async function placeFarmerIds(query) {
  const clauses = [];
  if (isSet(query.village)) clauses.push({ village: exactName(query.village) });
  if (isSet(query.district)) {
    const match = exactName(query.district);
    clauses.push({ $or: [{ district: match }, { districtName: match }] });
  }
  if (isSet(query.taluka)) {
    const match = exactName(query.taluka);
    clauses.push({ $or: [{ taluka: match }, { talukaName: match }] });
  }
  if (!clauses.length) return null;
  const rows = await Farmer.find(clauses.length === 1 ? clauses[0] : { $and: clauses })
    .select("_id")
    .limit(8000)
    .lean();
  return rows.map((row) => row._id);
}

function listFilter(query, user, farmerIds) {
  const ready = String(query.ready_for_dispatch) === "true";
  const statuses = ready
    ? ["READY_FOR_DISPATCH"]
    : resolveOrderStatusTokens(query.needsDispatch, query.status);
  const statusMatch = statuses.length ? { orderStatus: { $in: statuses } } : {};
  const start = parseOrderListDateDdMmYyyy(query.startDate, false);
  const end = parseOrderListDateDdMmYyyy(query.endDate, true);
  const useDates =
    !ready &&
    start &&
    end &&
    String(query.dispatched) !== "true";
  let dateMatch = null;
  if (useDates && String(query.includePastDueBeyondRange) === "true") {
    dateMatch = {
      $or: [
        { deliveryDate: { $gte: start, $lte: end } },
        { deliveryDate: { $lt: start } },
      ],
    };
  } else if (useDates) {
    dateMatch = { deliveryDate: { $gte: start, $lte: end } };
  }
  const parts = [statusMatch, dateMatch, roleFilter(user)].filter((part) => part && Object.keys(part).length);
  if (query.plantId) parts.push({ plantName: query.plantId });
  if (query.subtypeId) parts.push({ plantSubtype: query.subtypeId });
  if (farmerIds) parts.push({ farmer: { $in: farmerIds } });
  if (!parts.length) return {};
  if (parts.length === 1) return parts[0];
  return { $and: parts };
}

function personRef(value) {
  if (!value) return null;
  if (typeof value === "object") return { _id: value._id, id: value._id, name: value.name || "" };
  return value;
}

function subtypeName(plant, subtypeId) {
  const list = Array.isArray(plant?.subtypes) ? plant.subtypes : [];
  const hit = list.find((row) => String(row?._id) === String(subtypeId));
  return hit?.name || hit?.subtypeName || "";
}

const COLLECTED_PAYMENT = new Set(["COLLECTED", "BANK_VERIFIED"]);

function paymentSummary(doc, plants, extra) {
  const rate = Number(doc.rate) || 0;
  const freight = Math.max(0, Number(doc.freightCharges) || 0);
  const total = Math.max(0, rate * (plants + extra) + freight);
  const rows = Array.isArray(doc.payment) ? doc.payment : [];
  const collected = rows.reduce((sum, row) => {
    if (!COLLECTED_PAYMENT.has(String(row?.paymentStatus || "").toUpperCase())) return sum;
    return sum + (Number(row?.paidAmount) || 0);
  }, 0);
  const remark = rows
    .map((row) => String(row?.remark || "").trim())
    .filter(Boolean)
    .slice(-1)[0] || "";
  return {
    rate,
    collected,
    remaining: Math.max(0, total - collected),
    total,
    remark,
    orderPaymentStatus: doc.orderPaymentStatus || null,
    payment: rows.map((row) => ({
      paidAmount: Number(row?.paidAmount) || 0,
      paymentStatus: row?.paymentStatus || "",
      remark: row?.remark || "",
    })),
  };
}

function toBoardRow(doc) {
  const plant = doc.plantName && typeof doc.plantName === "object" ? doc.plantName : null;
  const farmer = doc.farmer && typeof doc.farmer === "object" ? doc.farmer : null;
  const plants = Number(doc.numberOfPlants) || 0;
  const extra = Number(doc.additionalPlants) || 0;
  const pay = paymentSummary(doc, plants, extra);
  return {
    id: doc._id,
    _id: doc._id,
    orderId: doc.orderId,
    publicOrderCode: doc.publicOrderCode,
    orderStatus: doc.orderStatus,
    numberOfPlants: doc.numberOfPlants,
    additionalPlants: extra,
    totalPlants: doc.totalPlants != null ? doc.totalPlants : plants + extra,
    remainingPlants: doc.remainingPlants,
    rate: doc.rate,
    freightCharges: Math.max(0, Number(doc.freightCharges) || 0),
    freight: doc.freight || null,
    payment: pay.payment,
    orderPaymentStatus: pay.orderPaymentStatus,
    paymentCollected: pay.collected,
    paymentRemaining: pay.remaining,
    paymentTotal: pay.total,
    paymentRemark: pay.remark,
    deliveryDate: doc.deliveryDate,
    orderBookingDate: doc.orderBookingDate,
    farmReadyDate: doc.farmReadyDate,
    dispatchDayKey: doc.dispatchDayKey,
    dispatchTargetDate: doc.dispatchTargetDate,
    bookingSlot: doc.bookingSlot,
    farmer: farmer
      ? {
          name: farmer.name,
          mobileNumber: farmer.mobileNumber,
          village: farmer.village,
          taluka: farmer.taluka,
          talukaName: farmer.talukaName,
          district: farmer.district,
          districtName: farmer.districtName,
          state: farmer.state,
          stateName: farmer.stateName,
          isPremium: Boolean(farmer.isPremium),
        }
      : null,
    plantType: plant
      ? { id: plant._id, name: plant.name, sowingAllowed: Boolean(plant.sowingAllowed) }
      : null,
    plantSubtype: { id: doc.plantSubtype, name: subtypeName(plant, doc.plantSubtype) },
    cavity:
      doc.cavity && typeof doc.cavity === "object"
        ? {
            _id: doc.cavity._id,
            id: doc.cavity._id,
            name: doc.cavity.name,
            cavity: doc.cavity.cavity,
            numberPerCrate: doc.cavity.numberPerCrate,
          }
        : doc.cavity || null,
    dealerOrder: Boolean(doc.dealerOrder),
    dealer: personRef(doc.dealer),
    salesPerson: personRef(doc.salesPerson),
  };
}

export async function maybeBoardOrderList(req, res, next) {
  if (!shouldFastOrderList(req.query || {})) return next();
  try {
    const query = req.query || {};
    const farmerIds = await placeFarmerIds(query);
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.min(40, Math.max(1, parseInt(query.limit, 10) || 10));
    if (farmerIds && !farmerIds.length) {
      return res.status(200).json(
        generateResponse("Success", "Order found successfully", {
          data: [],
          total: 0,
          totalPages: 1,
          currentPage: page,
          limit,
          hasPaginationParams: true,
        })
      );
    }
    const filter = listFilter(query, req.user, farmerIds);
    const readyQueue = String(query.ready_for_dispatch) === "true";
    const sort = readyQueue
      ? { dispatchTargetDate: -1, deliveryDate: 1, _id: 1 }
      : { deliveryDate: 1, _id: 1 };
    const [total, docs] = await Promise.all([
      Order.countDocuments(filter),
      Order.find(filter)
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit)
        .select(LIST_FIELDS)
        .populate({
          path: "farmer",
          select: "name mobileNumber village taluka talukaName district districtName state stateName isPremium",
        })
        .populate({
          path: "plantName",
          select: "name sowingAllowed subtypes._id subtypes.name subtypes.subtypeName",
        })
        .populate({
          path: "cavity",
          select: "name cavity numberPerCrate",
        })
        .populate({ path: "dealer", select: "name" })
        .populate({ path: "salesPerson", select: "name" })
        .lean(),
    ]);
    const totalPages = Math.ceil(total / limit) || 1;
    return res.status(200).json(
      generateResponse("Success", "Order found successfully", {
        data: docs.map(toBoardRow),
        total,
        totalPages,
        currentPage: page,
        limit,
        hasPaginationParams: true,
      })
    );
  } catch (error) {
    return next(error);
  }
}
