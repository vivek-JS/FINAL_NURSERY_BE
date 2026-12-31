import { reportedExcessBreakdown } from "./lagwadSlotPlantsSplit.js";

const pctOf = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const intQty = (v) => Math.max(0, Math.floor(Number(v) || 0));

/**
 * Bookable excess for one bed: expected ready minus cover only.
 * Vehicle out (same bed or cross-bed) does not adjust this; use Out / Rem for physical stock.
 * The result may be negative; callers that stamp bookable stock floor it.
 */
export function bedExcess({
  expectedReady = 0,
  covered = 0,
  coveredOutFromCoveredStock = 0,
  coveredOutFromOtherStock = 0,
  otherOrderOutFromThisBed = 0,
} = {}) {
  const ready = Math.floor(Number(expectedReady) || 0);
  void coveredOutFromCoveredStock;
  void coveredOutFromOtherStock;
  void otherOrderOutFromThisBed;
  return ready - intQty(covered);
}

function dispatchTerms(batch) {
  return {
    coveredOutFromOtherStock: batch?.coveredOutFromOtherStock,
    otherOrderOutFromThisBed: batch?.otherOrderOutFromThisBed,
  };
}

export function excessAllocatedPlants(batch) {
  return (batch?.excessAllocations || []).reduce((s, a) => s + intQty(a?.plants), 0);
}

/**
 * Reduced original orders can lower cover; plants later taken from this batch's excess always count.
 */
export function coverQtyForExcess(covered, live = 0, allocated = 0) {
  const cover = intQty(covered);
  const take = Math.min(cover, intQty(allocated));
  const original = cover - take;
  const liveQty = intQty(live);
  const orderPart = liveQty > 0 && liveQty <= original ? liveQty : original;
  return orderPart + take;
}

/**
 * Order quantity for the excess formula. When the linked orders add up to
 * less than the saved cover, the orders were reduced and that lower total is used.
 * A larger linked total is ignored so a shared order list cannot wipe the excess.
 * Dispatch excess takes stay in cover via excessAllocations.
 */
export function displayOrderQty(batch, plantQtyByOrderId = null) {
  const covered = intQty(batch?.orderCoveredPlants);
  const allocated = excessAllocatedPlants(batch);
  const ids = batch?.linkedOrderIds || [];
  if (!plantQtyByOrderId || !ids.length) return covered;
  let live = 0;
  let known = 0;
  for (const id of ids) {
    const qty = plantQtyByOrderId.get(String(id));
    if (qty == null) continue;
    known += 1;
    live += intQty(qty);
  }
  if (!known) return covered;
  return coverQtyForExcess(covered, live, allocated);
}

/** Numbers for a sowing entry: Excess = sowed − CMS mortality − orders (+ mortality moved). */
export function displaySowingFigures({
  plantsSowed = 0,
  orderCoveredPlants = 0,
  linkedOrders = null,
  bufferPlants = null,
  sowingBufferPct = 0,
  mortalityMovedToExcess = 0,
  excessMovedToMortality = 0,
  excessAllocated = 0,
  plantsMarkedSellable = 0,
  isIrrelevant = false,
  noMortalityReserve = false,
  coveredOutFromOtherStock = 0,
  otherOrderOutFromThisBed = 0,
} = {}) {
  if (isIrrelevant) return { bufferPlants: 0, mortality: 0, excess: 0 };
  const sowed = Math.max(0, Math.floor(Number(plantsSowed) || 0));
  const covered = intQty(orderCoveredPlants);
  const live = (linkedOrders || []).reduce((sum, order) => sum + intQty(order?.plants), 0);
  const orders = coverQtyForExcess(covered, live, excessAllocated);
  const moved = intQty(mortalityMovedToExcess);
  const fromExcess = intQty(excessMovedToMortality);
  const marked = intQty(plantsMarkedSellable);
  const terms = { coveredOutFromOtherStock, otherOrderOutFromThisBed };
  if (noMortalityReserve) {
    return {
      bufferPlants: 0,
      mortality: fromExcess,
      excess: Math.max(0, bedExcess({ expectedReady: sowed - fromExcess + marked, covered: orders, ...terms })),
    };
  }
  const pctRaw = Number(sowingBufferPct);
  const pct = Number.isFinite(pctRaw) && pctRaw > 0 ? pctRaw : 0;
  const buffer =
    bufferPlants == null
      ? Math.round((sowed * pct) / 100)
      : Math.max(0, Math.round(Number(bufferPlants) || 0));
  return {
    bufferPlants: buffer,
    mortality: Math.max(0, buffer - moved + fromExcess),
    // moved inside max so unlock already used in cover does not stay bookable
    excess: Math.max(
      0,
      bedExcess({ expectedReady: sowed - buffer + moved - fromExcess + marked, covered: orders, ...terms })
    ),
  };
}

