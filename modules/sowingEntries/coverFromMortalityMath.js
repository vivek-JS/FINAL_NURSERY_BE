import { excessFieldsForBatch } from "../../utility/sowingBatchExcessStamp.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

/** Mortality the sowing-entries grid shows: CMS buffer minus plants already moved. */
export function shownMortality(doc) {
  if (!doc || doc.isIrrelevant || doc.noMortalityReserve) return 0;
  const destroyed = int(doc.destroyedPlants);
  const sowed = Math.max(0, int(doc.plantsSowed) - destroyed);
  const fields = excessFieldsForBatch({ ...doc, plantsSowed: sowed }, doc.sowingBufferPct || 0);
  const moved = int(doc.mortalityMovedToExcess);
  return Math.max(0, fields.bufferPlants - moved);
}

/**
 * Finish a partial order by taking its remaining plants from this sowing's mortality.
 * The take is the full remainder, or nothing when mortality cannot complete the order.
 */
export function planCoverFromMortality({ remaining, mortality, heldOnSowing }) {
  const need = int(remaining);
  const mort = int(mortality);
  const held = int(heldOnSowing);
  const base = { remaining: need, mortality: mort, held, take: 0, mortalityLeft: mort, canComplete: false };
  if (need < 1) {
    return { ...base, code: "NOTHING_TO_COVER", message: "This order has no plants left to cover" };
  }
  if (held < 1) {
    return { ...base, code: "NOT_ON_SOWING", message: "This order is not on this sowing" };
  }
  if (mort < need) {
    return {
      ...base,
      code: "NOT_ENOUGH_MORTALITY",
      shortBy: need - mort,
      message: `Mortality is ${mort.toLocaleString("en-IN")}. This order still needs ${need.toLocaleString("en-IN")}.`,
    };
  }
  return {
    ...base,
    take: need,
    mortalityLeft: mort - need,
    coveredAfter: held + need,
    canComplete: true,
    message: `Taking ${need.toLocaleString("en-IN")} from mortality`,
  };
}

/**
 * Qty bump: take as many plants as mortality allows on a sowing that already holds the order.
 * Unlike planCoverFromMortality, a shortfall still returns a partial take.
 */
export function planTakeFromMortality({ need, mortality, heldOnSowing }) {
  const want = int(need);
  const mort = int(mortality);
  const held = int(heldOnSowing);
  const base = { remaining: want, mortality: mort, held, take: 0, mortalityLeft: mort, canComplete: false };
  if (want < 1) {
    return { ...base, code: "NOTHING_TO_COVER", message: "This order has no plants left to cover" };
  }
  if (held < 1) {
    return { ...base, code: "NOT_ON_SOWING", message: "This order is not on this sowing" };
  }
  if (mort < 1) {
    return {
      ...base,
      code: "NOT_ENOUGH_MORTALITY",
      shortBy: want,
      message: "No mortality left on this sowing",
    };
  }
  const take = Math.min(want, mort);
  return {
    ...base,
    take,
    mortalityLeft: mort - take,
    coveredAfter: held + take,
    canComplete: take >= want,
    shortBy: Math.max(0, want - take),
    message: `Taking ${take.toLocaleString("en-IN")} from mortality`,
  };
}

/**
 * Plants this order already has on one sowing.
 * A cover source and a partial row for the same sowing count once (the larger).
 */
export function heldFromOrderOnEntry(order, entry) {
  const requestId = String(entry?.sowingRequestId || "");
  const batchId = String(entry?.sourceBatchId || "");
  const requestNumber = String(entry?.requestNumber || "");
  const matches = (row) => {
    const rowRequest = String(row?.sowingRequestId || row?.requestId || "");
    const rowBatch = String(row?.batchId || "");
    const rowNumber = String(row?.requestNumber || "");
    if (batchId && rowBatch && rowBatch === batchId) return true;
    if (requestId && rowRequest && rowRequest === requestId) return true;
    if (requestNumber && rowNumber && rowNumber === requestNumber) return true;
    return false;
  };
  const sourcePlants = (order?.sowingCoverSources || [])
    .filter(matches)
    .reduce((sum, row) => sum + int(row?.plants), 0);
  const partialPlants = (order?.sowingPartialCover || [])
    .filter(matches)
    .reduce((sum, row) => sum + int(row?.plants), 0);
  return Math.max(sourcePlants, partialPlants);
}

/** Prefer a sowing that already holds this order and can finish it. */
export function pickMortalitySowing(rows, remaining) {
  const held = (rows || []).filter((row) => int(row?.held) > 0);
  if (!held.length) return null;
  const need = int(remaining);
  const enough = held.filter((row) => int(row.mortality) >= need);
  const pool = enough.length ? enough : held;
  return pool.slice().sort((a, b) => int(b.held) - int(a.held) || int(b.mortality) - int(a.mortality))[0];
}
