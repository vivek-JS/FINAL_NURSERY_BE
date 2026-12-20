import mongoose from "mongoose";
import Order from "../models/order.model.js";
import SowingEntry from "../models/sowingEntry.model.js";

const intQty = (v) => Math.max(0, Math.floor(Number(v) || 0));
const idStr = (v) => (v == null || v === "" ? "" : String(v?._id ?? v));

/** A short sowing can take free plants from ready dates this many days before. */
export const BORROW_DAYS_BEFORE = 3;
/** ...and this many days after. 5 Dec is covered by 2 Dec through 15 Dec. */
export const BORROW_DAYS_AFTER = 10;
/** Papaya. A 10 Dec delivery is covered from 5 Dec through 25 Dec. */
export const PAPAYA_DAYS_BEFORE = 5;
export const PAPAYA_DAYS_AFTER = 15;

export function nameKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

export function excessWindowForPlant(plantName) {
  if (nameKey(plantName) === "papaya") {
    return { daysBefore: PAPAYA_DAYS_BEFORE, daysAfter: PAPAYA_DAYS_AFTER };
  }
  return { daysBefore: BORROW_DAYS_BEFORE, daysAfter: BORROW_DAYS_AFTER };
}

/** One Excess line when both varieties exist on the same plant. */
export const PANDURANG_GH15_LABEL = "Pandurang + GH15";
export const TAIWAN_GH_LABEL = "Taiwan + GH Taiwan";

/** Booked variety first, ready-plants partner second. */
const VARIETY_PAIRS = [
  { booked: "pandurang", ready: "gh15", label: PANDURANG_GH15_LABEL },
  { booked: "taiwan", ready: "ghtaiwan", label: TAIWAN_GH_LABEL },
];

/** Greenhouse partner only. Plain Taiwan and the paired card stay unmarked. */
export function isGreenhouseSubtype(name) {
  const key = nameKey(name);
  return VARIETY_PAIRS.some((pair) => pair.ready === key);
}

export function isPandurangGh15Card(name) {
  const key = nameKey(name);
  return key === "pandurang" || key === "pandurang+gh15";
}

/** Plant + ready-variety keys already folded into a booked card, so stock-only rows stay hidden. */
export function foldedReadyVarietyKeys(rows) {
  const keys = new Set();
  for (const row of rows || []) {
    const key = nameKey(row?.subtypeName);
    const plantId = String(row?.plantId || "");
    for (const pair of VARIETY_PAIRS) {
      if (key === pair.booked || key === nameKey(pair.label)) keys.add(`${plantId}|${pair.ready}`);
    }
  }
  return keys;
}

function completePairs(list, nameOf) {
  const found = [];
  for (const pair of VARIETY_PAIRS) {
    const booked = list.find((row) => nameOf(row) === pair.booked);
    const ready = list.find((row) => nameOf(row) === pair.ready);
    if (booked && ready) found.push({ pair, booked, ready });
  }
  return found;
}

/**
 * Pandurang + GH 15, and Taiwan + GH Taiwan, are one card each.
 * Every other subtype stays on its own card.
 */
export function availableCardGroups(subtypes) {
  const list = Array.isArray(subtypes) ? subtypes : [];
  const pairs = completePairs(list, (row) => nameKey(row?.name));
  const used = new Set(pairs.flatMap((item) => [item.booked, item.ready]));
  const groups = pairs.map((item) => ({
    subtypeId: String(item.booked._id || ""),
    subtypeName: item.pair.label,
    plantReadyDays: item.booked.plantReadyDays,
    members: [item.booked, item.ready],
  }));
  for (const subtype of list) {
    if (used.has(subtype)) continue;
    groups.push({
      subtypeId: String(subtype?._id || ""),
      subtypeName: subtype?.name || "",
      plantReadyDays: subtype?.plantReadyDays,
      members: [subtype],
    });
  }
  return groups;
}

