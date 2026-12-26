import test from "node:test";
import assert from "node:assert/strict";
import { decAdd, decMul, decToNumber, toDecimal128 } from "../shared/money.js";

test("Decimal128 add avoids float drift", () => {
  const a = toDecimal128("0.1");
  const b = toDecimal128("0.2");
  const s = decAdd(a, b);
  assert.equal(decToNumber(s), 0.3);
});

test("decMul line amount", () => {
  const amt = decMul("10.5", "100");
  assert.equal(decToNumber(amt), 1050);
});