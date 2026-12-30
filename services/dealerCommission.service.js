import mongoose from "mongoose";
import Order from "../models/order.model.js";
import PlantCms from "../models/plantCms.model.js";
import CMS from "../models/cms.model.js";
import DealerCommissionRate from "../models/dealerCommissionRate.model.js";
import DealerCommissionSettlement from "../models/dealerCommissionSettlement.model.js";
import User from "../models/user.model.js";

export const DEFAULT_COMMISSION_RATE = 1;

const EXCLUDED_STATUSES = new Set([
  "REJECTED",
  "CANCELLED",
  "TEMPORARY_CANCELLED",
]);

/**
 * Expected commission applies from ACCEPTED through delivery — on billed (net) plants
 * (booked − returned − damaged), unchanged when order moves to dispatch queue.
 */
export const EXPECTED_COMMISSION_STATUSES = new Set([
  "ACCEPTED",
  "FARM_READY",
  "READY_FOR_DISPATCH",
  "DISPATCH_PROCESS",
  "DISPATCHED",
  "PARTIALLY_COMPLETED",
  "COMPLETED",
]);

const EXPECTED_COMMISSION_EXCLUDED_STATUSES = new Set([
  ...EXCLUDED_STATUSES,
  "PENDING",
  "PROCESSING",
]);

export function orderQualifiesForExpectedCommission(order) {
  const status = String(order?.orderStatus || "").toUpperCase();
  return Boolean(status) && !EXPECTED_COMMISSION_EXCLUDED_STATUSES.has(status);
}

/** Earned/at-risk commission and recognized revenue: delivery complete only. */
export const ACTUAL_COMMISSION_STATUSES = new Set([
  "COMPLETED",
  "PARTIALLY_COMPLETED",
]);

/** Commission sheet counts plants once the order is dispatched or completed. */
export const COMMISSION_SHEET_STATUSES = new Set([
  "DISPATCHED",
  "COMPLETED",
  "PARTIALLY_COMPLETED",
]);

/** @deprecated alias — same as ACTUAL_COMMISSION_STATUSES */
export const COMMISSION_REVENUE_STATUSES = ACTUAL_COMMISSION_STATUSES;

export function isPapayaCommissionException(plantName, subtypeName) {
  if (!plantName || !/papaya/i.test(String(plantName))) return false;
  const st = String(subtypeName || "").trim();
  return /^15\s*NOA$/i.test(st) || /^15\s*R15$/i.test(st);
}

export function getOrderTotalPlants(order) {
  return (order.numberOfPlants || 0) + (order.additionalPlants || 0);
}

/** Billed (net) plants for expected commission: booked minus returns and damage. */
export function getBilledNetPlants(order) {
  const booked = getOrderTotalPlants(order);
  const returned = Number(order.returnedPlants || 0);
  const damaged = Number(order.damagedPlants || 0);
  return Math.max(0, booked - returned - damaged);
}

/** Plants dispatched / delivered to farmer (gross, before returns). */
export function getDeliveredQuantity(order) {
  const total = getOrderTotalPlants(order);
  const historyQty = (order.dispatchHistory || []).reduce(
    (sum, row) => sum + Number(row.quantity || 0),
    0
  );
  if (historyQty > 0) return historyQty;
  const remaining = order.remainingPlants ?? total;
  let delivered = Math.max(0, total - remaining);
  // Completed in prod without dispatchHistory / remainingPlants not zeroed
  if (
    delivered === 0 &&
    ACTUAL_COMMISSION_STATUSES.has(order.orderStatus) &&
    total > 0
  ) {
    delivered = total;
  }
  return delivered;
}

/** @deprecated alias — use getDeliveredQuantity */
export function getDispatchedQty(order) {
  return getDeliveredQuantity(order);
}

/** Net delivered plants for commission: delivered minus returns and damage. */
export function getNetDeliveredQuantity(order) {
  const total = getOrderTotalPlants(order);
  const delivered = getDeliveredQuantity(order);
  const returned = Number(order.returnedPlants || 0);
  const damaged = Number(order.damagedPlants || 0);
  let netDelivered = Math.max(0, delivered - returned - damaged);
  if (
    netDelivered === 0 &&
    ACTUAL_COMMISSION_STATUSES.has(order.orderStatus) &&
    total > 0
  ) {
    netDelivered = Math.max(0, total - returned - damaged);
  }
  return netDelivered;
}

