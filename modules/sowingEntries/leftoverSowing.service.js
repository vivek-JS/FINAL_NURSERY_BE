import mongoose from "mongoose";
import PlantSlot from "../../models/slots.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { findSowBatchForRequest } from "../../controllers/sowingCompleteHelpers.js";
import { applyStockFieldUpdates } from "../../utility/slotStockTrail.js";
import AppError from "../../utility/appError.js";
import { sowBatchLeft } from "../../services/sowBatchDestroy.service.js";
import { laterSowings, restamp, withMarked, withSowed } from "./leftoverSowingMath.js";
import { sowDayFrom } from "./mapSowingEntry.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));
const signed = (value) => {
  const n = Math.trunc(Number(value) || 0);
  return Number.isFinite(n) ? n : 0;
};

const FIGURE_KEYS = [
  "plantsSowed",
  "sowingBufferPct",
  "bufferPlants",
  "noMortalityReserve",
  "excessPlants",
  "remainingPlants",
  "plantsTransferredOut",
  "plantsTransferredIn",
  "plantsMarkedSellable",
  "destroyedPlants",
];

function assignFigures(entry, next) {
  for (const key of FIGURE_KEYS) {
    if (next[key] !== undefined) entry[key] = next[key];
  }
}

function pushLog(entry, log) {
  if (!Array.isArray(entry.transferLog)) entry.transferLog = [];
  entry.transferLog.push(log);
}

async function loadEntry(id) {
  if (!mongoose.Types.ObjectId.isValid(String(id || ""))) {
    throw new AppError("Invalid entry id", 400);
  }
  const entry = await SowingEntry.findById(id);
  if (!entry) throw new AppError("Sowing entry not found", 404);
  if (entry.isIrrelevant) throw new AppError("This sowing is marked old", 400);
  return entry;
}

async function candidatesFor(entry) {
  const filter = {
    plantId: entry.plantId,
    _id: { $ne: entry._id },
    isIrrelevant: { $ne: true },
  };
  if (entry.subtypeId) filter.subtypeId = entry.subtypeId;
  return SowingEntry.find(filter)
    .select(
      "requestNumber plantName subtypeName sowingName plantReadyDate sowDay sowingDate plantsSowed bufferPlants sowingBufferPct noMortalityReserve orderCoveredPlants dispatchedPlants destroyedPlants plantsMarkedSellable mortalityMovedToExcess excessMovedToMortality isIrrelevant isMixBatch oldBatch"
    )
    .lean();
}

function publicNext(row) {
  if (!row) return null;
  const stamped = restamp(row);
  return {
    _id: String(row._id),
    requestNumber: row.requestNumber || "",
    plantName: row.plantName || "",
    subtypeName: row.subtypeName || "",
    plantReadyDate: row.plantReadyDate || "",
    sowingName: String(row.sowingName || "").trim(),
    sowingDate: row.sowDay || row.sowingDate || "",
    excessPlants: stamped.excessPlants,
    remainingPlants: stamped.remainingPlants,
  };
}

async function batchLocation(entry) {
  if (!entry?.sowingRequestId) return null;
  const found = await findSowBatchForRequest(entry.sowingRequestId);
  const hit = found?.[0];
  if (!hit?.batch?._id || !hit.slotId) return null;
  const batch = hit.batch;
  const remaining = restamp(entry.toObject ? entry.toObject() : entry).remainingPlants;
  const left = sowBatchLeft(batch);
  return {
    slotId: String(hit.slotId),
    batchId: String(batch._id),
    plantsSowed: int(batch.plantsSowed),
    destroyedPlants: int(batch.destroyedPlants),
    plantsLeft: Math.min(left, remaining),
    requestNumber: batch.requestNumber || entry.requestNumber || "",
    sowingDate: batch.sowingDate || "",
    shedName: batch.shedName || entry.shedName || "",
  };
}

