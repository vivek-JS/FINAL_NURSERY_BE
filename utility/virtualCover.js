import moment from "moment";
import { coverNegativeExcess } from "./bedExcessSplit.js";
import { batchBookableExcess } from "./capacityBoardExcess.js";

const intQty = (value) => Math.max(0, Math.floor(Number(value) || 0));

export function coverYmd(value) {
  const parsed = moment(String(value || ""), ["DD-MM-YYYY", "YYYY-MM-DD"], true);
  return parsed.isValid() ? parsed.format("YYYY-MM-DD") : "";
}

function isFreshSowing(sowing) {
  if (sowing?.stockCount) return false;
  return String(sowing?.sowingName || "").trim().toLowerCase() === "fresh";
}

function dayDistance(aYmd, bYmd) {
  if (!aYmd || !bYmd) return Number.POSITIVE_INFINITY;
  const a = Date.parse(`${aYmd}T00:00:00Z`);
  const b = Date.parse(`${bYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  return Math.abs(a - b) / 86400000;
}

function addDaysYmd(ymd, days) {
  if (!ymd) return "";
  const ms = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

function sortPool(rows) {
  return rows.sort(
    (a, b) =>
      a.sowingDate.localeCompare(b.sowingDate) ||
      a.plantReadyDate.localeCompare(b.plantReadyDate) ||
      a.requestNumber.localeCompare(b.requestNumber)
  );
}

function sortOrders(rows) {
  return rows.sort(
    (a, b) =>
      a.deliveryDate.localeCompare(b.deliveryDate) ||
      a.bookingDate.localeCompare(b.bookingDate) ||
      String(a.orderNumber).localeCompare(String(b.orderNumber), undefined, { numeric: true })
  );
}

function pushTake(takes, sowing, take) {
  const existing = takes.find(
    (item) =>
      item.requestNumber === sowing.requestNumber &&
      item.sowingDate === sowing.sowingDate &&
      item.plantReadyDate === sowing.plantReadyDate
  );
  if (existing) {
    existing.plants += take;
  } else {
    takes.push({
      batchId: sowing.batchId || "",
      requestNumber: sowing.requestNumber,
      sowingDate: sowing.sowingDate,
      plantReadyDate: sowing.plantReadyDate,
      shedName: sowing.shedName,
      ...(sowing.sowingName ? { sowingName: sowing.sowingName } : {}),
      plants: take,
    });
  }
}

/**
 * Shared deduction across a sorted order queue from a sowing pool:
 * Pass 1 (per order, oldest first):
 *   1. Sowing that already physically dispatched this order.
 *   2. Fresh first (even if the order is covered from another sowing).
 *   3. Own linked sowing (if still has remaining > 0) — claimed before unlinked FIFO spills.
 * Pass 2 (per order still needing plants, oldest first):
 *   4. FIFO (oldest sowing ready on or before targetDate).
 *   5. Nearest sowing (closest plantReadyDate to targetDate).
 */
function deductQueueFromPool(pool, queue, onTake, physicalPool = pool) {
  const applyTake = (sowing, state, amount) => {
    const take = Math.min(state.left, amount, sowing.remaining);
    if (take < 1) return;
    sowing.remaining -= take;
    state.left -= take;
    pushTake(state.takes, sowing, take);
    if (onTake) onTake(sowing, state.order, take);
  };

  // Pass 1: physical sowing, then Fresh, then own linked sowing(s)
  const states = queue.map((order) => {
    const state = { order, takes: [], left: order.plants };
    const orderId = String(order.orderId || "");
    for (const sowing of physicalPool) {
      if (state.left < 1) break;
      const stamped = sowing.physicalByOrder.get(orderId) || 0;
      if (stamped < 1) continue;
      applyTake(sowing, state, stamped);
    }
    for (const sowing of pool) {
      if (state.left < 1) break;
      if (sowing.remaining < 1 || !isFreshSowing(sowing)) continue;
      applyTake(sowing, state, state.left);
    }
    if (state.left > 0 && order.linkedCovers.length) {
      for (const src of order.linkedCovers) {
        if (state.left < 1) break;
        const srcBatchId = String(src?.batchId || "");
        const srcReq = String(src?.requestNumber || "");
        if (!srcBatchId && !srcReq) continue;
        const match = pool.find(
          (sowing) =>
            sowing.remaining > 0 &&
            ((srcBatchId && sowing.batchId === srcBatchId) || (srcReq && sowing.requestNumber === srcReq))
        );
        if (!match) continue;
        applyTake(match, state, intQty(src?.plants) || state.left);
      }
    }
    return state;
  });

  // Pass 2: FIFO (ready <= deliveryDate), then nearest sowing
  for (const state of states) {
    const targetDate = state.order.deliveryDate;
    if (state.left > 0) {
      for (const sowing of pool) {
        if (state.left < 1) break;
        if (sowing.remaining < 1) continue;
        if (sowing.plantReadyDate && targetDate && sowing.plantReadyDate > targetDate) continue;
        applyTake(sowing, state, state.left);
      }
    }
    if (state.left > 0) {
      const nearest = pool
        .filter((sowing) => sowing.remaining > 0)
        .sort(
          (a, b) =>
            dayDistance(a.plantReadyDate, targetDate) - dayDistance(b.plantReadyDate, targetDate) ||
            a.sowingDate.localeCompare(b.sowingDate) ||
            a.plantReadyDate.localeCompare(b.plantReadyDate) ||
            a.requestNumber.localeCompare(b.requestNumber)
        );
      for (const sowing of nearest) {
        if (state.left < 1) break;
        applyTake(sowing, state, state.left);
      }
    }
  }

  return states;
}

/** Plants already reserved on a sowing that is still in this variety's pool. */
function linkedPlantsOnPool(order, pool) {
  let sum = 0;
  for (const src of order?.linkedCovers || []) {
    const plants = intQty(src?.plants);
    if (plants < 1) continue;
    const batch = String(src?.batchId || "");
    const req = String(src?.requestNumber || "");
    const onPool = (pool || []).some(
      (sowing) => (batch && sowing.batchId === batch) || (req && sowing.requestNumber === req)
    );
    if (onPool) sum += plants;
  }
  return sum;
}

function physicalByOrderOf(row) {
  const totals = new Map();
  const rows = Array.isArray(row?.dispatchedOrders) ? row.dispatchedOrders : [];
  for (const item of rows) {
    const orderId = String(item?.orderId || "");
    const plants = intQty(item?.plants);
    if (!orderId || plants < 1) continue;
    totals.set(orderId, (totals.get(orderId) || 0) + plants);
  }
  return totals;
}

function normalizeSowing(row) {
  const remaining = intQty(row.virtualRemaining ?? row.remaining);
  return {
    entryId: String(row.entryId || row._id || ""),
    batchId: String(row.batchId || row.sourceBatchId || ""),
    requestNumber: row.requestNumber || "",
    sowingDate: coverYmd(row.sowingDate || row.sowDay),
    plantReadyDate: coverYmd(row.plantReadyDate),
    shedName: row.shedName || "",
    sowingName: String(row.sowingName || "").trim(),
    stockPlan: row.stockPlan === true,
    stockCount: row.stockCount === true,
    physicalByOrder: physicalByOrderOf(row),
    expectedReady: intQty(row.expectedReady),
    dispatchedPlants: intQty(row.dispatchedPlants),
    startRemaining: remaining,
    remaining,
    virtualOut: intQty(row.virtualOut),
    virtualOutOrders: Array.isArray(row.virtualOutOrders) ? [...row.virtualOutOrders] : [],
    virtualCover: 0,
    virtualCoverOrders: [],
  };
}

function normalizeOrder(row) {
  return {
    orderId: String(row.orderId || ""),
    orderNumber: row.orderNumber ?? "",
    farmerName: row.farmerName || "",
    deliveryDate: coverYmd(row.deliveryDate),
    bookingDate: coverYmd(row.bookingDate),
    plants: intQty(row.plants ?? row.total ?? row.booked),
    linkedCovers: Array.isArray(row.covers) ? row.covers : [],
  };
}

/**
 * Step 1: Virtual Out for DISPATCHED orders.
 * Physical dispatchedPlants stay on the sowing and do not remove this pass.
 * Priority: physical sowing -> Fresh -> own sowing -> FIFO -> nearest sowing.
 */
export function applyVirtualOut(dispatchedOrders, sowings) {
  const pool = sortPool((sowings || []).map(normalizeSowing));
  const anchors = pool.filter((row) => row.stockPlan);
  const source = anchors.length ? anchors : pool;
  const queue = sortOrders((dispatchedOrders || []).map(normalizeOrder).filter((o) => o.plants > 0));

  const states = deductQueueFromPool(
    source,
    queue,
    (sowing, order, take) => {
      sowing.virtualOut += take;
      sowing.virtualOutOrders.push({
        orderId: order.orderId,
        orderNumber: order.orderNumber,
        farmerName: order.farmerName,
        deliveryDate: order.deliveryDate,
        plants: take,
      });
    },
    pool
  );

  const outOrders = states.map(({ order, takes, left }) => {
    const { linkedCovers: _ignored, ...cleanOrder } = order;
    return { ...cleanOrder, short: left, outs: takes };
  });

  return {
    sowings: pool.map((row) => ({
      ...row,
      remaining: row.remaining,
      virtualRemaining: row.remaining,
    })),
    orders: outOrders,
    totalOut: pool.reduce((sum, row) => sum + row.virtualOut, 0),
  };
}

/**
 * Step 2: Cover open orders from sowings (after Virtual Out).
 * Priority: Fresh -> own sowing -> FIFO -> nearest sowing.
 * Unlinked orders whose deliveryDate >= today + plantReadyDays can still be sown fresh,
 * so they are excluded from deducting against existing sowing stock and returned with canSow: true.
 */
export function allocateVirtualCover(orders, sowings, options = {}) {
  const pool = sortPool((sowings || []).map(normalizeSowing));
  const queue = sortOrders((orders || []).map(normalizeOrder).filter((o) => o.plants > 0));
  const today = coverYmd(options.today);
  const readyDays = intQty(options.plantReadyDays);
  const sowableFrom = today && readyDays > 0 ? addDaysYmd(today, readyDays) : "";

  const toDeduct = [];
  const canSowList = [];
  for (const order of queue) {
    if (sowableFrom && order.linkedCovers.length === 0 && order.deliveryDate && order.deliveryDate >= sowableFrom) {
      const { linkedCovers: _ignored, ...cleanOrder } = order;
      canSowList.push({
        ...cleanOrder,
        short: order.plants,
        covers: [],
        canSow: true,
        sowBy: addDaysYmd(order.deliveryDate, -readyDays),
      });
    } else {
      toDeduct.push(order);
    }
  }

  const states = deductQueueFromPool(pool, toDeduct, (sowing, order, take) => {
    sowing.virtualCover += take;
    sowing.virtualCoverOrders.push({
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      farmerName: order.farmerName,
      deliveryDate: order.deliveryDate,
      plants: take,
    });
  });

  const deducted = states.map(({ order, takes, left }) => {
    const { linkedCovers: _ignored, ...cleanOrder } = order;
    // A cover already stored on a current sowing stays covered, even when
    // virtual out has used that sowing's physical remaining.
    const held = linkedPlantsOnPool(order, pool);
    const covered = Math.min(order.plants, Math.max(order.plants - left, held));
    return { ...cleanOrder, short: order.plants - covered, covers: takes, canSow: false };
  });

  const covered = sortOrders([...deducted, ...canSowList]);

  const perSowing = pool.map((row) => ({
    entryId: row.entryId,
    batchId: row.batchId,
    requestNumber: row.requestNumber,
    sowingDate: row.sowingDate,
    plantReadyDate: row.plantReadyDate,
    shedName: row.shedName,
    ...(row.sowingName ? { sowingName: row.sowingName } : {}),
    virtualOut: row.virtualOut,
    virtualRemaining: row.startRemaining,
    virtualCover: row.virtualCover,
    virtualExcess: row.remaining,
    virtualOutOrders: row.virtualOutOrders,
    virtualCoverOrders: row.virtualCoverOrders,
  }));

  return {
    orders: covered,
    left: pool.reduce((sum, row) => sum + row.remaining, 0),
    perSowing,
    balance: pool
      .filter((row) => row.remaining > 0)
      .map((row) => ({
        requestNumber: row.requestNumber,
        sowingDate: row.sowingDate,
        plantReadyDate: row.plantReadyDate,
        shedName: row.shedName,
        ...(row.sowingName ? { sowingName: row.sowingName } : {}),
        expectedReady: row.expectedReady,
        dispatchedPlants: row.dispatchedPlants,
        out: row.dispatchedPlants + row.virtualOut,
        virtualOut: row.virtualOut,
        virtualCover: row.virtualCover,
        virtualRemaining: row.startRemaining,
        plants: row.remaining,
      })),
  };
}

export function isMiniJumboName(name) {
  return /mini[\s_-]*jumb/i.test(String(name || ""));
}

function cardSowing(row) {
  const remaining = Math.trunc(Number(row.virtualRemaining ?? row.remaining) || 0);
  return {
    requestNumber: row.requestNumber || "",
    sowingName: String(row.sowingName || "").trim(),
    sowingDate: coverYmd(row.sowingDate || row.sowDay),
    plantReadyDate: coverYmd(row.plantReadyDate),
    shedName: row.shedName || "",
    ...(String(row.nurseryCode || "").trim()
      ? { nurseryCode: String(row.nurseryCode || "").trim().toUpperCase() }
      : {}),
    expectedReady: intQty(row.expectedReady),
    dispatchedPlants: intQty(row.dispatchedPlants),
    out: intQty(row.dispatchedPlants),
    remaining,
    plants: remaining,
    ...(row.gh === true ? { gh: true } : {}),
  };
}

/**
 * Book cards from physical remaining (expected ready minus plants already out).
 * Past and ready stock share one Ready card. Mini Jumbo stays on that card
 * as its own remaining. A later ready date stays on that day.
 */
export function remainingCards(sowings, today) {
  const todayKey = coverYmd(today);
  const ready = [];
  const future = new Map();
  for (const row of sowings || []) {
    const card = cardSowing(row);
    if (!card.remaining) continue;
    const pastOrReady = !card.plantReadyDate || !todayKey || card.plantReadyDate <= todayKey;
    if (isMiniJumboName(card.sowingName) || pastOrReady) {
      ready.push(card);
      continue;
    }
    const bucket = future.get(card.plantReadyDate) || [];
    bucket.push(card);
    future.set(card.plantReadyDate, bucket);
  }
  const cards = [];
  if (ready.length) {
    const miniJumbo = ready
      .filter((row) => isMiniJumboName(row.sowingName))
      .reduce((sum, row) => sum + row.remaining, 0);
    const remaining = ready
      .filter((row) => !isMiniJumboName(row.sowingName))
      .reduce((sum, row) => sum + row.remaining, 0);
    cards.push({
      key: "ready",
      label: "Ready",
      isReady: true,
      remaining,
      miniJumbo,
      sowings: ready,
    });
  }
  for (const [day, rows] of [...future.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    cards.push({
      key: day,
      label: day,
      isReady: false,
      remaining: rows.reduce((sum, row) => sum + row.remaining, 0),
      miniJumbo: 0,
      sowings: rows,
    });
  }
  return cards;
}

/**
 * Same cards as the Book screen, but each sowing contributes its excess:
 * expected ready − covered + covered out from another bed − other order out from this bed.
 * A short sowing borrows inside the plant's ready window before the cards are summed.
 */
function nurseryBookingLeft(row) {
  if (!String(row?.nurseryCode || "").trim()) return null;
  const sowed = intQty(row.plantsSowed);
  const covered = intQty(row.orderCoveredPlants);
  return Math.max(0, sowed - covered);
}

function preparedExcessRows(rows, adjustByBatch) {
  return (rows || []).map((row, index) => {
    const adjust = adjustByBatch?.get?.(String(row.batchId || "")) || {};
    const bookedLeft = nurseryBookingLeft(row);
    const fromEntry = row.bookableExcess;
    const excess =
      fromEntry != null && fromEntry !== ""
        ? intQty(fromEntry)
        : bookedLeft != null
          ? bookedLeft
          : batchBookableExcess(
      {
        plantsSowed: row.plantsSowed,
        destroyedPlants: row.destroyedPlants,
        orderCoveredPlants: row.orderCoveredPlants,
        sowingBufferPct: row.sowingBufferPct,
        noMortalityReserve: row.noMortalityReserve,
        mortalityMovedToExcess: row.mortalityMovedToExcess,
        excessMovedToMortality: row.excessMovedToMortality,
        plantsMarkedSellable: row.plantsMarkedSellable,
        isIrrelevant: false,
        keepReady: true,
        coveredOutFromOtherStock: adjust.coveredOutFromOtherStock || 0,
        otherOrderOutFromThisBed: adjust.otherOrderOutFromThisBed || 0,
      },
      row.sowingBufferPct || 0
          );
    return {
      ...row,
      id: row.batchId || row.requestNumber || String(index),
      readyYmd: coverYmd(row.plantReadyDate),
      excess,
    };
  });
}

export function excessDisplayCards(rows, today, adjustByBatch, window) {
  const borrowed = coverNegativeExcess(preparedExcessRows(rows, adjustByBatch), window || null);
  return remainingCards(
    borrowed.map((row) => ({ ...row, remaining: row.excess })),
    today
  );
}

/**
 * Book cards on the virtual-cover API: bookable excess minus open-order cover on that bed.
 * Virtual out (dispatched orders) is tracked separately and must not zero ready chips.
 */
export function excessCardsAfterVirtualCover(sowingRows, perSowing, today, adjustByBatch, window) {
  const byBatch = new Map();
  const byReq = new Map();
  const byEntry = new Map();
  for (const row of perSowing || []) {
    if (row.entryId) byEntry.set(String(row.entryId), row);
    if (row.batchId) byBatch.set(String(row.batchId), row);
    if (row.requestNumber) byReq.set(String(row.requestNumber), row);
  }
  const capped = (sowingRows || []).map((row) => {
    const per =
      (row.entryId && byEntry.get(String(row.entryId))) ||
      (row.batchId && byBatch.get(String(row.batchId))) ||
      (row.requestNumber && byReq.get(String(row.requestNumber)));
    const reserved = intQty(per?.virtualCover);
    const stamped =
      row.bookableExcess != null && row.bookableExcess !== ""
        ? intQty(row.bookableExcess)
        : batchBookableExcess(row, row.sowingBufferPct || 0);
    return {
      ...row,
      bookableExcess: Math.max(0, stamped - reserved),
    };
  });
  return excessDisplayCards(capped, today, adjustByBatch, window);
}
