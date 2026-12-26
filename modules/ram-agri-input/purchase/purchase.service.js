import RamAgriPurchaseOrder from "./purchaseOrder.model.js";
import { nextDocumentNumber } from "../shared/ids.js";
import { toDecimal128, decAdd, decMul, decToNumber, formatInr } from "../shared/money.js";
import { itemHasPack, normalizePackToken } from "../shared/units.js";
import { RamAgriError } from "../shared/errors.js";
import { searchParties, partyCanSupply } from "../party/party.service.js";
import { findItemsByName, getLastPurchaseRate } from "../item/item.service.js";
import RamAgriIdempotency from "../shared/idempotency.model.js";

const APPROVAL_AMOUNT = Number(process.env.RAM_AGRI_PO_APPROVAL_AMOUNT || 500000);

async function resolveSupplier(query) {
  const rows = await searchParties(query, { role: "SUPPLIER" });
  if (!rows.length) return { status: "P01" };
  if (rows.length > 1) return { status: "P01", choices: rows };
  const ok = partyCanSupply(rows[0]);
  if (!ok.ok) return { status: ok.code, party: rows[0] };
  return { status: "ok", party: rows[0] };
}

async function resolveLine(raw) {
  const items = await findItemsByName(raw.name);
  if (!items.length) return { status: "P03", query: raw.name };
  if (items.length > 1) return { status: "P03", choices: items };
  const item = items[0];
  const pack = normalizePackToken(raw.unit);
  if (!itemHasPack(item, pack)) return { status: "P03", item, badPack: raw.unit };
  const qty = decToNumber(raw.qty);
  if (!(qty > 0)) return { status: "P06" };
  let rate = raw.rate ? toDecimal128(raw.rate) : null;
  let ratePending = false;
  if (!rate) {
    ratePending = true;
    const last = await getLastPurchaseRate(item._id, pack);
    rate = last || toDecimal128("0");
  } else {
    const last = await getLastPurchaseRate(item._id, pack);
    if (last && Math.abs(decToNumber(rate) - decToNumber(last)) / decToNumber(last) > 0.25) {
      return { status: "P05", item, last };
    }
  }
  const amount = ratePending ? toDecimal128("0") : decMul(rate, raw.qty);
  return {
    status: "ok",
    line: {
      itemId: item._id,
      itemName: item.name,
      pack,
      qty: toDecimal128(raw.qty),
      rate: ratePending ? undefined : rate,
      ratePending,
      amount,
    },
  };
}

export async function buildPurchasePreview(draft) {
  const sup = await resolveSupplier(draft.party);
  if (sup.status !== "ok") return sup;
  const built = [];
  for (const raw of draft.lines || []) {
    const lr = await resolveLine(raw);
    if (lr.status !== "ok") return lr;
    built.push(lr.line);
  }
  let total = toDecimal128("0");
  for (const l of built) total = decAdd(total, l.amount);
  const open = await RamAgriPurchaseOrder.findOne({
    supplierId: sup.party._id,
    status: { $in: ["CONFIRMED", "SENT", "DRAFT"] },
    "lines.itemId": { $in: built.map((l) => l.itemId) },
  }).lean();
  if (open) return { status: "P06", existing: open.no };
  return { status: "ok", party: sup.party, lines: built, total };
}

export async function confirmPurchaseOrder({ draft, user, idempotencyKey, source }) {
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

  const no = await nextDocumentNumber("PO");
  const order = await RamAgriPurchaseOrder.create({
    no,
    supplierId: preview.party._id,
    lines: preview.lines,
    total: preview.total,
    expectedDate: draft.expectedDate ? parseDdMm(draft.expectedDate) : undefined,
    status,
    approvalReason,
    source: source || "whatsapp",
    createdBy: user?._id,
    idempotencyKey,
  });

  await RamAgriIdempotency.create({ key: idempotencyKey, refType: "RamAgriPurchaseOrder", refId: order._id });
  return { order: order.toObject(), created: true, status };
}

function parseDdMm(s) {
  const m = String(s || "").match(/(\d{1,2})[-/](\d{1,2})/);
  if (!m) return undefined;
  const now = new Date();
  return new Date(now.getFullYear(), Number(m[2]) - 1, Number(m[1]));
}

export function formatPurchaseSummary(preview) {
  const lines = preview.lines
    .map((l) => {
      const rate = l.ratePending ? "rate pending" : `₹${formatInr(l.rate)}`;
      return `${l.itemName} - ${decToNumber(l.qty)} ${l.pack} ${rate}`;
    })
    .join("\n");
  return { partyLabel: preview.party.name, lines, total: formatInr(preview.total) };
}