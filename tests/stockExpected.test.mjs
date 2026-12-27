import test from "node:test";
import assert from "node:assert/strict";
import moment from "moment";
import { lagwadExpectedFields } from "../utility/stockExpected.js";
import { expectedOnLine } from "../services/capacityShedStock.service.js";

const today = moment("2026-12-24").startOf("day");

test("new not-ready lagwad stores 90 percent expected and 10 percent mortality", () => {
  assert.deepEqual(
    lagwadExpectedFields(
      {
        totalQuantity: 12928,
        availableQuantity: 12928,
        expectedReadyDate: "2027-01-04",
      },
      today
    ),
    { expectedPlants: 11635, expectedMortality: 1293, mortalityPct: 10 }
  );
});

test("plants out reduce stored expected from remaining", () => {
  assert.deepEqual(
    lagwadExpectedFields(
      {
        totalQuantity: 12928,
        availableQuantity: 11928,
        expectedReadyDate: "2027-01-04",
      },
      today
    ),
    { expectedPlants: 10735, expectedMortality: 1193, mortalityPct: 10 }
  );
});

test("ready lagwad stores expected plants as 0 like sow", () => {
  assert.equal(
    lagwadExpectedFields(
      {
        totalQuantity: 3840,
        availableQuantity: 3840,
        expectedReadyDate: "2026-12-19",
      },
      today
    ).expectedPlants,
    0
  );
});

test("counted lagwad with mortality 0 keeps expected equal to remaining when ready", () => {
  assert.deepEqual(
    lagwadExpectedFields(
      {
        totalQuantity: 15000,
        availableQuantity: 15000,
        expectedReadyDate: "2026-12-19",
        mortalityPct: 0,
      },
      today
    ),
    { expectedPlants: 15000, expectedMortality: 0, mortalityPct: 0 }
  );
});

test("shed board reads stored not-ready expected", () => {
  assert.deepEqual(
    expectedOnLine({
      waste: false,
      ready: false,
      remaining: 9424,
      readyNow: 0,
      si: { expectedPlants: 8481, expectedMortality: 943, mortalityPct: 10 },
    }),
    { expected: 8481, expectedMortality: 943 }
  );
});

test("ready shed line expected is 0; mortality on remaining", () => {
  assert.deepEqual(expectedOnLine({ waste: false, ready: true, remaining: 3840, readyNow: 3456 }), {
    expected: 0,
    expectedMortality: 384,
  });
});

test("ready expected stays 0 when stored expectedPlants is stale", () => {
  assert.deepEqual(
    expectedOnLine({
      waste: false,
      ready: true,
      remaining: 3840,
      readyNow: 3456,
      si: { expectedPlants: 3840, expectedMortality: 384, mortalityPct: 10, expectedReadyDate: "2026-12-19" },
    }),
    { expected: 0, expectedMortality: 384 }
  );
});