/** @deprecated alias — use getNetDeliveredQuantity */
export function getFinalPlants(order) {
  return getNetDeliveredQuantity(order);
}

export function getCollectedPayment(order) {
  return (order.payment || []).reduce(
    (sum, p) =>
      p?.paymentStatus === "COLLECTED" ? sum + Number(p.paidAmount || 0) : sum,
    0
  );
}

/** CMS village id/name → display label for analytics grouping. */
export async function loadVillageDisplayMap() {
  const rows = await CMS.find({ type: "village" }).select("data").lean();
  const map = new Map();
  for (const row of rows) {
    const name = String(row.data || "").trim();
    if (!name) continue;
    map.set(name, name);
    map.set(row._id.toString(), name);
  }
  return map;
}

function resolveVillageRaw(order) {
  const farmer = order.farmer && typeof order.farmer === "object" ? order.farmer : null;
  const orderFor =
    order.orderFor && typeof order.orderFor === "object" ? order.orderFor : null;
  return (
    String(orderFor?.villageName || orderFor?.village || "").trim() ||
    String(farmer?.village || "").trim() ||
    ""
  );
}

export function resolveOrderVillage(order, villageDisplayMap = null) {
  const raw = resolveVillageRaw(order);
  if (!raw) return "Unknown village";
  const mapped = villageDisplayMap?.get(raw);
  if (mapped) return mapped;
  if (/^[a-f0-9]{24}$/i.test(raw)) return "Unknown village";
  return raw;
}

export function isDealerUser(user) {
  if (!user) return false;
  return user.jobTitle === "DEALER" || user.role === "DEALER";
}

export async function loadCommissionRatesMap() {
  const rates = await DealerCommissionRate.find({ isActive: true }).lean();
  const map = new Map();
  for (const row of rates) {
    const plantId = row.plantId?.toString?.() ?? String(row.plantId);
    const subtypeId = row.subtypeId?.toString?.() ?? String(row.subtypeId);
    map.set(`${plantId}_${subtypeId}`, Number(row.ratePerPlant ?? DEFAULT_COMMISSION_RATE));
  }
  return map;
}

export async function lookupCommissionRateForPlantSubtype(plantId, subtypeId) {
  const plantKey = plantId?.toString?.() ?? String(plantId || "");
  const subtypeKey = subtypeId?.toString?.() ?? String(subtypeId || "");
  if (!plantKey || !subtypeKey) return DEFAULT_COMMISSION_RATE;

  const row = await DealerCommissionRate.findOne({
    plantId: plantKey,
    subtypeId: subtypeKey,
    isActive: true,
  })
    .select("ratePerPlant")
    .lean();

  if (row?.ratePerPlant != null && Number.isFinite(Number(row.ratePerPlant))) {
    return Number(row.ratePerPlant);
  }
  return DEFAULT_COMMISSION_RATE;
}

export function getCommissionRateForOrder(order, ratesMap) {
  if (
    order.commissionRatePerPlant != null &&
    Number.isFinite(Number(order.commissionRatePerPlant))
  ) {
    return Number(order.commissionRatePerPlant);
  }

  const plantId = order.plantName?.toString?.() ?? String(order.plantName || "");
  const subtypeId =
    order.plantSubtype?.toString?.() ?? String(order.plantSubtype || "");
  return ratesMap.get(`${plantId}_${subtypeId}`) ?? DEFAULT_COMMISSION_RATE;
}

/**
 * Fixed crop rates agreed with dealers, by dispatch date (IST).
 * They win over the rate locked on the order and over the rates page.
 */
export const DEALER_CROP_RATE_RULES = [
  { crop: "Banana", match: /banana|केळी/i, ratePerPlant: 0.5, from: "2026-10-01" },
  { crop: "Watermelon", match: /water\s*melon|टरबूज|कलिंगड/i, ratePerPlant: 0.1, from: "2026-10-01" },
];