/** Writes the entry numbers the sowing list shows: mortality, excess, and the movable reserve. */
export function paintSowingEntryNumbers(slot, {
  batch = null,
  linkedOrders = null,
  bufferPct = 0,
  sowed = 0,
  mortalityReserve = 0,
  /** When false, skip writing batch bookable excess (partial entry rows). */
  showBookableExcess = true,
} = {}) {
  const figures = displaySowingFigures({
    plantsSowed: sowed,
    orderCoveredPlants: batch?.orderCoveredPlants,
    linkedOrders,
    bufferPlants: batch?.bufferPlants,
    sowingBufferPct: batch?.sowingBufferPct ?? bufferPct,
    mortalityMovedToExcess: batch?.mortalityMovedToExcess,
    excessMovedToMortality: batch?.excessMovedToMortality,
    excessAllocated: excessAllocatedPlants(batch),
    plantsMarkedSellable: batch?.plantsMarkedSellable,
    isIrrelevant: batch?.isIrrelevant,
    noMortalityReserve: Boolean(batch?.noMortalityReserve),
  });
  // Same number as dispatch "Free" — do not use entry-split linkedOrders for leftover.
  const bookable = showBookableExcess
    ? storedShownExcess(
        batch || {
          plantsSowed: sowed,
          orderCoveredPlants: figures.excess > 0 ? Math.max(0, sowed - figures.excess) : 0,
          sowingBufferPct: bufferPct,
          mortalityMovedToExcess: batch?.mortalityMovedToExcess,
          excessMovedToMortality: batch?.excessMovedToMortality,
          plantsMarkedSellable: batch?.plantsMarkedSellable,
          isIrrelevant: batch?.isIrrelevant,
          noMortalityReserve: Boolean(batch?.noMortalityReserve),
        },
        batch?.sowingBufferPct ?? bufferPct
      )
    : 0;
  figures.excess = bookable;
  if (slot) {
    slot.bufferPlants = figures.bufferPlants;
    slot.mortalityMovedToExcess = Math.max(0, Math.floor(Number(batch?.mortalityMovedToExcess) || 0));
    slot.mortalityReserve = Math.max(0, Math.floor(Number(mortalityReserve) || 0));
    slot.batchExpectedMortality = figures.mortality;
    slot.excessPlants = bookable;
  }
  return figures;
}

/** Leftover = sowed − CMS mortality − orders (+ mortality moved). */
export function excessFieldsForBatch(batch, sowingBufferPct = 0, plantQtyByOrderId = null) {
  const pct = pctOf(sowingBufferPct) || pctOf(batch?.sowingBufferPct);
  if (!batch || batch.isIrrelevant) {
    return { sowingBufferPct: pct, bufferPlants: 0, signedExcess: 0, shownExcess: 0 };
  }
  const sowed = intQty(batch.plantsSowed);
  const orders = displayOrderQty(batch, plantQtyByOrderId);
  // Incoming nursery supply: pending receive still books against the planned
  // sowing, the same leftover as a normal ready-plants row. After the truck is
  // closed, leftover is only what arrived and is not already booked.
  if (String(batch.nurseryCode || "").trim()) {
    const pending =
      batch.readyPlantsReceived === false || /^pending/i.test(String(batch.shedName || ""));
    const signedExcess = pending
      ? bedExcess({
          expectedReady: sowed,
          covered: orders,
          ...dispatchTerms(batch),
        })
      : intQty(batch.plantsReceived) - orders;
    return {
      sowingBufferPct: 0,
      bufferPlants: 0,
      signedExcess,
      shownExcess: Math.max(0, signedExcess),
    };
  }
  const moved = Math.max(0, Math.floor(Number(batch.mortalityMovedToExcess) || 0));
  const fromExcess = Math.max(0, Math.floor(Number(batch.excessMovedToMortality) || 0));
  const marked = Math.max(0, Math.floor(Number(batch.plantsMarkedSellable) || 0));
  // Ready plants: nothing is held as CMS mortality. Released mortality is already
  // inside sowed, so it must not be added again.
  const terms = dispatchTerms(batch);
  if (batch.noMortalityReserve) {
    const signedExcess = bedExcess({
      expectedReady: sowed - fromExcess + marked,
      covered: orders,
      ...terms,
    });
    return {
      sowingBufferPct: 0,
      bufferPlants: 0,
      signedExcess,
      shownExcess: Math.max(0, signedExcess),
    };
  }
  const parts = reportedExcessBreakdown({
    plantsSowed: sowed,
    orderCoveredPlants: orders,
    sowingBufferPct: pct,
  });
  // Full CMS buffer from pct when known. Stamped value only if pct is missing (legacy rows).
  const stampedBuf =
    batch.bufferPlants != null && Number.isFinite(Number(batch.bufferPlants))
      ? Math.max(0, Math.round(Number(batch.bufferPlants)))
      : null;
  const bufferPlants = pct > 0 ? parts.bufferPlants : stampedBuf != null ? stampedBuf : parts.bufferPlants;
  const signedExcess = bedExcess({
    expectedReady: sowed - bufferPlants + moved - fromExcess + marked,
    covered: orders,
    ...terms,
  });
  return {
    sowingBufferPct: pct,
    bufferPlants,
    signedExcess,
    // moved inside max so unlock already used in cover does not stay bookable
    shownExcess: Math.max(0, signedExcess),
  };
}

export function applyExcessFields(batch, sowingBufferPct = 0, plantQtyByOrderId = null) {
  if (!batch) return batch;
  Object.assign(batch, excessFieldsForBatch(batch, sowingBufferPct, plantQtyByOrderId));
  return batch;
}

/** Bookable leftover after mortality and orders. */
export function storedShownExcess(batch, sowingBufferPct = 0) {
  if (!batch || batch.isIrrelevant) return 0;
  return excessFieldsForBatch(batch, batch?.sowingBufferPct ?? sowingBufferPct).shownExcess;
}

/** Dispatch picker free = web sowing-entries excess. */
export function dispatchBookableFree(batch, sowingBufferPct = 0) {
  return storedShownExcess(batch, batch?.sowingBufferPct ?? sowingBufferPct);
}

export function stampSlotDocument(plantSlot, sowingBufferPct = 0, plantQtyByOrderId = null) {
  for (const subtype of plantSlot?.subtypeSlots || []) {
    for (const slot of subtype?.slots || []) {
      for (const batch of slot?.sowingBatches || []) {
        applyExcessFields(batch, sowingBufferPct, plantQtyByOrderId);
      }
    }
  }
  return plantSlot;
}
