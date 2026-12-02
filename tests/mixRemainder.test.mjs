import assert from "node:assert/strict";
import test from "node:test";
import {
  mixInflow,
  mixSourcesFrom,
  mixTotals,
  planMixRemainder,
} from "../modules/sowingEntries/mixRemainderMath.js";

test("moving the whole remainder marks the sowing old", () => {
  const plan = planMixRemainder({ available: 800, plants: 800 });
  assert.equal(plan.plants, 800);
  assert.equal(plan.takenFromSource, 800);
  assert.equal(plan.sourceLeft, 0);
  assert.equal(plan.markOld, true);
});

test("a smaller count stays on the sowing", () => {
  const plan = planMixRemainder({ available: 1000, plants: 800 });
  assert.equal(plan.sourceLeft, 200);
  assert.equal(plan.markOld, false);
  assert.equal(plan.takenFromSource, 800);
});

test("the first mix call creates the entry and the next one adds plants and the source sowing", () => {
  const firstIn = mixInflow({
    sowingDate: "23-10-2026",
    requestNumber: "SR1",
    plants: 800,
    sourceEntryId: "a1",
  });
  const first = mixTotals({ existingPlants: 0, add: 800, inflows: [], inflow: firstIn });
  assert.equal(first.plants, 800);
  assert.equal(first.inflows.length, 1);
  assert.equal(first.inflows[0].requestNumber, "SR1");
  assert.equal(first.sources, "23-10-2026 SR1 800");

  const second = mixTotals({
    existingPlants: first.plants,
    add: 500,
    inflows: first.inflows,
    inflow: mixInflow({
      sowingDate: "11-11-2026",
      requestNumber: "SR2",
      plants: 500,
      sourceEntryId: "b2",
    }),
  });
  assert.equal(second.plants, 1300);
  assert.equal(second.inflows.length, 2);
  assert.equal(second.inflows[1].sourceEntryId, "b2");
  assert.equal(second.sources, "23-10-2026 SR1 800 · 11-11-2026 SR2 500");
  assert.equal(mixSourcesFrom(second.inflows), second.sources);
});

test("a count above what the system has still empties the sowing", () => {
  const plan = planMixRemainder({ available: 800, plants: 1000 });
  assert.equal(plan.plants, 1000);
  assert.equal(plan.takenFromSource, 800);
  assert.equal(plan.sourceLeft, 0);
  assert.equal(plan.markOld, true);
});