function istDayStart(ymd) {
  const d = new Date(`${String(ymd || "").slice(0, 10)}T00:00:00.000+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function istDayEnd(ymd) {
  const start = istDayStart(ymd);
  return start ? new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1) : null;
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Date shown on the commission sheet: last dispatch, else delivery, else booking. */
export function getCommissionDate(order) {
  const legs = (order?.dispatchHistory || [])
    .map((h) => (h?.date ? new Date(h.date).getTime() : NaN))
    .filter(Number.isFinite);
  if (legs.length) return new Date(Math.max(...legs));
  const raw = order?.deliveryDate || order?.orderBookingDate || order?.createdAt;
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export function getCropRuleRate(order, plantName) {
  const date = getCommissionDate(order);
  if (!date || !plantName) return null;
  const rule = DEALER_CROP_RATE_RULES.find(
    (r) => r.match.test(String(plantName)) && date >= istDayStart(r.from)
  );
  return rule ? rule.ratePerPlant : null;
}

/** Split order actual commission into earned (paid) vs at-risk (dispatched, payment pending). */
export function splitCommissionAmount(actualCommission) {
  const n = Number(actualCommission || 0);
  if (n > 0) return { earnedCommission: n, atRiskCommission: 0 };
  if (n < 0) return { earnedCommission: 0, atRiskCommission: Math.abs(n) };
  return { earnedCommission: 0, atRiskCommission: 0 };
}

function addCommissionToAgg(agg, metrics) {
  const actual = Number(metrics.actualCommission || 0);
  agg.actualCommission += actual;
  agg.earnedCommission += Number(metrics.earnedCommission || 0);
  agg.atRiskCommission += Number(metrics.atRiskCommission || 0);
}

export function computeOrderCommissionMetrics(
  order,
  ratesMap,
  plantNames,
  subtypeNames,
  options = {}
) {
  const plantId = order.plantName?.toString?.() ?? String(order.plantName || "");
  const subtypeId =
    order.plantSubtype?.toString?.() ?? String(order.plantSubtype || "");
  const rate =
    getCropRuleRate(order, plantNames.get(plantId)) ??
    getCommissionRateForOrder(order, ratesMap);
  const totalPlants = getOrderTotalPlants(order);
  const deliveredQuantity = getDeliveredQuantity(order);
  const netDeliveredQuantity = getNetDeliveredQuantity(order);
  const dispatchedQty = deliveredQuantity;
  const baki = Math.max(0, totalPlants - deliveredQuantity);
  const collected = getCollectedPayment(order);
  const finalPlants = netDeliveredQuantity;
  const bookedOrderValue = totalPlants * Number(order.rate || 0);
  const isCompletedForCommission = ACTUAL_COMMISSION_STATUSES.has(order.orderStatus);
  const recognizedRevenue = isCompletedForCommission
    ? netDeliveredQuantity * Number(order.rate || 0)
    : 0;
  const orderTotalValue = isCompletedForCommission ? recognizedRevenue : bookedOrderValue;

  // Commission = locked rate per plant × net delivered quantity (not booked qty).
  const commissionAmount = roundMoney(netDeliveredQuantity * rate);

  const billedNetPlants = getBilledNetPlants(order);

  let expected = 0;
  const booked = totalPlants;
  if (orderQualifiesForExpectedCommission(order)) {
    expected = roundMoney(billedNetPlants * rate);
  }

  let actual = 0;
  let paymentRatio = 0;
  let baseCommission = 0;
  let unpaidLiability = 0;
  const paymentDue = Math.max(0, orderTotalValue - collected);
  const isPaymentComplete =
    orderTotalValue <= 0 ||
    paymentDue <= 0 ||
    order.orderPaymentStatus === "COMPLETED" ||
    order.paymentCompleted === true;

  if (isCompletedForCommission && netDeliveredQuantity > 0) {
    baseCommission = commissionAmount;
    paymentRatio =
      orderTotalValue > 0 ? Math.min(1, collected / orderTotalValue) : 1;
    if (isPaymentComplete) {
      actual = baseCommission;
      unpaidLiability = 0;
    } else {
      unpaidLiability = baseCommission;
      actual = -baseCommission;
    }
  }

  const { earnedCommission, atRiskCommission } = splitCommissionAmount(actual);

  return {
    orderId: order.orderId || order._id,
    orderMongoId: order._id,
    status: order.orderStatus,
    farmerName:
      order.orderFor?.name ||
      (order.farmer && typeof order.farmer === "object" ? order.farmer.name : "") ||
      "—",
    village: resolveOrderVillage(order, options.villageDisplayMap),
    plantId,
    subtypeId,
    plantName: plantNames.get(plantId) || plantId,
    subtypeName: subtypeNames.get(subtypeId) || subtypeId,
    ratePerPlant: rate,
    booked,
    billedNetPlants,
    baki,
    dispatched: dispatchedQty,
    deliveredQuantity,
    netDeliveredQuantity,
    finalPlants,
    totalPlants,
    commissionAmount,
    expectedCommission: expected,
    actualCommission: actual,
    earnedCommission,
    atRiskCommission,
    baseCommission,
    unpaidLiability,
    paymentCollected: collected,
    paymentRatio,
    orderTotalValue,
    paymentDue,
    paymentPending: paymentDue,
    isPaymentComplete,
    recognizedRevenue,
    bookedOrderValue,
  };
}

const COMMISSION_IMPACT_SORT_FIELDS = new Set([
  "paymentPending",
  "actualCommission",
  "paymentCollected",
  "finalPlants",
]);

function mapCommissionImpactOrder(o) {
  return {
    orderId: o.orderId,
    orderMongoId: o.orderMongoId,
    farmerName: o.farmerName,
    village: o.village,
    plantName: o.plantName,
    subtypeName: o.subtypeName,
    status: o.status,
    totalPlants: o.totalPlants,
    finalPlants: o.finalPlants,
    deliveredQuantity: o.deliveredQuantity,
    netDeliveredQuantity: o.netDeliveredQuantity,
    commissionAmount: o.commissionAmount,
    paymentCollected: o.paymentCollected,
    paymentPending: o.paymentPending ?? o.paymentDue ?? 0,
    orderTotalValue: o.orderTotalValue,
    actualCommission: o.actualCommission,
    baseCommission: o.baseCommission,
    ratePerPlant: o.ratePerPlant,
    isPaymentComplete: o.isPaymentComplete,
  };
}

export function buildCommissionImpactOrders(
  orderRows,
  { impact = "negative", sortBy = "paymentPending", sortOrder = "desc" } = {}
) {
  const mode = impact === "positive" ? "positive" : "negative";
  const defaultSort = mode === "positive" ? "actualCommission" : "paymentPending";
  const field = COMMISSION_IMPACT_SORT_FIELDS.has(sortBy) ? sortBy : defaultSort;
  const desc = sortOrder !== "asc";

  const rows = orderRows.filter((o) => {
    const actual = Number(o.actualCommission || 0);
    return mode === "positive" ? actual > 0 : actual < 0;
  });

  rows.sort((a, b) => {
    const av = Number(a[field] ?? 0);
    const bv = Number(b[field] ?? 0);
    if (field === "actualCommission") {
      if (mode === "negative") {
        return desc ? av - bv : bv - av;
      }
      return desc ? bv - av : av - bv;
    }
    return desc ? bv - av : av - bv;
  });

  return rows.map(mapCommissionImpactOrder);
}

export function buildNegativeActualOrders(orderRows, options = {}) {
  return buildCommissionImpactOrders(orderRows, { ...options, impact: "negative" });
}

export function buildPositiveActualOrders(orderRows, options = {}) {
  return buildCommissionImpactOrders(orderRows, {
    sortBy: "actualCommission",
    sortOrder: "desc",
    ...options,
    impact: "positive",
  });
}

export function summarizeCommissionImpactOrders(orders, impact = "negative") {
  if (impact === "positive") {
    return {
      count: orders.length,
      totalPositiveCommission: orders.reduce((s, o) => s + Number(o.actualCommission || 0), 0),
      totalPaymentCollected: orders.reduce((s, o) => s + Number(o.paymentCollected || 0), 0),
    };
  }
  return {
    count: orders.length,
    totalPaymentPending: orders.reduce((s, o) => s + Number(o.paymentPending || 0), 0),
    totalNegativeCommission: orders.reduce((s, o) => s + Number(o.actualCommission || 0), 0),
  };
}

export function summarizeNegativeActualOrders(orders) {
  return summarizeCommissionImpactOrders(orders, "negative");
}

export function summarizePositiveActualOrders(orders) {
  return summarizeCommissionImpactOrders(orders, "positive");
}

function buildPlantSubtypeMaps(plants) {
  const plantNames = new Map();
  const subtypeNames = new Map();
  for (const plant of plants) {
    const pid = plant._id.toString();
    plantNames.set(pid, plant.name);
    for (const st of plant.subtypes || []) {
      subtypeNames.set(st._id.toString(), st.name);
    }
  }
  return { plantNames, subtypeNames };
}

function parseDateRange(startDate, endDate) {
  const filter = {};
  if (startDate) {
    const start = new Date(startDate);
    if (!Number.isNaN(start.getTime())) filter.$gte = start;
  }
  if (endDate) {
    const end = new Date(endDate);
    if (!Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      filter.$lte = end;
    }
  }
  return Object.keys(filter).length ? filter : null;
}

export async function fetchDealerOrders(dealerId, { startDate, endDate } = {}) {
  const oid = new mongoose.Types.ObjectId(dealerId);
  const query = {
    $or: [{ dealer: oid }, { salesPerson: oid }],
    orderStatus: { $nin: Array.from(EXCLUDED_STATUSES) },
  };

  const dateFilter = parseDateRange(startDate, endDate);
  if (dateFilter) {
    query.$and = [
      {
        $or: [
          { orderBookingDate: dateFilter },
          { orderBookingDate: null, createdAt: dateFilter },
        ],
      },
    ];
  }

  return Order.find(query)
    .select(
      "orderId orderStatus orderPaymentStatus paymentCompleted numberOfPlants additionalPlants remainingPlants returnedPlants damagedPlants plantName plantSubtype commissionRatePerPlant rate payment dispatchHistory orderFor farmer createdAt orderBookingDate deliveryDate deliveryChallanInvoiceNumber officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber deliveryChallanNumberHistory deliveryChallanPdfUrl"
    )
    .populate("farmer", "name village mobileNumber")
    .sort({ createdAt: -1 })
    .lean();
}

export async function buildDealerCommissionAnalysis(dealerId, options = {}) {
  const { startDate, endDate } = options;
  const [orders, ratesMap, plants, villageDisplayMap] = await Promise.all([
    fetchDealerOrders(dealerId, { startDate, endDate }),
    loadCommissionRatesMap(),
    PlantCms.find({}).select("name subtypes").lean(),
    loadVillageDisplayMap(),
  ]);

  const { plantNames, subtypeNames } = buildPlantSubtypeMaps(plants);

  const summary = {
    expectedCommission: 0,
    actualCommission: 0,
    earnedCommission: 0,
    atRiskCommission: 0,
    gap: 0,
    acceptedOrders: 0,
    bookedPlants: 0,
    dispatchedPlants: 0,
    bakiPlants: 0,
    paymentCollected: 0,
  };

  const plantMap = new Map();
  const villageMap = new Map();
  const orderRows = [];

  for (const order of orders) {
    const metrics = computeOrderCommissionMetrics(
      order,
      ratesMap,
      plantNames,
      subtypeNames,
      { villageDisplayMap }
    );
    orderRows.push(metrics);

    summary.expectedCommission += metrics.expectedCommission;
    addCommissionToAgg(summary, metrics);
    summary.bookedPlants += metrics.booked;
    summary.dispatchedPlants += metrics.dispatched;
    summary.bakiPlants += metrics.baki;
    if (COMMISSION_REVENUE_STATUSES.has(order.orderStatus)) {
      summary.paymentCollected += metrics.paymentCollected;
    }
    if (order.orderStatus === "ACCEPTED") summary.acceptedOrders += 1;

    const plantKey = metrics.plantId;
    if (!plantMap.has(plantKey)) {
      plantMap.set(plantKey, {
        plantId: plantKey,
        plantName: metrics.plantName,
        booked: 0,
        baki: 0,
        dispatched: 0,
        expectedCommission: 0,
        actualCommission: 0,
        earnedCommission: 0,
        atRiskCommission: 0,
        subtypes: new Map(),
      });
    }
    const plantAgg = plantMap.get(plantKey);
    plantAgg.booked += metrics.booked;
    plantAgg.baki += metrics.baki;
    plantAgg.dispatched += metrics.dispatched;
    plantAgg.expectedCommission += metrics.expectedCommission;
    addCommissionToAgg(plantAgg, metrics);

    const stKey = metrics.subtypeId;
    if (!plantAgg.subtypes.has(stKey)) {
      plantAgg.subtypes.set(stKey, {
        subtypeId: stKey,
        subtypeName: metrics.subtypeName,
        ratePerPlant: metrics.ratePerPlant,
        booked: 0,
        baki: 0,
        dispatched: 0,
        expectedCommission: 0,
        actualCommission: 0,
        earnedCommission: 0,
        atRiskCommission: 0,
      });
    }
    const stAgg = plantAgg.subtypes.get(stKey);
    stAgg.booked += metrics.booked;
    stAgg.baki += metrics.baki;
    stAgg.dispatched += metrics.dispatched;
    stAgg.expectedCommission += metrics.expectedCommission;
    addCommissionToAgg(stAgg, metrics);

    const villageKey = metrics.village;
    if (!villageMap.has(villageKey)) {
      villageMap.set(villageKey, {
        village: villageKey,
        booked: 0,
        baki: 0,
        dispatched: 0,
        expectedCommission: 0,
        actualCommission: 0,
        earnedCommission: 0,
        atRiskCommission: 0,
        orderCount: 0,
      });
    }
    const villageAgg = villageMap.get(villageKey);
    villageAgg.booked += metrics.booked;
    villageAgg.baki += metrics.baki;
    villageAgg.dispatched += metrics.dispatched;
    villageAgg.expectedCommission += metrics.expectedCommission;
    addCommissionToAgg(villageAgg, metrics);
    villageAgg.orderCount += 1;
  }

  summary.gap = summary.expectedCommission - summary.actualCommission;
  summary.totalPaymentOutstanding = orderRows.reduce(
    (s, o) =>
      COMMISSION_REVENUE_STATUSES.has(o.status)
        ? s + Number(o.paymentDue ?? o.paymentPending ?? 0)
        : s,
    0
  );
  summary.totalOrderValue = orderRows.reduce(
    (s, o) => s + Number(o.recognizedRevenue ?? 0),
    0
  );

  const byPlantType = Array.from(plantMap.values())
    .map((p) => ({
      ...p,
      subtypes: Array.from(p.subtypes.values()).sort((a, b) =>
        a.subtypeName.localeCompare(b.subtypeName)
      ),
    }))
    .sort((a, b) => a.plantName.localeCompare(b.plantName));

  const byVillage = Array.from(villageMap.values()).sort(
    (a, b) => b.booked - a.booked
  );

  const negativeActualOrders = buildNegativeActualOrders(orderRows);
  const negativeActualSummary = summarizeNegativeActualOrders(negativeActualOrders);
  const positiveActualOrders = buildPositiveActualOrders(orderRows);
  const positiveActualSummary = summarizePositiveActualOrders(positiveActualOrders);

  return {
    dealerId,
    period: { startDate: startDate || null, endDate: endDate || null },
    summary,
    byPlantType,
    byVillage,
    orders: orderRows,
    negativeActualOrders,
    negativeActualSummary,
    positiveActualOrders,
    positiveActualSummary,
  };
}

export async function sumSettlementsForDealer(dealerId, { startDate, endDate } = {}) {
  const query = { dealer: new mongoose.Types.ObjectId(dealerId) };

  if (startDate || endDate) {
    const { periodStart, periodEnd } = (() => {
      let ps = null;
      let pe = null;
      if (startDate) {
        const start = new Date(startDate);
        if (!Number.isNaN(start.getTime())) ps = start;
      }
      if (endDate) {
        const end = new Date(endDate);
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999);
          pe = end;
        }
      }
      return { periodStart: ps, periodEnd: pe };
    })();

    if (periodStart) query.periodStart = periodStart;
    if (periodEnd) query.periodEnd = periodEnd;
  }

  const rows = await DealerCommissionSettlement.find(query)
    .select("settledAmount amount")
    .lean();
  return rows.reduce((sum, r) => sum + Number(r.settledAmount ?? r.amount ?? 0), 0);
}

export async function computeUnsettledCommission(dealerId, options = {}) {
  const analysis = await buildDealerCommissionAnalysis(dealerId, options);
  const { startDate, endDate } = options;
  const alreadySettled =
    startDate || endDate
      ? await sumSettlementsForDealer(dealerId, { startDate, endDate })
      : await sumSettlementsForDealer(dealerId, {});

  const unsettled = roundMoney(analysis.summary.actualCommission - alreadySettled);
  return {
    ...analysis,
    alreadySettled,
    unsettled,
  };
}

/**
 * Rows + totals for the printable dealer commission sheet.
 * Dispatched and completed orders. Incentive on an order with farmer balance is held back.
 */
export function buildCommissionSheet(
  orders,
  { ratesMap, plantNames, subtypeNames, villageDisplayMap = null, startDate, endDate }
) {
  const from = startDate ? istDayStart(startDate) : null;
  const to = endDate ? istDayEnd(endDate) : null;
  const rows = [];

  for (const order of orders) {
    if (!COMMISSION_SHEET_STATUSES.has(order.orderStatus)) continue;
    const date = getCommissionDate(order);
    if ((from || to) && !date) continue;
    if (from && date < from) continue;
    if (to && date > to) continue;

    const m = computeOrderCommissionMetrics(order, ratesMap, plantNames, subtypeNames, {
      villageDisplayMap,
    });
    const quantity =
      m.netDeliveredQuantity > 0
        ? m.netDeliveredQuantity
        : order.orderStatus === "DISPATCHED"
          ? m.billedNetPlants
          : 0;
    if (quantity <= 0) continue;
    const invoiceAmount = roundMoney(quantity * Number(order.rate || 0));
    const paidAmount = roundMoney(m.paymentCollected);
    const balanceAmount = roundMoney(Math.max(0, invoiceAmount - paidAmount));
    const incentive = roundMoney(quantity * m.ratePerPlant);
    const isPaymentComplete =
      balanceAmount <= 0 ||
      order.orderPaymentStatus === "COMPLETED" ||
      order.paymentCompleted === true;

    const dcNumber =
      String(order.officialDeliveryChallanNumber || "").trim() ||
      String(order.officialNonBillableDeliveryChallanNumber || "").trim() ||
      String(order.deliveryChallanInvoiceNumber || "").trim() ||
      (order.dispatchHistory || []).map((h) => String(h?.invoiceNumber || "").trim()).find(Boolean) ||
      (order.deliveryChallanNumberHistory || [])
        .map((h) => String(h?.number || "").trim())
        .filter(Boolean)
        .at(-1) ||
      "";

    const farmerMobile =
      (order.farmer && typeof order.farmer === "object" ? order.farmer.mobileNumber : "") ||
      order.orderFor?.mobileNumber ||
      "";

    rows.push({
      orderId: m.orderId,
      orderMongoId: m.orderMongoId,
      dcNumber,
      dcPdfUrl: String(order.deliveryChallanPdfUrl || "").trim(),
      status: m.status,
      expectedCommission: incentive,
      actualCommission: isPaymentComplete ? incentive : 0,
      date,
      farmerName: m.farmerName,
      farmerMobile: farmerMobile ? String(farmerMobile) : "",
      village: m.village,
      plantName: m.plantName,
      variety: m.subtypeName,
      bookedQuantity: m.booked,
      returnedPlants: Number(order.returnedPlants || 0),
      damagedPlants: Number(order.damagedPlants || 0),
      quantity,
      rate: Number(order.rate || 0),
      invoiceAmount,
      paidAmount,
      payments: (order.payment || [])
        .filter((p) => p?.paymentStatus === "COLLECTED")
        .map((p) => ({
          amount: Number(p.paidAmount || 0),
          mode: p.isDiscount
            ? "Discount"
            : p.modeOfPayment || (p.isWalletPayment ? "Wallet" : ""),
          date: p.paymentDate || null,
        }))
        .sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0)),
      balanceAmount,
      commissionRate: m.ratePerPlant,
      incentive,
      isPaymentComplete,
    });
  }

  rows.sort((a, b) => (a.date?.getTime() || 0) - (b.date?.getTime() || 0));

  const sum = (list, key) => roundMoney(list.reduce((s, r) => s + Number(r[key] || 0), 0));
  const totalIncentive = sum(rows, "incentive");
  const heldIncentive = sum(rows.filter((r) => !r.isPaymentComplete), "incentive");
  return {
    rows,
    totals: {
      orders: rows.length,
      quantity: sum(rows, "quantity"),
      invoiceAmount: sum(rows, "invoiceAmount"),
      paidAmount: sum(rows, "paidAmount"),
      balanceAmount: sum(rows, "balanceAmount"),
      totalIncentive,
      expectedCommission: sum(rows, "expectedCommission"),
      actualCommission: sum(rows, "actualCommission"),
      heldIncentive,
      payableIncentive: roundMoney(totalIncentive - heldIncentive),
    },
  };
}

export async function fetchDealerCommissionSheet(dealerId, { startDate, endDate } = {}) {
  // Dates filter on dispatch day, not booking day, so load all of the dealer's orders.
  const [orders, ratesMap, plants, villageDisplayMap, alreadySettled] = await Promise.all([
    fetchDealerOrders(dealerId),
    loadCommissionRatesMap(),
    PlantCms.find({}).select("name subtypes").lean(),
    loadVillageDisplayMap(),
    sumSettlementsForDealer(dealerId, {}),
  ]);
  const { plantNames, subtypeNames } = buildPlantSubtypeMaps(plants);
  return {
    dealerId,
    period: { startDate: startDate || null, endDate: endDate || null },
    alreadySettled,
    ...buildCommissionSheet(orders, {
      ratesMap,
      plantNames,
      subtypeNames,
      villageDisplayMap,
      startDate,
      endDate,
    }),
  };
}

export const COMMISSION_SHEET_START = "2026-10-01";

export function dealersWithCommission(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row?.expectedCommission) > 0)
    .sort(
      (a, b) =>
        Number(b.expectedCommission) - Number(a.expectedCommission) ||
        String(a.name || "").localeCompare(String(b.name || ""))
    );
}

async function mapPool(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next;
      next += 1;
      out[index] = await worker(list[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, list.length) || 0 }, () => run());
  await Promise.all(workers);
  return out;
}

/** Dealer sheet totals for a dispatch-date period. Dealers with expected commission 0 are left out. */
export async function listDealerCommissionSummaries({ startDate, endDate } = {}) {
  const dealers = await User.find({
    $or: [{ jobTitle: "DEALER" }, { role: "DEALER" }],
    isDisabled: { $ne: true },
  })
    .select("name")
    .lean();

  const rows = await mapPool(dealers, 4, async (dealer) => {
    const sheet = await fetchDealerCommissionSheet(dealer._id, { startDate, endDate });
    return {
      id: String(dealer._id),
      name: dealer.name || "Dealer",
      expectedCommission: Number(sheet?.totals?.expectedCommission) || 0,
      actualCommission: Number(sheet?.totals?.actualCommission) || 0,
      orders: Number(sheet?.totals?.orders) || 0,
      balanceAmount: Number(sheet?.totals?.balanceAmount) || 0,
    };
  });

  return dealersWithCommission(rows);
}

export async function syncCommissionRatesFromPlants(updatedBy = null) {
  const plants = await PlantCms.find({}).select("name subtypes").lean();
  let created = 0;
  let existing = 0;

  for (const plant of plants) {
    for (const subtype of plant.subtypes || []) {
      const filter = {
        plantId: plant._id,
        subtypeId: subtype._id,
      };
      const found = await DealerCommissionRate.findOne(filter);
      if (found) {
        existing += 1;
        continue;
      }
      await DealerCommissionRate.create({
        ...filter,
        plantName: plant.name,
        subtypeName: subtype.name,
        ratePerPlant: DEFAULT_COMMISSION_RATE,
        isActive: true,
        updatedBy,
      });
      created += 1;
    }
  }

  return { created, existing, total: created + existing };
}

export async function bulkDefaultCommissionRates(updatedBy = null) {
  const rates = await DealerCommissionRate.find({}).lean();
  let updated = 0;
  let skipped = 0;

  for (const row of rates) {
    if (isPapayaCommissionException(row.plantName, row.subtypeName)) {
      skipped += 1;
      continue;
    }
    await DealerCommissionRate.updateOne(
      { _id: row._id },
      { $set: { ratePerPlant: DEFAULT_COMMISSION_RATE, updatedBy } }
    );
    updated += 1;
  }

  return { updated, skipped };
}
