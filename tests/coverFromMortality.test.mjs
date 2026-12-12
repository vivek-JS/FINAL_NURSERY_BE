import assert from "node:assert/strict";
import test from "node:test";
import {
  heldFromOrderOnEntry,
  pickMortalitySowing,
  planCoverFromMortality,
  planTakeFromMortality,
  shownMortality,
} from "../modules/sowingEntries/coverFromMortalityMath.js";

test("shown mortality is the CMS buffer minus plants already moved", () => {
  const mortality = shownMortality({
    plantsSowed: 10000,
    sowingBufferPct: 10,
    orderCoveredPlants: 3876,
    mortalityMovedToExcess: 200,
  });
  assert.equal(mortality, 800);
});

test("a partial finishes only when mortality covers the plants still needed", () => {
  const short = planCoverFromMortality({ remaining: 1124, mortality: 400, heldOnSowing: 3876 });
  assert.equal(short.canComplete, false);
  assert.equal(short.take, 0);
  assert.equal(short.shortBy, 724);

  const done = planCoverFromMortality({ remaining: 1124, mortality: 2400, heldOnSowing: 3876 });
  assert.equal(done.canComplete, true);
  assert.equal(done.take, 1124);
  assert.equal(done.mortalityLeft, 1276);
  assert.equal(done.coveredAfter, 5000);
});

test("mortality is not taken when the order is not already on the sowing", () => {
  const plan = planCoverFromMortality({ remaining: 800, mortality: 2000, heldOnSowing: 0 });
  assert.equal(plan.canComplete, false);
  assert.equal(plan.code, "NOT_ON_SOWING");
});

test("plants already on the order's sowing window count even without a link row", () => {
  const held = heldFromOrderOnEntry(
    {
      sowingPartialCover: [],
      sowingCoverSources: [
        {
          sowingRequestId: "req-1",
          batchId: "batch-1",
          requestNumber: "SR202609270005",
          plants: 1500,
        },
      ],
    },
    { sowingRequestId: "req-1", sourceBatchId: "batch-1", requestNumber: "SR202609270005" }
  );
  assert.equal(held, 1500);
});

test("the sowing that already holds the order and can finish it is chosen", () => {
  const picked = pickMortalitySowing(
    [
      { id: "small", held: 500, mortality: 5000 },
      { id: "main", held: 3876, mortality: 2000 },
      { id: "empty", held: 0, mortality: 9000 },
    ],
    1124
  );
  assert.equal(picked.id, "main");
});

test("qty bump takes a partial mortality amount when the buffer is short", () => {
  const plan = planTakeFromMortality({ need: 500, mortality: 200, heldOnSowing: 4000 });
  assert.equal(plan.take, 200);
  assert.equal(plan.canComplete, false);
  assert.equal(plan.shortBy, 300);
  assert.equal(plan.mortalityLeft, 0);
});

test("qty bump takes the full need when mortality is enough", () => {
  const plan = planTakeFromMortality({ need: 500, mortality: 800, heldOnSowing: 4000 });
  assert.equal(plan.take, 500);
  assert.equal(plan.canComplete, true);
  assert.equal(plan.mortalityLeft, 300);
});
