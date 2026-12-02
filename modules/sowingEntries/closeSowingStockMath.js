import { heldBuffer, restamp } from "./leftoverSowingMath.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

/**
 * Fit a counted remainder onto a sowing.
 * More than expected comes out of mortality. Less than expected joins mortality.
 * A zero count marks the sowing old.
 */
export function planCloseStock(entry, plantsLeft) {
  const before = restamp(entry);
  const expected = before.remainingPlants;
  const left = int(plantsLeft);
  const buffer = heldBuffer(before);
  const extra = left - expected;
  if (extra > buffer) {
    const err = new Error(`Only ${buffer} plants can come from mortality`);
    err.status = 400;
    throw err;
  }
  const nextBuffer = buffer - extra;
  const draft = {
    ...before,
    noMortalityReserve: nextBuffer <= 0,
    bufferPlants: nextBuffer,
    sowingBufferPct: 0,
    mortalityMovedToExcess: int(entry?.mortalityMovedToExcess) + (extra > 0 ? extra : 0),
    excessMovedToMortality: int(entry?.excessMovedToMortality) + (extra < 0 ? -extra : 0),
    isIrrelevant: false,
  };
  const stamped = restamp(draft);
  const markOld = left === 0;
  if (markOld) {
    stamped.isIrrelevant = true;
    stamped.excessPlants = 0;
    stamped.remainingPlants = 0;
  }
  return { expected, plantsLeft: left, markOld, entry: stamped };
}