/** Fold each booked/ready pair into one line. Other rows stay as they are. */
export function pairPandurangRows(rows) {
  const byPlant = new Map();
  for (const row of rows || []) {
    const plantId = String(row?.plantId || "");
    const list = byPlant.get(plantId) || [];
    list.push(row);
    byPlant.set(plantId, list);
  }
  const paired = [];
  for (const list of byPlant.values()) {
    const pairs = completePairs(list, (row) => nameKey(row?.subtypeName));
    const used = new Set(pairs.flatMap((item) => [item.booked, item.ready]));
    for (const item of pairs) {
      paired.push({
        ...item.booked,
        subtypeName: item.pair.label,
        subtypeIds: [String(item.booked.subtypeId || ""), String(item.ready.subtypeId || "")].filter(Boolean),
        orders: [...(item.booked.orders || []), ...(item.ready.orders || [])],
      });
    }
    for (const row of list) {
      if (used.has(row)) continue;
      paired.push({
        ...row,
        subtypeIds: [String(row?.subtypeId || "")].filter(Boolean),
      });
    }
  }
  return paired;
}

function ymdUtc(ymd) {
  const match = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function addReadyDays(ymd, days) {
  const utc = ymdUtc(ymd);
  if (utc == null) return "";
  const date = new Date(utc);
  date.setUTCDate(date.getUTCDate() + Math.trunc(Number(days) || 0));
  return date.toISOString().slice(0, 10);
}

function dayDistance(a, b) {
  const left = ymdUtc(a);
  const right = ymdUtc(b);
  if (left == null || right == null) return Number.POSITIVE_INFINITY;
  return Math.round((left - right) / 86400000);
}

function byNearestReady(anchor) {
  return (a, b) => {
    const distance = Math.abs(dayDistance(a.readyYmd, anchor)) - Math.abs(dayDistance(b.readyYmd, anchor));
    if (distance) return distance;
    return a.readyYmd.localeCompare(b.readyYmd) || a._index - b._index;
  };
}

function rowsInWindow(items, readyYmd, { positiveOnly = false, except = null, daysBefore, daysAfter } = {}) {
  const before = Number.isFinite(Number(daysBefore)) ? Number(daysBefore) : BORROW_DAYS_BEFORE;
  const after = Number.isFinite(Number(daysAfter)) ? Number(daysAfter) : BORROW_DAYS_AFTER;
  const start = addReadyDays(readyYmd, -before);
  const end = addReadyDays(readyYmd, after);
  return items
    .filter(
      (row) =>
        row !== except &&
        row.readyYmd &&
        row.readyYmd >= start &&
        row.readyYmd <= end &&
        (!positiveOnly || row.excess > 0)
    )
    .sort(byNearestReady(readyYmd));
}

function addQty(map, id, plants) {
  if (!id || plants < 1) return;
  map.set(id, (map.get(id) || 0) + plants);
}

function bedIdOf(entry) {
  return idStr(entry?.sourceBatchId || entry?.batchId || entry?.bedId);
}

function onThisBed(source, entry) {
  const batchId = bedIdOf(entry);
  const sourceBatch = idStr(source?.batchId);
  if (batchId && sourceBatch) return sourceBatch === batchId;
  const requestId = idStr(entry?.sowingRequestId);
  const requestNumber = String(entry?.requestNumber || "");
  return (
    (requestId && idStr(source?.sowingRequestId) === requestId) ||
    (requestNumber && String(source?.requestNumber || "") === requestNumber)
  );
}

function coverMap(entry, ordersById) {
  const fromRows = new Map();
  for (const row of entry?.orderCovers || []) {
    addQty(fromRows, idStr(row?.orderId), intQty(row?.plants));
  }
  if (fromRows.size) return fromRows;
  const map = new Map();
  for (const rawId of entry?.linkedOrderIds || []) {
    const order = ordersById.get(idStr(rawId));
    if (!order) continue;
    const plants = (order.sowingCoverSources || [])
      .filter((source) => onThisBed(source, entry))
      .reduce((sum, source) => sum + intQty(source?.plants), 0);
    addQty(map, idStr(rawId), plants);
  }
  return map;
}

function outMap(entry) {
  const map = new Map();
  for (const row of entry?.dispatchedOrders || []) {
    addQty(map, idStr(row?.orderId), intQty(row?.plants));
  }
  return map;
}

function mergeMaps(into, from) {
  for (const [id, plants] of from) addQty(into, id, plants);
}

/**
 * Per bed: how much covered stock left from another bed, and how much
 * of this bed's out was not its own cover. Same plants are not counted twice.
 */
export function dispatchExcessAdjustments(entries, orders = []) {
  const ordersById = new Map((orders || []).map((order) => [idStr(order?._id), order]));
  const byBed = new Map();
  for (const entry of entries || []) {
    const bedId = bedIdOf(entry);
    if (!bedId) continue;
    if (!byBed.has(bedId)) byBed.set(bedId, { bedId, covers: new Map(), outs: new Map() });
    const bed = byBed.get(bedId);
    mergeMaps(bed.covers, coverMap(entry, ordersById));
    mergeMaps(bed.outs, outMap(entry));
  }

  const orderIds = new Set();
  for (const bed of byBed.values()) {
    for (const id of bed.covers.keys()) orderIds.add(id);
    for (const id of bed.outs.keys()) orderIds.add(id);
  }

  const result = new Map();
  const ensure = (bedId) => {
    if (!result.has(bedId)) {
      result.set(bedId, {
        coveredOutFromCoveredStock: 0,
        coveredOutFromOtherStock: 0,
        otherOrderOutFromThisBed: 0,
      });
    }
    return result.get(bedId);
  };

  for (const orderId of orderIds) {
    const coverBeds = [];
    const outBeds = [];
    for (const bed of byBed.values()) {
      const cover = bed.covers.get(orderId) || 0;
      const out = bed.outs.get(orderId) || 0;
      if (cover > 0) coverBeds.push({ bedId: bed.bedId, plants: cover });
      if (out > 0) outBeds.push({ bedId: bed.bedId, plants: out });
    }
    const coverByBed = new Map(coverBeds.map((row) => [row.bedId, row.plants]));
    const outByBed = new Map(outBeds.map((row) => [row.bedId, row.plants]));
    let foreign = 0;
    for (const row of outBeds) {
      const own = Math.min(coverByBed.get(row.bedId) || 0, row.plants);
      ensure(row.bedId).coveredOutFromCoveredStock += own;
      ensure(row.bedId).otherOrderOutFromThisBed += row.plants - own;
      foreign += row.plants - own;
    }
    const unconsumed = [];
    for (const row of coverBeds) {
      const left = row.plants - Math.min(row.plants, outByBed.get(row.bedId) || 0);
      if (left > 0) unconsumed.push({ bedId: row.bedId, plants: left });
    }
    unconsumed.sort((a, b) => a.bedId.localeCompare(b.bedId));
    for (const row of unconsumed) {
      if (foreign < 1) break;
      const give = Math.min(row.plants, foreign);
      ensure(row.bedId).coveredOutFromOtherStock += give;
      foreign -= give;
    }
  }
  return result;
}

/**
 * Move positive excess onto a negative sowing from the same variety.
 * Donors are ready from 3 days before through 10 days after. Nearest date first.
 * An equal distance uses the earlier date. A donor is not taken below zero.
 */
export function coverNegativeExcess(rows, window = null) {
  const items = (rows || []).map((row, index) => ({
    ...row,
    _index: index,
    excess: Math.trunc(Number(row?.excess) || 0),
    readyYmd: String(row?.readyYmd || ""),
  }));
  const shorts = items
    .filter((row) => row.excess < 0 && row.readyYmd)
    .sort(
      (a, b) =>
        a.readyYmd.localeCompare(b.readyYmd) ||
        String(a.id || "").localeCompare(String(b.id || "")) ||
        a._index - b._index
    );

  for (const short of shorts) {
    const donors = rowsInWindow(items, short.readyYmd, { positiveOnly: true, except: short, ...window });
    for (const donor of donors) {
      if (short.excess >= 0) break;
      const give = Math.min(donor.excess, -short.excess);
      donor.excess -= give;
      short.excess += give;
    }
  }
  return items.map(({ _index, ...row }) => row);
}

/**
 * An order that is not covered and not yet dispatched takes excess from sowings
 * ready 3 days before through 10 days after its delivery date. Nearest ready date
 * first. Anything the window cannot hold stays on the nearest sowing in that window.
 * Plants with no sowing in the window are returned as still open, keyed by slot.
 */
export function coverOpenOrders(rows, demands, window = null) {
  const items = (rows || []).map((row, index) => ({
    ...row,
    _index: index,
    excess: Math.trunc(Number(row?.excess) || 0),
    readyYmd: String(row?.readyYmd || ""),
  }));
  const placedBySlot = new Map();
  const queue = (demands || [])
    .map((demand) => ({
      ...demand,
      plants: intQty(demand?.plants),
      readyYmd: String(demand?.readyYmd || ""),
      slotId: String(demand?.slotId || ""),
    }))
    .filter((demand) => demand.plants > 0 && demand.readyYmd)
    .sort((a, b) => a.readyYmd.localeCompare(b.readyYmd) || String(a.id || "").localeCompare(String(b.id || "")));

  for (const demand of queue) {
    let need = demand.plants;
    for (const donor of rowsInWindow(items, demand.readyYmd, { positiveOnly: true, ...window })) {
      if (need < 1) break;
      const give = Math.min(donor.excess, need);
      donor.excess -= give;
      need -= give;
    }
    const nearest = rowsInWindow(items, demand.readyYmd, window || {})[0];
    if (need > 0 && nearest) {
      nearest.excess -= need;
      need = 0;
    }
    const placed = demand.plants - need;
    if (placed > 0 && demand.slotId) {
      placedBySlot.set(demand.slotId, (placedBySlot.get(demand.slotId) || 0) + placed);
    }
  }
  return {
    rows: items.map(({ _index, ...row }) => row),
    placedBySlot,
  };
}

/** Cover and out for every sowing of these plants, including old rows. */
export async function loadBedExcessAdjustments(plantIds) {
  const ids = [...new Set((plantIds || []).map(idStr).filter((id) => mongoose.Types.ObjectId.isValid(id)))].map(
    (id) => new mongoose.Types.ObjectId(id)
  );
  if (!ids.length) return new Map();
  const entries = await SowingEntry.find({ plantId: { $in: ids } })
    .select("sourceBatchId sowingRequestId requestNumber orderCovers dispatchedOrders linkedOrderIds")
    .lean();
  const needOrders = new Set();
  for (const entry of entries) {
    if ((entry.orderCovers || []).some((row) => intQty(row?.plants) > 0)) continue;
    for (const id of entry.linkedOrderIds || []) {
      const text = idStr(id);
      if (mongoose.Types.ObjectId.isValid(text)) needOrders.add(text);
    }
  }
  const orders = needOrders.size
    ? await Order.find({ _id: { $in: [...needOrders].map((id) => new mongoose.Types.ObjectId(id)) } })
        .select("sowingCoverSources")
        .lean()
    : [];
  return dispatchExcessAdjustments(entries, orders);
}

/** Sowing rows Available uses for excess. The slot batch sowed count is not the source. */
export async function loadBoardSowingEntries(plantIds) {
  const ids = [...new Set((plantIds || []).map(idStr).filter((id) => mongoose.Types.ObjectId.isValid(id)))].map(
    (id) => new mongoose.Types.ObjectId(id)
  );
  if (!ids.length) return [];
  return SowingEntry.find({ plantId: { $in: ids } })
    .select(
      "plantId subtypeId sourceBatchId plantsSowed destroyedPlants orderCoveredPlants plantReadyDate sowingBufferPct mortalityMovedToExcess excessMovedToMortality plantsMarkedSellable noMortalityReserve isIrrelevant"
    )
    .lean();
}