export async function leftoverPreview(entryId) {
  const entry = await loadEntry(entryId);
  const stamped = restamp(entry.toObject());
  const later = laterSowings(entry, await candidatesFor(entry));
  const remaining = Math.max(0, stamped.remainingPlants - int(entry.plantsTransferredOut));
  return {
    remaining,
    excess: stamped.excessPlants,
    requestNumber: entry.requestNumber || "",
    plantReadyDate: entry.plantReadyDate || "",
    batch: await batchLocation(entry),
    next: publicNext(later[0]),
    later: later.map(publicNext),
  };
}

function takeQuantity(entry, plants) {
  const qty = int(plants);
  const remaining = restamp(entry.toObject()).remainingPlants;
  if (qty < 1) throw new AppError("Enter how many plants to move", 400);
  if (qty > remaining) throw new AppError(`Only ${remaining} plants are still here`, 400);
  return qty;
}

function logRow({ plants, direction, other, by }) {
  return {
    at: new Date(),
    by: by && mongoose.Types.ObjectId.isValid(String(by)) ? by : undefined,
    plants,
    direction,
    otherEntryId: other?._id || null,
    otherRequestNumber: other?.requestNumber || "",
  };
}

/**
 * Write batch figures and move slot available plants once per slot.
 * Negative moves run first so a later sowing on the same slot still gains stock.
 */
export async function applyLeftoverToSlots(updates, by) {
  const located = [];
  for (const update of updates) {
    const entry = update.entry;
    if (!entry?.sowingRequestId) continue;
    const found = await findSowBatchForRequest(entry.sowingRequestId);
    const hit = found?.[0];
    if (!hit?.batch?._id || !hit.slotId) continue;
    located.push({ ...update, slotId: String(hit.slotId), batchId: String(hit.batch._id) });
  }
  const bySlot = new Map();
  for (const row of located) {
    if (!bySlot.has(row.slotId)) bySlot.set(row.slotId, []);
    bySlot.get(row.slotId).push(row);
  }

  for (const [slotId, rows] of bySlot) {
    const plantSlot = await PlantSlot.findOne({ "subtypeSlots.slots._id": slotId });
    if (!plantSlot) continue;
    let slot = null;
    for (const subtype of plantSlot.subtypeSlots || []) {
      slot = subtype.slots.id(slotId);
      if (slot) break;
    }
    if (!slot) continue;

    const ordered = [...rows].sort((a, b) => signed(a.availableDelta) - signed(b.availableDelta));
    let available = int(slot.availablePlants);
    for (const row of ordered) {
      const batch = slot.sowingBatches.id(row.batchId);
      if (!batch) continue;
      const entry = row.entry;
      const before = int(batch.excessPlants);
      batch.plantsSowed = int(entry.plantsSowed);
      batch.sowingBufferPct = Number(entry.sowingBufferPct) || 0;
      batch.bufferPlants = int(entry.bufferPlants);
      batch.noMortalityReserve = Boolean(entry.noMortalityReserve);
      batch.excessPlants = int(entry.excessPlants);
      batch.shownExcess = int(entry.excessPlants);
      batch.plantsTransferredOut = int(entry.plantsTransferredOut);
      batch.plantsTransferredIn = int(entry.plantsTransferredIn);
      batch.plantsMarkedSellable = int(entry.plantsMarkedSellable);
      const last = (entry.transferLog || [])[entry.transferLog.length - 1];
      if (last) {
        batch.transferLog = batch.transferLog || [];
        batch.transferLog.push({
          at: last.at || new Date(),
          by: last.by,
          plants: int(last.plants),
          direction: last.direction,
          otherEntryId: last.otherEntryId || null,
          otherRequestNumber: last.otherRequestNumber || "",
        });
      }
      if (row.change) {
        batch.changeLog = batch.changeLog || [];
        batch.changeLog.push({
          at: new Date(),
          by: by && mongoose.Types.ObjectId.isValid(String(by)) ? by : undefined,
          kind: row.change.kind,
          plants: int(row.change.plants),
          excessBefore: before,
          excessAfter: int(entry.excessPlants),
          reason: row.change.reason || "",
        });
      }
      const delta = signed(row.availableDelta);
      batch.availablePlantsApplied = Math.max(0, int(batch.availablePlantsApplied) + delta);
      available = delta < 0 ? Math.max(0, available + delta) : available + delta;
    }
    applyStockFieldUpdates(
      slot,
      { availablePlants: available },
      by,
      ordered.map((row) => row.change?.reason).filter(Boolean).join(" · ") || "Leftover sowing"
    );
    await plantSlot.save({ validateBeforeSave: true });
  }
}

