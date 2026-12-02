const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

/**
 * Plants the shed counted still on a sowing, and where those plants go.
 * The entered count leaves for the mix batch. Whatever is still above that
 * count stays. A count that empties the sowing marks it old.
 */
export function planMixRemainder({ available, plants }) {
  const have = int(available);
  const qty = int(plants);
  if (qty < 1) {
    const err = new Error("Enter how many plants are still there");
    err.status = 400;
    throw err;
  }
  const takenFromSource = Math.min(qty, have);
  const sourceLeft = Math.max(0, have - qty);
  return {
    plants: qty,
    takenFromSource,
    sourceLeft,
    markOld: sourceLeft === 0,
  };
}

/** One arrival onto the mix batch: which sowing, and how many plants. */
export function mixInflow({
  at = null,
  plants = 0,
  sowingDate = "",
  requestNumber = "",
  sourceEntryId = "",
  sourceBatchId = "",
} = {}) {
  return {
    at,
    plants: int(plants),
    sowingDate: String(sowingDate || "").trim(),
    requestNumber: String(requestNumber || "").trim(),
    sourceEntryId: sourceEntryId ? String(sourceEntryId) : "",
    sourceBatchId: sourceBatchId ? String(sourceBatchId) : "",
  };
}

/** "23-10-2026 SR1 800" — the sowing and the plants that came from it. */
export function mixSourceLine(inflow = {}) {
  const name = [inflow.sowingDate, inflow.requestNumber].filter(Boolean).join(" ");
  const plants = int(inflow.plants);
  return [name, plants ? String(plants) : ""].filter(Boolean).join(" ");
}

/** Every arrival, in order, for the out line next to today's date. */
export function mixSourcesFrom(inflows = []) {
  return (Array.isArray(inflows) ? inflows : [])
    .map(mixSourceLine)
    .filter(Boolean)
    .join(" · ");
}

/** Adding onto the one mix entry for this variety. Each arrival stays its own row. */
export function mixTotals({ existingPlants = 0, add = 0, inflows = [], inflow = null }) {
  const next = [...(Array.isArray(inflows) ? inflows : [])];
  if (inflow) next.push(inflow);
  return {
    plants: int(existingPlants) + int(add),
    inflows: next,
    sources: mixSourcesFrom(next),
  };
}
