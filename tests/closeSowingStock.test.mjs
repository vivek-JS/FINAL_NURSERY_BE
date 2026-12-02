import assert from "node:assert/strict";
import test from "node:test";
import { planCloseStock } from "../modules/sowingEntries/closeSowingStockMath.js";

const sowing = {
  plantsSowed: 10000,
  bufferPlants: 1000,
  sowingBufferPct: 0,
  dispatchedPlants: 8950,
  destroyedPlants: 0,
  noMortalityReserve: false,
};

test("nothing left moves the remainder into mortality and marks the sowing old", () => {
  const plan = planCloseStock(sowing, 0);
  assert.equal(plan.expected, 50);
  assert.equal(plan.markOld, true);
  assert.equal(plan.entry.bufferPlants, 1050);
  assert.equal(plan.entry.remainingPlants, 0);
  assert.equal(plan.entry.isIrrelevant, true);
  assert.equal(plan.entry.excessPlants, 0);
});

test("a lower count adds the shortfall to mortality and keeps the sowing", () => {
  const plan = planCloseStock(sowing, 20);
  assert.equal(plan.markOld, false);
  assert.equal(plan.entry.bufferPlants, 1030);
  assert.equal(plan.entry.remainingPlants, 20);
  assert.equal(plan.entry.excessMovedToMortality, 30);
});

test("the same count changes nothing", () => {
  const plan = planCloseStock(sowing, 50);
  assert.equal(plan.entry.bufferPlants, 1000);
  assert.equal(plan.entry.remainingPlants, 50);
  assert.equal(plan.entry.isIrrelevant, false);
});

test("a higher count takes the extra from mortality", () => {
  const plan = planCloseStock(sowing, 120);
  assert.equal(plan.entry.bufferPlants, 930);
  assert.equal(plan.entry.remainingPlants, 120);
  assert.equal(plan.entry.mortalityMovedToExcess, 70);
  assert.equal(plan.markOld, false);
});

test("the extra cannot pass the mortality still held", () => {
  assert.throws(() => planCloseStock(sowing, 50 + 1000 + 1), /Only 1000 plants can come from mortality/);
});
