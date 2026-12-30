/**
 * Read a purchase invoice and close-match Ram Agri merchants + catalog.
 * OCR and matching never save a PO, never post stock, never post accounts.
 */
import Merchant from "../../../models/merchant.model.js";
import RamAgriItem from "../item/item.model.js";
import { listStock } from "../stock/stock.service.js";
import { normalizePackToken } from "../shared/units.js";
import { extractPurchaseInvoice } from "../llm/invoiceVision.js";
import {
  isoDateFromInvoice,
  labelsForItem,
  labelsForParty,
  pickCloseMatch,
  rankRowsByTexts,
} from "./invoiceMatch.js";

function numberOrBlank(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : "";
}

function pickPack(item, unit) {
  const wanted = unit ? normalizePackToken(unit) : "";
  const packs = item?.packs || [];
  if (wanted) {
    const hit = packs.find((p) => String(p.name || "").toUpperCase() === wanted);
    if (hit) return hit.name;
    if (String(item?.baseUom || "").toUpperCase() === wanted) return item.baseUom;
  }
  return packs[0]?.name || item?.baseUom || wanted || "";
}

function serializeItem(item, availableQty) {
  if (!item) return null;
  return {
    _id: String(item._id),
    code: item.code,
    name: item.name,
    category: item.category,
    baseUom: item.baseUom,
    packs: item.packs || [],
    aliases: item.aliases || [],
    availableQty: Number(availableQty) || 0,
  };
}

function serializeParty(party) {
  if (!party) return null;
  return {
    _id: String(party._id),
    name: party.name,
    firm: party.firm || "",
    village: party.village || "",
    code: party.code || "",
  };
}

function suggestionItems(ranked, stockById) {
  return (ranked || []).map((hit) => ({
    score: hit.score,
    item: serializeItem(hit.row, stockById.get(String(hit.row._id))),
  }));
}

/**
 * @param {Buffer} buffer
 * @param {string} mimeType
 */
export async function readPurchaseInvoice(buffer, mimeType) {
  const extracted = await extractPurchaseInvoice(buffer, mimeType);
  const [items, parties, stockRows] = await Promise.all([
    RamAgriItem.find({ isActive: true }).lean(),
    Merchant.find({
      isRamAgriInputParty: true,
      partyRoles: "SUPPLIER",
      partyStatus: "ACTIVE",
    }).lean(),
    listStock(),
  ]);

  const stockById = new Map(stockRows.map((row) => [String(row.item._id), row.availableQty]));

  const supplierRanked = extracted.supplierName
    ? rankRowsByTexts(extracted.supplierName, parties, labelsForParty, { limit: 5 })
    : [];
  const supplierPick = pickCloseMatch(supplierRanked);
  const supplier = supplierPick.match?.row || null;

  const invoiceDate = isoDateFromInvoice(extracted.invoiceDate);
  const deliveryDate = isoDateFromInvoice(extracted.deliveryDate) || invoiceDate;

  const lines = (extracted.lines || []).map((row) => {
    const ranked = rankRowsByTexts(row.name, items, labelsForItem, { limit: 5 });
    const pick = pickCloseMatch(ranked);
    const item = pick.match?.row || null;
    const qty = numberOrBlank(row.quantity);
    let rate = numberOrBlank(row.rate);
    if (!rate && row.amount && qty) rate = Math.round((Number(row.amount) / Number(qty)) * 100) / 100;
    const availableQty = item ? stockById.get(String(item._id)) || 0 : 0;
    return {
      ocrName: row.name,
      qty,
      unit: row.unit || "",
      pack: pickPack(item, row.unit),
      rate,
      expiry: isoDateFromInvoice(row.expiry),
      batchNo: row.batchNo || "",
      matchKind: pick.kind,
      matchScore: pick.match?.score || ranked[0]?.score || 0,
      item: serializeItem(item, availableQty),
      availableQty,
      suggestions: suggestionItems(pick.suggestions, stockById),
    };
  });

  const unmatched = lines.filter((l) => !l.item).length;
  const close = lines.filter((l) => l.matchKind === "close" || l.matchKind === "ambiguous").length;

  const draft = {
    type: "purchase",
    supplierId: supplier ? String(supplier._id) : "",
    party: supplier?.name || extracted.supplierName || "",
    invoiceNo: extracted.invoiceNumber || "",
    deliveryDate,
    lines: lines.map((l) => ({
      itemId: l.item?._id || "",
      name: l.item?.name || l.ocrName,
      qty: l.qty === "" ? "" : String(l.qty),
      unit: l.pack || l.unit,
      rate: l.rate === "" ? "" : String(l.rate),
      expiry: l.expiry,
      batchNo: l.batchNo,
    })),
  };

  return {
    invoiceNo: extracted.invoiceNumber || "",
    invoiceDate,
    deliveryDate,
    supplierName: extracted.supplierName || "",
    supplierId: supplier ? String(supplier._id) : "",
    supplierMatchedName: supplier?.name || "",
    supplierMatchKind: supplierPick.kind,
    supplier: serializeParty(supplier),
    supplierSuggestions: (supplierPick.suggestions || []).map((hit) => ({
      score: hit.score,
      party: serializeParty(hit.row),
    })),
    lines,
    unmatched,
    close,
    draft,
    summary: formatInvoiceMatchSummary({
      supplierName: extracted.supplierName,
      supplier,
      supplierMatchKind: supplierPick.kind,
      invoiceNo: extracted.invoiceNumber,
      lines,
    }),
  };
}

export function formatInvoiceMatchSummary({ supplierName, supplier, supplierMatchKind, invoiceNo, lines }) {
  const merchant = supplier
    ? `${supplier.name}${supplierMatchKind === "close" ? " (close match)" : ""}`
    : supplierName
      ? `${supplierName} (merchant not matched)`
      : "merchant not read";
  const rows = (lines || []).map((l, i) => {
    const billed = l.ocrName;
    if (l.item) {
      const tag = l.matchKind === "close" ? "close" : "matched";
      const stock = l.availableQty != null ? `, stock ${l.availableQty}` : "";
      return `${i + 1}. ${billed} → ${l.item.name} (${l.item.code}, ${tag}${stock})`;
    }
    const hint = l.suggestions?.[0]?.item?.name ? ` ? ${l.suggestions[0].item.name}` : "";
    return `${i + 1}. ${billed} → not in catalog${hint}`;
  });
  return [`Invoice OCR`, `Merchant: ${merchant}`, invoiceNo ? `Invoice: ${invoiceNo}` : "", ...rows]
    .filter(Boolean)
    .join("\n");
}