export async function transferRemaining(entryId, plants, by, targetEntryId) {
  const source = await loadEntry(entryId);
  const qty = takeQuantity(source, plants);
  const later = laterSowings(source, await candidatesFor(source));
  const wanted = String(targetEntryId || "");
  const next = wanted
    ? later.find((row) => String(row._id) === wanted) || null
    : later[0] || null;
  if (!next) {
    throw new AppError(
      wanted ? "Choose a later sowing of this variety" : "No later sowing of this variety",
      400
    );
  }
  const target = await SowingEntry.findById(next._id);
  if (!target || target.isIrrelevant) throw new AppError("No later sowing of this variety", 400);

  const sourceExcessBefore = int(source.excessPlants);
  const targetExcessBefore = int(target.excessPlants);
  const sourceNext = withSowed(source, int(source.plantsSowed) - qty);
  sourceNext.plantsTransferredOut = int(source.plantsTransferredOut) + qty;
  const targetNext = withSowed(target, int(target.plantsSowed) + qty);
  targetNext.plantsTransferredIn = int(target.plantsTransferredIn) + qty;
  assignFigures(source, sourceNext);
  assignFigures(target, targetNext);
  pushLog(source, logRow({ plants: qty, direction: "out", other: target, by }));
  pushLog(target, logRow({ plants: qty, direction: "in", other: source, by }));
  await source.save();
  await target.save();
  await applyLeftoverToSlots(
    [
      {
        entry: source,
        availableDelta: -qty,
        change: {
          kind: "TRANSFER_TO_NEXT",
          plants: qty,
          excessBefore: sourceExcessBefore,
          reason: `Transferred ${qty} to ${target.requestNumber || "the next sowing"}`,
        },
      },
      {
        entry: target,
        availableDelta: qty,
        change: {
          kind: "TRANSFER_FROM_PREV",
          plants: qty,
          excessBefore: targetExcessBefore,
          reason: `Received ${qty} from ${source.requestNumber || "an earlier sowing"}`,
        },
      },
    ],
    by
  );
  const stamped = restamp(target.toObject());
  return {
    plants: qty,
    sourceId: String(source._id),
    targetId: String(target._id),
    targetRequestNumber: target.requestNumber || "",
    targetExcess: stamped.excessPlants,
    sourceRemaining: restamp(source.toObject()).remainingPlants,
  };
}

export async function markSellable(entryId, plants, by) {
  const entry = await loadEntry(entryId);
  const qty = takeQuantity(entry, plants);
  const excessBefore = int(entry.excessPlants);
  const next = withMarked(entry, qty);
  assignFigures(entry, next);
  pushLog(entry, logRow({ plants: qty, direction: "sellable", other: null, by }));
  await entry.save();
  await applyLeftoverToSlots(
    [
      {
        entry,
        availableDelta: qty,
        change: {
          kind: "MARK_SELLABLE",
          plants: qty,
          excessBefore,
          reason: `Marked ${qty} leftover plants sellable`,
        },
      },
    ],
    by
  );
  return {
    plants: qty,
    entryId: String(entry._id),
    excess: restamp(entry.toObject()).excessPlants,
    remaining: restamp(entry.toObject()).remainingPlants,
  };
}

