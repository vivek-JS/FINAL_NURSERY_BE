import mongoose from "mongoose";
import RamAgriItem from "../item/item.model.js";
import { toDecimal128, decToNumber, decCmp } from "../shared/money.js";
import { canPostOpeningBalance } from "../shared/roles.js";
import { RamAgriError } from "../shared/errors.js";
import { applyStockDelta } from "../stock/stock.service.js";

/**
 * @typedef {{ itemCode: string, lotNo: string, expiry: string, qty: string }} StockRow
 */

function parseCsvLine(line) {
  return line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
}

/** @param {string} csv */
export function parseOpeningStockCsv(csv) {
  const lines = String(csv || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name) => header.indexOf(name);
  const ic = idx("itemcode") >= 0 ? idx("itemcode") : idx("item_code");
  const lot = idx("lotno") >= 0 ? idx("lotno") : idx("lot_no");
  const exp = idx("expiry") >= 0 ? idx("expiry") : idx("expirydate");
  const qty = idx("qty") >= 0 ? idx("qty") : idx("quantity");
  if (ic < 0 || lot < 0 || exp < 0 || qty < 0) {
    throw new RamAgriError("O05", "CSV header must include itemCode, lotNo, expiry, qty", 400);
  }
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    rows.push({
      line: i + 1,
      itemCode: cols[ic] || "",
      lotNo: cols[lot] || "",
      expiry: cols[exp] || "",
      qty: cols[qty] || "",
    });
  }
  return rows;
}

/** @param {Array<{ line: number, itemCode: string, lotNo: string, expiry: string, qty: string }>} rows */
export async function dryRunOpeningStock(rows, user) {
  if (!canPostOpeningBalance(user)) throw new RamAgriError("auth", "Accounts/admin only", 403);
  const errors = [];
  const validated = [];
  const normalized = (rows || []).map((r, i) => ({
    line: r.line ?? i + 1,
    itemCode: r.itemCode || r.item_code || "",
    lotNo: r.lotNo || r.lot_no || "",
    expiry: r.expiry || "",
    qty: r.qty || r.quantity || "",
  }));
  for (const row of normalized) {
    const rowErrors = [];
    if (!row.itemCode) rowErrors.push("itemCode missing");
    if (!row.lotNo) rowErrors.push("lotNo missing");
    if (!row.expiry) rowErrors.push("expiry missing");
    else {
      const d = new Date(row.expiry);
      if (Number.isNaN(d.getTime())) rowErrors.push("invalid expiry");
    }
    if (!row.qty || decCmp(row.qty, "0") <= 0) rowErrors.push("qty must be positive");
    let item = null;
    if (row.itemCode) {
      item = await RamAgriItem.findOne({ code: row.itemCode, isActive: true }).lean();
      if (!item) rowErrors.push(`unknown itemCode ${row.itemCode}`);
    }
    if (rowErrors.length) errors.push({ line: row.line, errors: rowErrors });
    else {
      validated.push({
        line: row.line,
        itemId: item._id,
        itemCode: item.code,
        itemName: item.name,
        lotNo: row.lotNo,
        expiry: new Date(row.expiry).toISOString(),
        qty: toDecimalStringSafe(row.qty),
      });
    }
  }
  return {
    ok: errors.length === 0,
    dryRun: true,
    postAllowed: errors.length === 0 && validated.length > 0,
    message: errors.length ? "Fix errors before post" : "Ready to post through central stock ledger",
    validatedCount: validated.length,
    errorCount: errors.length,
    errors,
    rows: validated,
  };
}

export async function postOpeningStock(rows, user) {
  const dry = await dryRunOpeningStock(rows, user);
  if (!dry.ok) throw new RamAgriError("O05", "Opening stock has validation errors", 400);
  const session = await mongoose.startSession();
  const posted = [];
  try {
    await session.withTransaction(async () => {
      posted.length = 0;
      for (const row of dry.rows) {
        posted.push(
          await applyStockDelta({
            itemId: row.itemId,
            lotNo: row.lotNo,
            expiry: row.expiry,
            qtyDelta: row.qty,
            reason: "OPENING",
            refType: "OpeningStock",
            refNo: row.itemCode,
            idempotencyKey: `OPENING:${row.itemId}:${row.lotNo}`,
            user,
            session,
          })
        );
      }
    });
  } finally {
    session.endSession();
  }
  return { ...dry, dryRun: false, postedCount: posted.length, posted };
}

function toDecimalStringSafe(q) {
  return String(decToNumber(toDecimal128(q)));
}