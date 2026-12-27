import mongoose from "mongoose";
import RamAgriPurchaseOrder from "./purchaseOrder.model.js";
import { nextDocumentNumber } from "../shared/ids.js";
import { receivePurchaseOrder } from "../stock/stock.service.js";
import { postEntry, roundMoney } from "../../../services/moneyLedger/postEntry.js";
import { syncSupplierOutstanding } from "../../../services/moneyLedger/purchasePosts.js";
import { toDecimal128, decAdd, decMul, decToNumber, formatInr } from "../shared/money.js";
import { itemHasPack, normalizePackToken } from "../shared/units.js";
import { searchParties, partyCanSupply, getPartyById } from "../party/party.service.js";
import { findItemsByName, getItemById } from "../item/item.service.js";
import RamAgriIdempotency from "../shared/idempotency.model.js";
import { RamAgriError } from "../shared/errors.js";
import { writeAudit } from "../shared/audit.model.js";

const APPROVAL_AMOUNT = Number(process.env.RAM_AGRI_PO_APPROVAL_AMOUNT || 500000);

/** @param {string} raw */
export function parseAgriDate(raw) {
  const t = String(raw || "").trim();
  if (!t) return null;
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const dmy = t.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/](\d{2,4}))?$/);
  if (!dmy) return null;
  let year = dmy[3] ? Number(dmy[3]) : new Date().getFullYear();
  if (year < 100) year += 2000;
  const d = new Date(year, Number(dmy[2]) - 1, Number(dmy[1]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function normalizePurchaseDraft(raw = {}) {
  const src = raw.draft && typeof raw.draft === "object" ? raw.draft : raw;
  const lines = Array.isArray(src.lines) ? src.lines : [];
  return {
    type: "purchase",
    supplierId: src.supplierId ? String(src.supplierId) : "",
    party: String(src.party || src.merchantName || src.supplierName || "").trim(),
    invoiceNo: String(src.invoiceNo || src.invoice || "").trim(),
    deliveryDate: String(src.deliveryDate || src.expectedDate || src.date || "").trim(),
    lines: lines.map((l) => ({
      itemId: l.itemId ? String(l.itemId) : "",
      name: String(l.name || l.itemName || "").trim(),
      qty: l.qty != null ? String(l.qty) : "",
      unit: String(l.unit || l.pack || "").trim(),
      rate: l.rate != null && l.rate !== "" ? String(l.rate) : "",
      expiry: String(l.expiry || l.expiryDate || "").trim(),
      batchNo: String(l.batchNo || l.batch || l.lotNo || l.lot || "").trim(),
    })),
  };
}

function ymd(date) {
  if (typeof date === "string") {
    const iso = date.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  }
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "00000000";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function sanitizeBatchToken(raw) {
  return String(raw || "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._:-]/g, "")
    .slice(0, 40);
}

/** Use given batch number, else AUTO-YYYYMMDD-<invoice or PO>-L<n> */
export function resolvePurchaseBatchNo(given, { date, invoiceNo, poNo, lineIndex } = {}) {
  const typed = String(given || "").trim();
  if (typed) return typed;
  const stamp = ymd(date || new Date());
  const ref = sanitizeBatchToken(poNo || invoiceNo || "PO") || "PO";
  return `AUTO-${stamp}-${ref}-L${Number(lineIndex) + 1}`;
}

export function assignPurchaseBatchNos(lines, ctx = {}) {
  return (lines || []).map((line, i) => ({
    ...line,
    batchNo: resolvePurchaseBatchNo(line.batchNo, { ...ctx, lineIndex: i }),
  }));
}

export function snapshotPurchase(order) {
  if (!order) return null;
  return {
    no: order.no,
    invoiceNo: order.invoiceNo,
    deliveryDate: order.deliveryDate,
    total: order.total != null ? String(order.total) : "",
    status: order.status,
    version: order.version || 1,
    lines: (order.lines || []).map((l) => ({
      itemId: String(l.itemId || ""),
      itemName: l.itemName,
      pack: l.pack,
      qty: l.qty != null ? String(l.qty) : "",
      rate: l.rate != null ? String(l.rate) : "",
      expiry: l.expiry,
      batchNo: l.batchNo || "",
      amount: l.amount != null ? String(l.amount) : "",
    })),
  };
}

function historyEntry({ user, action, version, note, before, after }) {
  return {
    at: new Date(),
    by: user?._id,
    action,
    version: version || 1,
    note: note || "",
    before: before || undefined,
    after: after || undefined,
  };
}

export function purchaseMissingFields(draft) {
  const d = normalizePurchaseDraft(draft);
  const miss = [];
  if (!d.supplierId && !d.party) miss.push("merchant name");
  if (!d.invoiceNo) miss.push("invoice number");
  if (!d.deliveryDate) miss.push("delivery date");
  if (!d.lines.length) miss.push("item list");
  d.lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.itemId && !l.name) miss.push(`item ${n} name`);
    if (!l.qty) miss.push(`item ${n} qty`);
    if (!l.rate) miss.push(`item ${n} rate`);
    if (!l.expiry) miss.push(`item ${n} expiry`);
  });
  return miss;
}

async function resolveSupplier(draft) {
  if (draft.supplierId) {
    try {
      const party = await getPartyById(draft.supplierId);
      const ok = partyCanSupply(party);
      if (!ok.ok) return { status: ok.code, party };
      if (party.partyStatus && party.partyStatus !== "ACTIVE") return { status: "P01", party };
      return { status: "ok", party };
    } catch {
      return { status: "P01" };
    }
  }
  const rows = await searchParties(draft.party, { role: "SUPPLIER" });
  const active = rows.filter((r) => !r.partyStatus || r.partyStatus === "ACTIVE");
  if (!active.length) return { status: "P01" };
  if (active.length > 1) return { status: "P01", choices: active };
  const ok = partyCanSupply(active[0]);
  if (!ok.ok) return { status: ok.code, party: active[0] };
  return { status: "ok", party: active[0] };
}

async function resolveItem(raw) {
  if (raw.itemId) {
    const item = await getItemById(raw.itemId);
    if (!item || item.isActive === false) return { status: "P03", query: raw.itemId };
    return { status: "ok", item };
  }
  const items = await findItemsByName(raw.name);
  if (!items.length) return { status: "P03", query: raw.name };
  if (items.length > 1) {
    const exact = items.filter((it) => String(it.name).toLowerCase() === String(raw.name).toLowerCase());
    if (exact.length === 1) return { status: "ok", item: exact[0] };
    return { status: "P03", choices: items, query: raw.name };
  }
  return { status: "ok", item: items[0] };
}

function defaultPack(item, unit) {
  if (unit) return normalizePackToken(unit);
  const first = item?.packs?.[0]?.name;
  if (first) return normalizePackToken(first);
  return normalizePackToken(item?.baseUom || "BAG");
}

async function resolveLine(raw) {
  const found = await resolveItem(raw);
  if (found.status !== "ok") return found;
  const item = found.item;
  const pack = defaultPack(item, raw.unit);
  if ((item.packs || []).length && !itemHasPack(item, pack)) {
    return { status: "P03", item, badPack: raw.unit };
  }
  const qty = decToNumber(raw.qty);
  if (!(qty > 0)) return { status: "P06", field: "qty" };
  if (!raw.rate) return { status: "P04", field: "rate", item };
  const rate = toDecimal128(raw.rate);
  if (!(decToNumber(rate) > 0)) return { status: "P04", field: "rate", item };
  const expiry = parseAgriDate(raw.expiry);
  if (!expiry) return { status: "P07", field: "expiry", item };
  const amount = decMul(rate, raw.qty);
  return {
    status: "ok",
    line: {
      itemId: item._id,
      itemName: item.name,
      pack,
      qty: toDecimal128(raw.qty),
      rate,
      expiry,
      batchNo: String(raw.batchNo || "").trim(),
      ratePending: false,
      amount,
    },
  };
}

export async function buildPurchasePreview(rawDraft, { ignoreOrderId } = {}) {
  const draft = normalizePurchaseDraft(rawDraft);
  const miss = purchaseMissingFields(draft);
  if (miss.length) return { status: "P00", missing: miss, draft };

  const deliveryDate = parseAgriDate(draft.deliveryDate);
  if (!deliveryDate) return { status: "P08", field: "delivery date", draft };

  const sup = await resolveSupplier(draft);
  if (sup.status !== "ok") return { ...sup, draft };

  const built = [];
  for (const raw of draft.lines) {
    const lr = await resolveLine(raw);
    if (lr.status !== "ok") return { ...lr, draft };
    built.push(lr.line);
  }

  const dupFilter = {
    supplierId: sup.party._id,
    invoiceNo: draft.invoiceNo,
  };
  if (ignoreOrderId) dupFilter._id = { $ne: ignoreOrderId };
  const dupInvoice = await RamAgriPurchaseOrder.findOne(dupFilter).lean();
  if (dupInvoice) return { status: "P09", existing: dupInvoice.no, draft };

  let total = toDecimal128("0");
  for (const l of built) total = decAdd(total, l.amount);

  return {
    status: "ok",
    party: sup.party,
    invoiceNo: draft.invoiceNo,
    deliveryDate,
    lines: built,
    total,
    draft: {
      ...draft,
      supplierId: String(sup.party._id),
      party: sup.party.name,
    },
  };
}

export async function confirmPurchaseOrder({ draft, user, idempotencyKey, source }) {
  if (!idempotencyKey) throw new RamAgriError("idempotency", "idempotencyKey required", 400);
  const prior = await RamAgriIdempotency.findOne({ key: idempotencyKey }).lean();
  if (prior) {
    const o = await RamAgriPurchaseOrder.findById(prior.refId).lean();
    if (o) return { order: o, created: false };
  }

  const preview = await buildPurchasePreview(draft);
  if (preview.status !== "ok") return preview;

  let status = "CONFIRMED";
  let approvalReason = "";
  if (decToNumber(preview.total) >= APPROVAL_AMOUNT) {
    status = "PENDING_APPROVAL";
    approvalReason = "amount";
  }

  const session = await mongoose.startSession();
  let order;
  try {
    await session.withTransaction(async () => {
      const no = await nextDocumentNumber("PO");
      const lines = assignPurchaseBatchNos(preview.lines, {
        date: preview.deliveryDate,
        invoiceNo: preview.invoiceNo,
        poNo: no,
      });
      const created = await RamAgriPurchaseOrder.create(
        [
          {
            no,
            supplierId: preview.party._id,
            supplierName: preview.party.name,
            invoiceNo: preview.invoiceNo,
            lines,
            deliveryDate: preview.deliveryDate,
            expectedDate: preview.deliveryDate,
            total: preview.total,
            status,
            approvalReason,
            version: 1,
            editHistory: [
              historyEntry({
                user,
                action: "CREATE",
                version: 1,
                note: "Purchase order created",
                after: snapshotPurchase({
                  no,
                  invoiceNo: preview.invoiceNo,
                  deliveryDate: preview.deliveryDate,
                  total: preview.total,
                  status,
                  version: 1,
                  lines,
                }),
              }),
            ],
            source: source || "whatsapp",
            createdBy: user?._id,
            idempotencyKey,
          },
        ],
        { session }
      );
      order = created[0];
      await RamAgriIdempotency.create(
        [{ key: idempotencyKey, refType: "RamAgriPurchaseOrder", refId: order._id }],
        { session }
      );
    });
  } finally {
    session.endSession();
  }

  const saved = order.toObject();
  try {
    await writeAudit({
      who: user?._id,
      action: "purchase.create",
      refType: "RamAgriPurchaseOrder",
      refId: saved._id,
      after: snapshotPurchase(saved),
    });
  } catch (e) {
    console.error("[ram-agri PO] audit create:", e?.message || e);
  }
  return { order: saved, created: true, status: saved.status };
}

const EDITABLE_PO_STATUSES = new Set(["DRAFT", "CONFIRMED", "PENDING_APPROVAL", "SENT"]);

export async function updatePurchaseOrder({ orderId, draft, user }) {
  const existing = await RamAgriPurchaseOrder.findById(orderId);
  if (!existing) throw new RamAgriError("not_found", "Purchase order not found", 404);
  if (existing.stockPosted || existing.accountsPosted || existing.status === "RECEIVED") {
    throw new RamAgriError("status", "Received purchase orders cannot be edited. Ledger stays as posted.", 400);
  }
  if (!EDITABLE_PO_STATUSES.has(existing.status)) {
    throw new RamAgriError("status", `Cannot edit purchase order in status ${existing.status}`, 400);
  }

  const preview = await buildPurchasePreview(draft, { ignoreOrderId: existing._id });
  if (preview.status !== "ok") return preview;

  const before = snapshotPurchase(existing.toObject());
  const lines = assignPurchaseBatchNos(preview.lines, {
    date: preview.deliveryDate,
    invoiceNo: preview.invoiceNo,
    poNo: existing.no,
  });

  let status = existing.status === "PENDING_APPROVAL" ? "PENDING_APPROVAL" : "CONFIRMED";
  let approvalReason = existing.approvalReason || "";
  if (decToNumber(preview.total) >= APPROVAL_AMOUNT) {
    status = "PENDING_APPROVAL";
    approvalReason = "amount";
  } else if (existing.status === "PENDING_APPROVAL") {
    status = "CONFIRMED";
    approvalReason = "";
  } else if (existing.status === "SENT") {
    status = "SENT";
  }

  existing.supplierId = preview.party._id;
  existing.supplierName = preview.party.name;
  existing.invoiceNo = preview.invoiceNo;
  existing.lines = lines;
  existing.deliveryDate = preview.deliveryDate;
  existing.expectedDate = preview.deliveryDate;
  existing.total = preview.total;
  existing.status = status;
  existing.approvalReason = approvalReason;
  existing.version = (existing.version || 1) + 1;
  const after = snapshotPurchase(existing.toObject());
  existing.editHistory.push(
    historyEntry({
      user,
      action: "EDIT",
      version: existing.version,
      note: "Purchase order edited",
      before,
      after,
    })
  );
  await existing.save();

  try {
    await writeAudit({
      who: user?._id,
      action: "purchase.edit",
      refType: "RamAgriPurchaseOrder",
      refId: existing._id,
      before,
      after,
    });
  } catch (e) {
    console.error("[ram-agri PO] audit edit:", e?.message || e);
  }

  return { order: existing.toObject(), updated: true, status: existing.status };
}

const RECEIVABLE_PO_STATUSES = new Set(["CONFIRMED", "SENT", "PART_RECEIVED"]);

async function postRamAgriPurchaseAp(order, user, session) {
  const amount = roundMoney(decToNumber(order.total));
  if (!(amount > 0)) return { skipped: true };
  const posted = await postEntry({
    book: "RAM_AGRI",
    side: "AP",
    partyType: "MERCHANT",
    partyId: order.supplierId,
    partyName: order.supplierName || "",
    entryDate: new Date(),
    refType: "PURCHASE",
    documentType: "GRN",
    documentId: order._id,
    documentNumber: order.no,
    credit: amount,
    description: `Goods received ${order.no} invoice ${order.invoiceNo}`,
    reference: order.invoiceNo || order.no,
    idempotencyKey: `ram_agri:ap:grn:${order._id}`,
    createdBy: user?._id,
    metadata: {
      purchaseOrderId: order._id,
      invoiceNo: order.invoiceNo,
      bookSplit: "ram_agri",
    },
    session,
  });
  if (!posted.ok) throw new RamAgriError("ledger", posted.error || "Accounts post failed", posted.status || 500);
  return posted;
}

/** Goods received later: stock in + AP. PO save itself does neither. */
export async function receivePurchaseOrderGoods({ orderId, user, idempotencyKey }) {
  if (!idempotencyKey) throw new RamAgriError("idempotency", "idempotencyKey required", 400);
  const prior = await RamAgriIdempotency.findOne({ key: idempotencyKey }).lean();
  if (prior) {
    if (String(prior.refId) !== String(orderId)) {
      throw new RamAgriError("idempotency", "Idempotency-Key already used", 409);
    }
    const o = await RamAgriPurchaseOrder.findById(prior.refId).lean();
    if (o?.stockPosted || o?.status === "RECEIVED") return { order: o, received: true, reused: true };
  }

  const existing = await RamAgriPurchaseOrder.findById(orderId);
  if (!existing) throw new RamAgriError("not_found", "Purchase order not found", 404);
  if (existing.stockPosted || existing.status === "RECEIVED") {
    return { order: existing.toObject(), received: true, reused: true };
  }
  if (existing.status === "PENDING_APPROVAL") {
    throw new RamAgriError("approval", "Approve this purchase order before goods received", 400);
  }
  if (!RECEIVABLE_PO_STATUSES.has(existing.status)) {
    throw new RamAgriError("status", `Cannot receive goods for status ${existing.status}`, 400);
  }

  const session = await mongoose.startSession();
  let order;
  try {
    await session.withTransaction(async () => {
      const fresh = await RamAgriPurchaseOrder.findById(orderId).session(session);
      if (!fresh) throw new RamAgriError("not_found", "Purchase order not found", 404);
      if (fresh.stockPosted || fresh.status === "RECEIVED") {
        order = fresh;
        return;
      }
      const before = snapshotPurchase(fresh.toObject());
      if ((fresh.lines || []).some((l) => !String(l.batchNo || "").trim())) {
        fresh.lines = assignPurchaseBatchNos(fresh.lines, {
          date: fresh.deliveryDate,
          invoiceNo: fresh.invoiceNo,
          poNo: fresh.no,
        });
      }
      await receivePurchaseOrder(fresh, { user, session });
      await postRamAgriPurchaseAp(fresh, user, session);
      fresh.stockPosted = true;
      fresh.stockPostedAt = new Date();
      fresh.accountsPosted = true;
      fresh.accountsPostedAt = new Date();
      fresh.status = "RECEIVED";
      fresh.editHistory.push(
        historyEntry({
          user,
          action: "RECEIVE",
          version: fresh.version || 1,
          note: "Goods received: stock batch-wise + AP ledger posted",
          before,
          after: snapshotPurchase(fresh.toObject()),
        })
      );
      await fresh.save({ session });
      await RamAgriIdempotency.create(
        [{ key: idempotencyKey, refType: "RamAgriPurchaseOrder", refId: fresh._id }],
        { session }
      );
      order = fresh;
    });
  } finally {
    session.endSession();
  }

  try {
    await syncSupplierOutstanding("MERCHANT", order.supplierId);
  } catch (e) {
    console.error("[ram-agri GRN] outstanding sync:", e?.message || e);
  }

  const saved = order.toObject ? order.toObject() : order;
  try {
    await writeAudit({
      who: user?._id,
      action: "purchase.receive",
      refType: "RamAgriPurchaseOrder",
      refId: saved._id,
      after: snapshotPurchase(saved),
    });
  } catch (e) {
    console.error("[ram-agri GRN] audit:", e?.message || e);
  }

  return { order: saved, received: true, reused: false };
}

export async function listPurchaseOrders({ q, status, awaitingReceive, page = 1, limit = 50 } = {}) {
  const filter = {};
  if (String(awaitingReceive) === "1" || awaitingReceive === true) {
    filter.status = { $in: ["CONFIRMED", "SENT", "PART_RECEIVED"] };
    filter.stockPosted = { $ne: true };
  } else if (status) filter.status = status;
  const text = String(q || "").trim();
  if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ no: rx }, { invoiceNo: rx }, { supplierName: rx }];
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [rows, total] = await Promise.all([
    RamAgriPurchaseOrder.find(filter)
      .populate("supplierId", "name phone village code partyStatus")
      .sort({ createdAt: -1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .lean(),
    RamAgriPurchaseOrder.countDocuments(filter),
  ]);
  return { rows, total, page: pg, limit: lim };
}

function escapeRx(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function findPurchaseOrderByRef({ poNo, invoiceNo, q } = {}) {
  const no = String(poNo || "").trim();
  const inv = String(invoiceNo || "").trim();
  const text = String(q || "").trim();
  const filter = {};
  if (no) filter.no = new RegExp(`^${escapeRx(no)}$`, "i");
  else if (inv) filter.invoiceNo = new RegExp(`^${escapeRx(inv)}$`, "i");
  else if (text) {
    const rx = new RegExp(escapeRx(text), "i");
    filter.$or = [{ no: rx }, { invoiceNo: rx }, { supplierName: rx }];
  } else return null;
  return RamAgriPurchaseOrder.findOne(filter).populate("supplierId", "name phone village code").lean();
}

export async function findReceivablePurchaseOrders({ poNo, invoiceNo, q } = {}) {
  const filter = {
    status: { $in: ["CONFIRMED", "SENT", "PART_RECEIVED"] },
    stockPosted: { $ne: true },
  };
  const no = String(poNo || "").trim();
  const inv = String(invoiceNo || "").trim();
  const text = String(q || "").trim();
  if (no) filter.no = new RegExp(`^${no.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  else if (inv) filter.invoiceNo = new RegExp(`^${inv.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  else if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ no: rx }, { invoiceNo: rx }, { supplierName: rx }];
  }
  return RamAgriPurchaseOrder.find(filter)
    .populate("supplierId", "name phone village code")
    .sort({ createdAt: -1 })
    .limit(8)
    .lean();
}

export function formatReceiveSummary(order) {
  const lines = (order.lines || [])
    .map((l) => {
      const exp = l.expiry ? new Date(l.expiry).toISOString().slice(0, 10) : "—";
      return `${l.itemName} - ${decToNumber(l.qty)} ${l.pack} batch ${l.batchNo || "AUTO"} exp ${exp}`;
    })
    .join("\n");
  return `${order.no}\n${order.supplierName || order.supplierId?.name || ""} · Invoice ${order.invoiceNo}\n${lines}\nएकूण: ₹${formatInr(order.total)}\nमाल आला? स्टॉक batch नुसार जमा होईल.`;
}

export function formatReceiveChoices(rows) {
  return (rows || [])
    .map((o, i) => `${i + 1}. ${o.no} · ${o.supplierName || o.supplierId?.name || ""} · Invoice ${o.invoiceNo}`)
    .join("\n");
}

export async function getPurchaseOrderById(id) {
  const row = await RamAgriPurchaseOrder.findById(id)
    .populate("supplierId", "name phone village code partyStatus firm")
    .lean();
  if (!row) throw new RamAgriError("not_found", "Purchase order not found", 404);
  return row;
}

export function formatPurchaseSummary(preview) {
  const lines = preview.lines
    .map((l) => {
      const exp = l.expiry ? new Date(l.expiry).toISOString().slice(0, 10) : "—";
      const batch = l.batchNo ? ` batch ${l.batchNo}` : "";
      return `${l.itemName} - ${decToNumber(l.qty)} ${l.pack} @ ₹${formatInr(l.rate)} exp ${exp}${batch}`;
    })
    .join("\n");
  const delivery = preview.deliveryDate
    ? new Date(preview.deliveryDate).toLocaleDateString("en-GB")
    : "—";
  return {
    partyLabel: `${preview.party.name}\nInvoice: ${preview.invoiceNo}\nDelivery: ${delivery}`,
    lines,
    total: formatInr(preview.total),
  };
}

export function purchaseErrorReply(preview) {
  if (preview.status === "P00") return `कृपया पाठवा: ${(preview.missing || []).join(", ")}.`;
  if (preview.status === "P01" && preview.choices?.length) {
    const list = preview.choices.map((p, i) => `${i + 1}. ${p.name} ${p.village || ""}`).join("\n");
    return `कोणता merchant?\n${list}`;
  }
  if (preview.status === "P01") return "Merchant सापडला नाही. Supplier नाव किंवा मोबाइल पाठवा.";
  if (preview.status === "P02") return "हा merchant supplier नाही.";
  if (preview.status === "P03" && preview.choices?.length) {
    const list = preview.choices.map((p, i) => `${i + 1}. ${p.name}`).join("\n");
    return `कोणते item?\n${list}`;
  }
  if (preview.status === "P03") return `Item सापडले नाही: ${preview.query || preview.badPack || ""}`.trim();
  if (preview.status === "P04") return `कृपया ${preview.item?.name || "item"} चा rate पाठवा.`;
  if (preview.status === "P05") return `${preview.item?.name || "Item"} चा rate शेवटच्या दरापेक्षा खूप वेगळा आहे. Rate तपासा.`;
  if (preview.status === "P07") return `कृपया ${preview.item?.name || "item"} ची expiry date पाठवा.`;
  if (preview.status === "P08") return "कृपया delivery date पाठवा (dd-mm-yyyy).";
  if (preview.status === "P09") return `ही invoice आधी नोंदली आहे (${preview.existing}).`;
  return "Purchase order तयार करता आले नाही. तपशील पुन्हा पाठवा.";
}