/** Extra plants found on this sowing. The mortality reserve stays as it was. */
export async function addSowingPlants(entryId, plants, by, reason) {
  const entry = await loadEntry(entryId);
  const qty = int(plants);
  if (qty < 1) throw new AppError("Enter how many plants to add", 400);
  const excessBefore = int(entry.excessPlants);
  const next = withSowed(entry, int(entry.plantsSowed) + qty);
  next.plantsTransferredIn = int(entry.plantsTransferredIn) + qty;
  entry.plantsTransferredIn = next.plantsTransferredIn;
  assignFigures(entry, next);
  pushLog(entry, logRow({ plants: qty, direction: "in", other: null, by }));
  await entry.save();
  await applyLeftoverToSlots(
    [
      {
        entry,
        availableDelta: qty,
        change: {
          kind: "WHATSAPP_EXCESS",
          plants: qty,
          excessBefore,
          reason: reason || `Added ${qty} plants`,
        },
      },
    ],
    by
  );
  const stamped = restamp(entry.toObject());
  return {
    plants: qty,
    entryId: String(entry._id),
    remaining: stamped.remainingPlants,
    sowed: int(entry.plantsSowed),
  };
}

/** Take plants back off a sowing that was increased. */
export async function removeSowingPlants(entryId, plants, by, reason) {
  const entry = await loadEntry(entryId);
  const qty = takeQuantity(entry, plants);
  const excessBefore = int(entry.excessPlants);
  const next = withSowed(entry, int(entry.plantsSowed) - qty);
  next.plantsTransferredOut = int(entry.plantsTransferredOut) + qty;
  entry.plantsTransferredOut = next.plantsTransferredOut;
  assignFigures(entry, next);
  pushLog(entry, logRow({ plants: qty, direction: "out", other: null, by }));
  await entry.save();
  await applyLeftoverToSlots(
    [
      {
        entry,
        availableDelta: -qty,
        change: {
          kind: "WHATSAPP_EXCESS",
          plants: qty,
          excessBefore,
          reason: reason || `Removed ${qty} plants`,
        },
      },
    ],
    by
  );
  const stamped = restamp(entry.toObject());
  return {
    plants: qty,
    entryId: String(entry._id),
    remaining: stamped.remainingPlants,
  };
}

async function findOldEntry(source) {
  const base = { oldBatch: true, isIrrelevant: { $ne: true }, plantId: source.plantId };
  let rows = source.subtypeId
    ? await SowingEntry.find({ ...base, subtypeId: source.subtypeId })
    : await SowingEntry.find(base);
  if (!rows.length && source.subtypeId) rows = await SowingEntry.find(base);
  const named = rows.filter((row) => /old|june|जुन/i.test(String(row.sowingName || "")));
  const pool = named.length ? named : rows;
  pool.sort((a, b) => int(b.remainingPlants) - int(a.remainingPlants));
  return pool[0] || null;
}

