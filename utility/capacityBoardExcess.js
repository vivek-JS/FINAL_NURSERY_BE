import { dmyToYmd } from "../services/sowBatchStock.service.js";
import { coverNegativeExcess, coverOpenOrders } from "./bedExcessSplit.js";
import { OVERDUE_LOOKBACK_DAYS } from "./capacityBoardMetrics.js";
import { excessFieldsForBatch } from "./sowingBatchExcessStamp.js";

function ymdMinusDays(ymd, days) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() - Math.max(0, Number(days) || 0));
  return dt.toISOString().slice(0, 10);
}

function ymdToDmy(ymd) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/**
 * Capacity board free plants:
 * - never count irrelevant sowing batches
 * - never count old sowing entries (ready before today − lookback)
 */
export function batchCountsOnCapacityBoard(batch, { todayYmd } = {}) {
  if (!batch || batch.isIrrelevant) return false;
  // Current sowing entries stay even when the ready date is older than the lookback.
  if (batch.keepReady) return true;
  const lookback = OVERDUE_LOOKBACK_DAYS;
  if (lookback == null || !todayYmd) return true;
  const ready = dmyToYmd(batch.plantReadyDate);
  if (!ready) return true;
  const cutoff = ymdMinusDays(todayYmd, lookback);
  return !cutoff || ready >= cutoff;
}

export function capacityBoardIncludeBatch(opts = {}) {
  return (batch) => batchCountsOnCapacityBoard(batch, opts);
}

/**
 * Plants still free to sell on one sowing.
 * Irrelevant sowings are 0. Destroyed plants are already gone.
 * Confirmed counts (noMortalityReserve) keep sowed − orders.
 * Every other sowing keeps the mortality percent back: sowed − mortality − orders.
 */
export function batchBookableExcess(batch, sowingBufferPct = 0) {
  if (!batch || batch.isIrrelevant) return 0;
  const destroyed = Math.max(0, Math.floor(Number(batch.destroyedPlants) || 0));
  const sowed = Math.max(0, Math.floor(Number(batch.plantsSowed) || 0) - destroyed);
  const batchPct = Number(batch.sowingBufferPct);
  const pct = Number.isFinite(batchPct) ? batchPct : sowingBufferPct;
  return excessFieldsForBatch({ ...batch, plantsSowed: sowed, sowingBufferPct: pct }, pct).signedExcess;
}

/**
 * Date-wise free: ready today-or-earlier stays on the sowing slot;
 * not-yet-ready free is keyed by plantReadyDate (e.g. Prachand → 15 Nov, not Now).
 */
export function splitBoardExcessByReady(batches, sowingBufferPct = 0, includeBatch = null, todayYmd = "") {
  let onSlot = 0;
  const byFutureReady = new Map();
  for (const batch of batches || []) {
    if (typeof includeBatch === "function" ? !includeBatch(batch) : batch?.isIrrelevant) continue;
    const free = batchBookableExcess(batch, sowingBufferPct);
    if (!free) continue;
    const ready = dmyToYmd(batch.plantReadyDate);
    if (!ready || !todayYmd || ready <= todayYmd) {
      onSlot += free;
      continue;
    }
    byFutureReady.set(ready, (byFutureReady.get(ready) || 0) + free);
  }
  return { onSlot, byFutureReady };
}

/** Merge future-ready free into one board slot row per ready day. */
export function futureReadyBoardSlots(byReadyYmd, slotIdsByReady) {
  const rows = [];
  for (const [readyYmd, plants] of byReadyYmd || []) {
    const free = Math.floor(Number(plants) || 0);
    if (!free) continue;
    const dmy = ymdToDmy(readyYmd);
    if (!dmy) continue;
    const ids = [...new Set((slotIdsByReady?.get(readyYmd) || []).map(String).filter(Boolean))];
    rows.push({
      slotId: ids[0] || null,
      slotIds: ids,
      startDay: dmy,
      endDay: dmy,
      booked: 0,
      gap: 0,
      excess: free,
      mortality: 0,
      pendingDispatch: 0,
      readyYmd,
    });
  }
  return rows.sort((a, b) => String(a.readyYmd).localeCompare(String(b.readyYmd)));
}

/**
 * One variety: each sowing's excess, then a negative borrows from ready dates
 * 3 days before through 10 days after. Already-ready free stays on its slot.
 */
