import test from "node:test";
import assert from "node:assert/strict";
import { parseOpeningStockCsv } from "../openingStock/openingStock.service.js";

test("O14 parseOpeningStockCsv header and rows", () => {
  const csv = `itemCode,lotNo,expiry,qty
DAP001,L1,2026-12-31,100`;
  const rows = parseOpeningStockCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].itemCode, "DAP001");
  assert.equal(rows[0].qty, "100");
});