/** Take plants off this sowing and put them on the Old sowing of the same variety. */
export async function moveSowingPlantsToOld(entryId, plants, by) {
  const source = await loadEntry(entryId);
  if (source.oldBatch) throw new AppError("ही sowing आधीच जुनी आहे", 400);
  const qty = takeQuantity(source, plants);
  const old = await findOldEntry(source);
  if (!old) throw new AppError("या वाणाची जुनी sowing सापडली नाही", 400);

  const sourceExcessBefore = int(source.excessPlants);
  const targetExcessBefore = int(old.excessPlants);
  const sourceNext = withSowed(source, int(source.plantsSowed) - qty);
  sourceNext.plantsTransferredOut = int(source.plantsTransferredOut) + qty;
  source.plantsTransferredOut = sourceNext.plantsTransferredOut;
  const targetNext = withSowed(old, int(old.plantsSowed) + qty);
  targetNext.plantsTransferredIn = int(old.plantsTransferredIn) + qty;
  old.plantsTransferredIn = targetNext.plantsTransferredIn;
  assignFigures(source, sourceNext);
  assignFigures(old, targetNext);
  pushLog(source, logRow({ plants: qty, direction: "out", other: old, by }));
  pushLog(old, logRow({ plants: qty, direction: "in", other: source, by }));
  await source.save();
  await old.save();
  await applyLeftoverToSlots(
    [
      {
        entry: source,
        availableDelta: -qty,
        change: {
          kind: "TRANSFER_TO_OLD",
          plants: qty,
          excessBefore: sourceExcessBefore,
          reason: `Moved ${qty} to Old`,
        },
      },
      {
        entry: old,
        availableDelta: qty,
        change: {
          kind: "TRANSFER_FROM_SOWING",
          plants: qty,
          excessBefore: targetExcessBefore,
          reason: `Received ${qty} from ${source.requestNumber || source.sowingName || "a sowing"}`,
        },
      },
    ],
    by
  );
  return {
    plants: qty,
    sourceRemaining: restamp(source.toObject()).remainingPlants,
    targetRemaining: restamp(old.toObject()).remainingPlants,
    targetName: old.sowingName || "Old/June",
    targetEntryId: String(old._id),
  };
}

function foldBucketKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Mini Jumbo / Jumbo (and Marathi aliases) → canonical sowingName. */
export function canonicalNamedBucket(name) {
  const key = foldBucketKey(name);
  if (!key) return "";
  if (
    key === "mj" ||
    key === "mini jumbo" ||
    key === "minijumbo" ||
    key === "मिनि जम्बो" ||
    key === "मिनिजम्बो" ||
    /^mini\s*jumbo$/i.test(key) ||
    /^मिनि\s*जम्बो$/i.test(key)
  ) {
    return "Mini Jumbo";
  }
  if (key === "jumbo" || key === "जम्बो" || /^jumbo$/i.test(key) || /^जम्बो$/i.test(key)) {
    return "Jumbo";
  }
  return "";
}

function sameBucketName(a, b) {
  const left = canonicalNamedBucket(a) || foldBucketKey(a);
  const right = canonicalNamedBucket(b) || foldBucketKey(b);
  return Boolean(left && right && left === right);
}

async function findNamedSibling(source, targetName) {
  const sowDay = source.sowDay || sowDayFrom(source.sowingDate);
  const filter = {
    plantId: source.plantId,
    isIrrelevant: { $ne: true },
    _id: { $ne: source._id },
  };
  if (source.subtypeId) filter.subtypeId = source.subtypeId;
  const rows = await SowingEntry.find(filter);
  return (
    rows.find((row) => {
      const day = row.sowDay || sowDayFrom(row.sowingDate);
      if (sowDay && day && day !== sowDay) return false;
      if (sowDay && !day) return false;
      return sameBucketName(row.sowingName, targetName);
    }) || null
  );
}

async function createNamedSibling(source, targetName) {
  const sowDay = source.sowDay || sowDayFrom(source.sowingDate);
  const year = Number(String(sowDay || "").slice(0, 4));
  const entry = new SowingEntry({
    sourceBatchId: new mongoose.Types.ObjectId(),
    requestNumber: targetName,
    sowingName: targetName,
    plantId: source.plantId,
    plantName: source.plantName || "",
    subtypeId: source.subtypeId || null,
    subtypeName: source.subtypeName || "",
    shedName: source.shedName || "",
    year: Number.isFinite(year) && year > 2000 ? year : source.year || null,
    sowingDate: source.sowingDate || sowDay || "",
    sowDay: sowDay || "",
    plantReadyDate: source.plantReadyDate || source.sowingDate || sowDay || "",
    plantsSowed: 0,
    remainingPlants: 0,
    excessPlants: 0,
    noMortalityReserve: true,
    sowingBufferPct: 0,
    bufferPlants: 0,
    entryKind: "excess",
    dispatchedPlants: 0,
    isIrrelevant: false,
  });
  await entry.save();
  return entry;
}

