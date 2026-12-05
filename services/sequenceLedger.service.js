import Order from "../models/order.model.js";
import Dispatch from "../models/dispatch.model.js";
import { listGlobalDocumentSequences } from "./invoiceSequence.service.js";

const HOLE_LIMIT = 20;
const DEFAULT_LIMIT = 40;

function prefixMatcher(prefix) {
  const escaped = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\d+$`, "i");
}

function splitLabel(label, prefix) {
  const text = String(label || "").trim();
  const p = String(prefix || "").trim();
  if (!text || !p || !text.toUpperCase().startsWith(p.toUpperCase())) return null;
  const numeric = Number(text.slice(p.length));
  if (!Number.isFinite(numeric) || numeric < 1) return null;
  return { label: `${p}${Math.floor(numeric)}`, numeric: Math.floor(numeric) };
}

function orderKind(order, field) {
  const lines = Array.isArray(order?.plantLineItems) ? order.plantLineItems : [];
  if (lines.length) {
    let billable = false;
    let nonBillable = false;
    for (const line of lines) {
      if (line?.isBillable === false) nonBillable = true;
      else billable = true;
    }
    if (billable && nonBillable) return "mixed";
    if (nonBillable) return "nonBillable";
    return "billable";
  }
  return field === "nonBillable" ? "nonBillable" : "billable";
}

function plantRows(order) {
  const lines = Array.isArray(order?.plantLineItems) ? order.plantLineItems : [];
  if (lines.length) {
    return lines.map((line) => ({
      name: [line?.plantNameSnapshot, line?.plantSubtypeSnapshot].filter(Boolean).join(" ").trim(),
      qty: Math.max(0, Number(line?.numberOfPlants) || 0),
    })).filter((row) => row.name || row.qty);
  }
  const name = String(order?.plantName?.name || "").trim();
  const qty = Math.max(0, Number(order?.numberOfPlants) || 0);
  return name || qty ? [{ name, qty }] : [];
}

function dispatchTimes(order) {
  const times = [];
  for (const entry of order?.dispatchHistory || []) {
    const raw = entry?.date || entry?.createdAt;
    const time = raw ? new Date(raw).getTime() : NaN;
    if (Number.isFinite(time)) times.push(time);
  }
  times.sort((a, b) => a - b);
  return times;
}

function issuedInstant(order) {
  const times = dispatchTimes(order);
  if (times.length) return new Date(times[0]).toISOString();
  const created = order?.createdAt ? new Date(order.createdAt).getTime() : NaN;
  return Number.isFinite(created) ? new Date(created).toISOString() : null;
}

export function startOfLedgerWindow(now = new Date()) {
  const start = startOfIstDay(now);
  start.setUTCDate(start.getUTCDate() - 1);
  return start;
}

export function startOfIstDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return new Date(`${value("year")}-${value("month")}-${value("day")}T00:00:00+05:30`);
}

export function selectIssuedSince(entries, fromMs) {
  return selectIssuedBetween(entries, fromMs, Number.POSITIVE_INFINITY);
}

function parseIstDay(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00+05:30`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function istDayKey(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function ledgerBounds({ from, to, now = new Date() } = {}) {
  let start = parseIstDay(from) || startOfLedgerWindow(now);
  let endDay = parseIstDay(to) || startOfIstDay(now);
  if (start.getTime() > endDay.getTime()) {
    const swap = start;
    start = endDay;
    endDay = swap;
  }
  return {
    from: start,
    to: new Date(endDay.getTime() + 24 * 60 * 60 * 1000 - 1),
    fromDay: istDayKey(start),
    toDay: istDayKey(endDay),
  };
}

export function selectIssuedBetween(entries, fromMs, toMs) {
  const from = Number(fromMs);
  const to = Number(toMs);
  return entries.filter((row) => {
    const time = row?.issuedAt ? new Date(row.issuedAt).getTime() : NaN;
    return Number.isFinite(time) && time >= from && time <= to;
  });
}

function ledgerRow(order, parsed, extra = {}) {
  const farmer = order.farmer && typeof order.farmer === "object" ? order.farmer : {};
  const plants = plantRows(order);
  const issuedAt = extra.issuedAt || issuedInstant(order);
  const times = dispatchTimes(order);
  const dispatchedAt =
    extra.dispatchedAt ||
    (times.length ? new Date(times[times.length - 1]).toISOString() : issuedAt);
  return {
    ...parsed,
    gap: false,
    kind: extra.kind,
    orderMongoId: String(order._id),
    orderNumber: order.orderId ?? null,
    farmerId: farmer._id ? String(farmer._id) : null,
    farmerName: String(farmer.name || "").trim(),
    village: String(farmer.village || farmer.villageName || "").trim(),
    plants,
    totalQty: plants.reduce((sum, row) => sum + row.qty, 0),
    issuedAt,
    dispatchedAt,
    pdfUrl: extra.pdfUrl || "",
    dispatchId: extra.voided || !order.currentDispatchId ? "" : String(order.currentDispatchId),
    cancelled: Boolean(extra.cancelled),
    cancelReason: String(extra.cancelReason || "").trim(),
    voided: Boolean(extra.voided),
    search: [
      parsed.label,
      order.orderId,
      farmer.name,
      farmer.village,
      farmer.villageName,
      ...plants.map((row) => row.name),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

function issuedEntries(orders, prefix, fields) {
  const entries = [];
  const seen = new Set();
  const includeVoidedDc = fields.some((field) => field.pdf === "dc");
  for (const order of orders) {
    for (const field of fields) {
      const parsed = splitLabel(order[field.source], prefix);
      if (!parsed) continue;
      const identity = `${order._id}:${parsed.label}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      entries.push(
        ledgerRow(order, parsed, {
          kind: orderKind(order, field.kind),
          pdfUrl: field.pdf === "dc" ? String(order.deliveryChallanPdfUrl || "").trim() : "",
        })
      );
    }
    if (!includeVoidedDc) continue;
    for (const item of order.deliveryChallanNumberHistory || []) {
      if (String(item?.status || "CANCELLED").toUpperCase() !== "CANCELLED") continue;
      const parsed = splitLabel(item.number, prefix);
      if (!parsed) continue;
      const identity = `${order._id}:${parsed.label}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const at = item.cancelledAt ? new Date(item.cancelledAt).toISOString() : issuedInstant(order);
      entries.push(
        ledgerRow(order, parsed, {
          kind: item.field === "nonBillable" ? "nonBillable" : "billable",
          pdfUrl: String(item.pdfUrl || "").trim(),
          issuedAt: at,
          dispatchedAt: at,
          cancelled: true,
          cancelReason: readableCancelReason(item.reason),
          voided: true,
        })
      );
    }
  }
  entries.sort((a, b) => b.numeric - a.numeric || String(a.orderNumber).localeCompare(String(b.orderNumber)));
  return entries;
}

export function buildSeriesRows(entries, { prefix, filter = "all", q = "", nextNumber } = {}) {
  const query = String(q || "").trim().toLowerCase();
  let issued = entries.slice();
  if (query) issued = issued.filter((row) => row.search.includes(query));
  if (filter === "billable" || filter === "nonBillable" || filter === "mixed") {
    issued = issued.filter((row) => row.kind === filter);
  }

  let rows = issued.map((row) => ({ ...row, gap: false }));
  if (!query && filter === "all") {
    rows = [...leadingHoles(entries, prefix, nextNumber), ...weaveHoles(issued, prefix)];
  }
  if (!query && filter === "gap") {
    rows = [...leadingHoles(entries, prefix, nextNumber), ...weaveHoles(entries, prefix).filter((row) => row.gap)];
  }
  return { rows, gapCount: countHoles(entries, nextNumber) };
}

function readableCancelReason(reason) {
  const text = String(reason || "").trim();
  if (text === "Vehicle cancelled" || text === "Cancel button") return text;
  if (/vehicle/i.test(text)) return "Vehicle cancelled";
  if (/cancel button|ledger:cancel/i.test(text)) return "Cancel button";
  return "";
}

function gapRow(prefix, numeric) {
  return {
    gap: true,
    kind: "gap",
    label: `${prefix}${numeric}`,
    numeric,
    plants: [],
    totalQty: 0,
    pdfUrl: "",
  };
}

function holeSpan(span) {
  return span > 1 && span <= HOLE_LIMIT + 1 ? span - 1 : 0;
}

function countHoles(entries, nextNumber) {
  let count = holeSpan(Number(nextNumber) - entries[0]?.numeric);
  for (let i = 0; i < entries.length - 1; i += 1) {
    count += holeSpan(entries[i].numeric - entries[i + 1].numeric);
  }
  return count;
}

function leadingHoles(entries, prefix, nextNumber) {
  const top = entries[0]?.numeric;
  const next = Number(nextNumber);
  if (!top || !Number.isFinite(next)) return [];
  if (!holeSpan(next - top)) return [];
  const holes = [];
  for (let numeric = next - 1; numeric > top; numeric -= 1) holes.push(gapRow(prefix, numeric));
  return holes;
}

function weaveHoles(entries, prefix) {
  const rows = [];
  for (let i = 0; i < entries.length; i += 1) {
    rows.push({ ...entries[i], gap: false });
    const next = entries[i + 1];
    if (!next) continue;
    const span = entries[i].numeric - next.numeric;
    if (span <= 1 || span > HOLE_LIMIT + 1) continue;
    for (let numeric = entries[i].numeric - 1; numeric > next.numeric; numeric -= 1) {
      rows.push(gapRow(prefix, numeric));
    }
  }
  return rows;
}

async function attachDcDispatch(rows) {
  const orderIds = [...new Set(rows.map((row) => row.orderMongoId).filter(Boolean))];
  if (!orderIds.length) return rows;
  const currentIds = [...new Set(rows.map((row) => row.dispatchId).filter(Boolean))];
  const dispatches = await Dispatch.find({
    $or: [
      ...(currentIds.length ? [{ _id: { $in: currentIds } }] : []),
      { orderIds: { $in: orderIds } },
    ],
    isDeleted: { $ne: true },
  })
    .select("orderIds transportId transportStatus dcCancelReason")
    .sort({ createdAt: -1 })
    .lean();

  return rows.map((row) => {
    if (row.voided) return { ...row, cancelled: true };
    const current = row.dispatchId
      ? dispatches.find((item) => String(item._id) === String(row.dispatchId))
      : null;
    const fallback = dispatches.find((item) =>
      (item.orderIds || []).some((id) => String(id) === String(row.orderMongoId))
    );
    const dispatch = current || fallback;
    if (!dispatch) return { ...row, cancelled: false };
    const cancelled = String(dispatch.transportStatus || "").toUpperCase() === "CANCELLED";
    return {
      ...row,
      dispatchId: String(dispatch._id),
      transportId: dispatch.transportId ?? "",
      cancelled,
      cancelReason: cancelled ? readableCancelReason(dispatch.dcCancelReason) || row.cancelReason : "",
    };
  });
}

async function attachInvoicePdfs(rows) {
  const ids = [...new Set(rows.map((row) => row.orderMongoId).filter(Boolean))];
  if (!ids.length) return rows;
  const dispatches = await Dispatch.find({
    orderIds: { $in: ids },
    completeInvoicePdfUrl: { $nin: [null, ""] },
  })
    .select("orderIds completeInvoicePdfUrl")
    .lean();
  const byOrder = new Map();
  for (const dispatch of dispatches) {
    const url = String(dispatch.completeInvoicePdfUrl || "").trim();
    if (!url) continue;
    for (const orderId of dispatch.orderIds || []) {
      const key = String(orderId);
      if (!byOrder.has(key)) byOrder.set(key, url);
    }
  }
  return rows.map((row) => ({ ...row, pdfUrl: byOrder.get(row.orderMongoId) || "" }));
}

export async function getSequenceLedger({
  kind = "dc",
  series = "billable",
  filter = "all",
  q = "",
  page = 1,
  limit = DEFAULT_LIMIT,
  from,
  to,
} = {}) {
  const seqKind = kind === "invoice" ? "invoice" : "dc";
  const invoiceSeries = series === "nonBillable" ? "nonBillable" : "billable";
  const settings = await listGlobalDocumentSequences();
  const bucket =
    seqKind === "invoice"
      ? settings.invoice[invoiceSeries]
      : settings.dc;
  const prefix = String(bucket?.prefix || (seqKind === "dc" ? "R" : "INV")).trim();
  const nextNumber = Math.max(1, Number(bucket?.nextNumber) || 1);

  const numberFields =
    seqKind === "invoice"
      ? invoiceSeries === "nonBillable"
        ? [{ source: "officialNonBillableInvoiceNumber", kind: "nonBillable", pdf: "invoice" }]
        : [{ source: "officialInvoiceNumber", kind: "billable", pdf: "invoice" }]
      : [
          { source: "officialDeliveryChallanNumber", kind: "billable", pdf: "dc" },
          { source: "officialNonBillableDeliveryChallanNumber", kind: "nonBillable", pdf: "dc" },
        ];

  const bounds = ledgerBounds({ from, to });
  const matcher = prefixMatcher(prefix);
  const orders = await Order.find({
    $and: [
      {
        $or: [
          ...numberFields.map((field) => ({ [field.source]: matcher })),
          ...(seqKind === "dc" ? [{ "deliveryChallanNumberHistory.number": matcher }] : []),
        ],
      },
      {
        $or: [
          { "dispatchHistory.date": { $gte: bounds.from, $lte: bounds.to } },
          {
            createdAt: { $gte: bounds.from, $lte: bounds.to },
            "dispatchHistory.0": { $exists: false },
          },
          ...(seqKind === "dc"
            ? [{ "deliveryChallanNumberHistory.cancelledAt": { $gte: bounds.from, $lte: bounds.to } }]
            : []),
        ],
      },
    ],
  })
    .select(
      [
        "orderId",
        "numberOfPlants",
        "plantLineItems",
        "deliveryChallanPdfUrl",
        "dispatchHistory.date",
        "createdAt",
        "currentDispatchId",
        "deliveryChallanNumberHistory",
        ...numberFields.map((field) => field.source),
      ].join(" ")
    )
    .populate({ path: "farmer", select: "name village villageName" })
    .populate({ path: "plantName", select: "name" })
    .lean();

  const entries = selectIssuedBetween(
    issuedEntries(orders, prefix, numberFields),
    bounds.from.getTime(),
    bounds.to.getTime()
  );
  const built = buildSeriesRows(entries, { prefix, filter, q, nextNumber });
  const safeLimit = Math.min(100, Math.max(1, Math.floor(Number(limit) || DEFAULT_LIMIT)));
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const start = (safePage - 1) * safeLimit;
  let pageRows = built.rows.slice(start, start + safeLimit);
  if (seqKind === "invoice") pageRows = await attachInvoicePdfs(pageRows);
  else pageRows = await attachDcDispatch(pageRows);

  const last = entries[0];
  return {
    kind: seqKind,
    series: seqKind === "invoice" ? invoiceSeries : "shared",
    scope: "range",
    from: bounds.from.toISOString(),
    to: bounds.to.toISOString(),
    fromDay: bounds.fromDay,
    toDay: bounds.toDay,
    summary: {
      prefix,
      nextNumber,
      nextLabel: `${prefix}${nextNumber}`,
      lastIssued: last?.label || "",
      gapCount: built.gapCount,
    },
    invoiceSeries: {
      billable: {
        prefix: settings.invoice?.billable?.prefix || "INV",
        nextNumber: settings.invoice?.billable?.nextNumber || 1,
      },
      nonBillable: {
        prefix: settings.invoice?.nonBillable?.prefix || "INN",
        nextNumber: settings.invoice?.nonBillable?.nextNumber || 1,
      },
    },
    rows: pageRows,
    page: safePage,
    limit: safeLimit,
    total: built.rows.length,
  };
}
