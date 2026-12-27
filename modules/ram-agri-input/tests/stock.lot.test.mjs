import test from "node:test";
import assert from "node:assert/strict";
import { purchaseLotNo } from "../stock/stock.service.js";

test("purchaseLotNo is invoice + item + expiry", () => {
  const lot = purchaseLotNo("INV-9", "item123", "2027-12-31");
  assert.equal(lot, "INV-9:item123:2027-12-31");
  assert.equal(purchaseLotNo("INV-9", "item123", "2027-12-31", "BATCH-1"), "BATCH-1");
});
