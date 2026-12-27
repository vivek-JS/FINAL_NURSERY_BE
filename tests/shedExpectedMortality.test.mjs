import test from "node:test";
import assert from "node:assert/strict";
import { expectedOnLine } from "../services/capacityShedStock.service.js";

test("not-ready expected subtracts 10 percent mortality", () => {
  assert.deepEqual(expectedOnLine({ waste: false, ready: false, remaining: 12928, readyNow: 0 }), {
    expected: 11635,
    expectedMortality: 1293,
  });
});

test("ready line expected is 0; mortality reserve on full remaining", () => {
  assert.deepEqual(expectedOnLine({ waste: false, ready: true, remaining: 3840, readyNow: 3456 }), {
    expected: 0,
    expectedMortality: 384,
  });
});

test("counted ready stock with no mortality keeps expected equal to remaining", () => {
  assert.deepEqual(
    expectedOnLine({
      waste: false,
      ready: true,
      remaining: 15000,
      readyNow: 15000,
      si: { mortalityPct: 0 },
    }),
    { expected: 15000, expectedMortality: 0 }
  );
});

test("waste is not expected", () => {
  assert.deepEqual(expectedOnLine({ waste: true, ready: true, remaining: 8000, readyNow: 0 }), {
    expected: 0,
    expectedMortality: 0,
  });
});