/**
 * Move plants from this sowing into a named sibling (Mini Jumbo / Jumbo).
 * Creates the target on the same variety + sow day when missing.
 * Omit plants (or pass null) to move all remaining.
 */
export async function moveSowingPlantsToNamed(entryId, targetName, plants, by) {
  const canon = canonicalNamedBucket(targetName) || String(targetName || "").trim();
  if (!canon) throw new AppError("Target sowing name required", 400);
  const source = await loadEntry(entryId);
  if (sameBucketName(source.sowingName, canon)) {
    throw new AppError(`आधीच ${canon} आहे`, 400);
  }
  const remaining = restamp(source.toObject()).remainingPlants;
  const qty =
    plants == null || plants === ""
      ? remaining
      : takeQuantity(source, plants);
  if (qty < 1) throw new AppError("Enter how many plants to move", 400);

  let target = await findNamedSibling(source, canon);
  let created = false;
  if (!target) {
    target = await createNamedSibling(source, canon);
    created = true;
  }

  const sourceExcessBefore = int(source.excessPlants);
  const targetExcessBefore = int(target.excessPlants);
  const sourceNext = withSowed(source, int(source.plantsSowed) - qty);
  sourceNext.plantsTransferredOut = int(source.plantsTransferredOut) + qty;
  source.plantsTransferredOut = sourceNext.plantsTransferredOut;
  const targetNext = withSowed(target, int(target.plantsSowed) + qty);
  targetNext.plantsTransferredIn = int(target.plantsTransferredIn) + qty;
  target.plantsTransferredIn = targetNext.plantsTransferredIn;
  assignFigures(source, sourceNext);
  assignFigures(target, targetNext);
  pushLog(source, logRow({ plants: qty, direction: "out", other: target, by }));
  pushLog(target, logRow({ plants: qty, direction: "in", other: source, by }));
  await source.save();
  await target.save();
  await applyLeftoverToSlots(
    [
      {
        entry: source,
        availableDelta: -qty,
        change: {
          kind: "TRANSFER_TO_NAMED",
          plants: qty,
          excessBefore: sourceExcessBefore,
          reason: `Moved ${qty} to ${canon}`,
        },
      },
      {
        entry: target,
        availableDelta: qty,
        change: {
          kind: "TRANSFER_FROM_SOWING",
          plants: qty,
          excessBefore: targetExcessBefore,
          reason: `Received ${qty} from ${source.requestNumber || source.sowingName || "a sowing"}`,
        },
      },
    ],
    by
  );
  return {
    plants: qty,
    movedAll: plants == null || plants === "" || qty === remaining,
    sourceRemaining: restamp(source.toObject()).remainingPlants,
    targetRemaining: restamp(target.toObject()).remainingPlants,
    targetName: target.sowingName || canon,
    targetEntryId: String(target._id),
    created,
  };
}

/** Put dead plants back. Mortality goes down and stock goes up by the same number. */
export async function restoreSowingMortality(entryId, plants, by, reason) {
  const entry = await loadEntry(entryId);
  const have = int(entry.destroyedPlants);
  const qty = int(plants);
  if (qty < 1) throw new AppError("Enter how many plants to restore", 400);
  if (qty > have) throw new AppError(`Only ${have} dead plants can be restored`, 400);
  entry.destroyedPlants = have - qty;
  const stamped = restamp(entry.toObject());
  entry.excessPlants = stamped.excessPlants;
  entry.remainingPlants = stamped.remainingPlants;
  entry.bufferPlants = stamped.bufferPlants;
  await entry.save();
  await applyLeftoverToSlots(
    [
      {
        entry,
        availableDelta: qty,
        change: {
          kind: "WHATSAPP_EXCESS",
          plants: qty,
          excessBefore: int(entry.excessPlants),
          reason: reason || `Restored ${qty} plants`,
        },
      },
    ],
    by
  );
  return { plants: qty, remaining: restamp(entry.toObject()).remainingPlants };
}