export function boardExcessForVariety(
  slots,
  sowingBufferPct = 0,
  includeBatch = null,
  todayYmd = "",
  adjustByBatchId = null,
  openOrders = null,
  window = null
) {
  const rows = [];
  for (const slot of slots || []) {
    const slotId = String(slot?.slotId || "");
    for (const batch of slot?.sowingBatches || []) {
      if (typeof includeBatch === "function" ? !includeBatch(batch) : batch?.isIrrelevant) continue;
      const batchId = String(batch?.batchId || batch?._id || "");
      const adjust = (batchId && adjustByBatchId?.get?.(batchId)) || {};
      rows.push({
        id: batchId || `${slotId}:${rows.length}`,
        slotId,
        readyYmd: dmyToYmd(batch?.plantReadyDate) || "",
        excess: batchBookableExcess(
          {
            ...batch,
            coveredOutFromOtherStock: adjust.coveredOutFromOtherStock || 0,
            otherOrderOutFromThisBed: adjust.otherOrderOutFromThisBed || 0,
          },
          sowingBufferPct
        ),
      });
    }
  }
  const borrowed = coverNegativeExcess(rows, window);
  const { rows: adjusted, placedBySlot } = coverOpenOrders(borrowed, openOrders, window);
  const excessBySlot = new Map();
  const byFutureReady = new Map();
  const slotIdsByReady = new Map();
  for (const row of adjusted) {
    if (!row.excess) continue;
    const ready = row.readyYmd;
    if (!ready || !todayYmd || ready <= todayYmd) {
      excessBySlot.set(row.slotId, (excessBySlot.get(row.slotId) || 0) + row.excess);
      continue;
    }
    byFutureReady.set(ready, (byFutureReady.get(ready) || 0) + row.excess);
    const ids = slotIdsByReady.get(ready) || [];
    if (row.slotId && !ids.includes(row.slotId)) ids.push(row.slotId);
    slotIdsByReady.set(ready, ids);
  }
  return { excessBySlot, byFutureReady, slotIdsByReady, placedBySlot };
}

function entryBatch(entry) {
  return {
    batchId: String(entry.sourceBatchId || entry._id || ""),
    plantsSowed: entry.plantsSowed || 0,
    destroyedPlants: entry.destroyedPlants || 0,
    orderCoveredPlants: entry.orderCoveredPlants || 0,
    noMortalityReserve: Boolean(entry.noMortalityReserve),
    isIrrelevant: false,
    keepReady: true,
    plantReadyDate: entry.plantReadyDate || "",
    sowingBufferPct: entry.sowingBufferPct,
    mortalityMovedToExcess: entry.mortalityMovedToExcess || 0,
    excessMovedToMortality: entry.excessMovedToMortality || 0,
    plantsMarkedSellable: entry.plantsMarkedSellable || 0,
    excessAllocations: entry.excessAllocations || [],
    linkedOrderIds: entry.linkedOrderIds || [],
  };
}

/**
 * Available excess reads the sowing entry, not the slot batch.
 * Already-ready entries share one slot so a short and a surplus add before the UI clips them.
 * A later ready date stays on that day. Irrelevant entries are left out.
 */
export function excessSlotsFromEntries(entries, todayYmd) {
  const yesterday = ymdToDmy(ymdMinusDays(todayYmd, 1));
  const readyBatches = [];
  const slots = [];
  for (const entry of entries || []) {
    if (!entry || entry.isIrrelevant) continue;
    const batch = entryBatch(entry);
    const readyYmd = dmyToYmd(entry.plantReadyDate);
    const future = Boolean(readyYmd && todayYmd && readyYmd > todayYmd);
    if (!future) {
      readyBatches.push(batch);
      continue;
    }
    const day = String(entry.plantReadyDate || "");
    slots.push({
      slotId: `entry:${entry._id || entry.sourceBatchId || slots.length}`,
      slotStartDay: day,
      slotEndDay: day,
      sowingBatches: [batch],
    });
  }
  if (readyBatches.length && yesterday) {
    slots.unshift({
      slotId: "sowing-ready",
      slotStartDay: yesterday,
      slotEndDay: yesterday,
      sowingBatches: readyBatches,
    });
  }
  return slots;
}

export { ymdToDmy };
