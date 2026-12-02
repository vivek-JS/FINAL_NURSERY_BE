import mongoose from "mongoose";
import SowingEntry from "../../models/sowingEntry.model.js";
import { fmtDDMMYYYY } from "../../controllers/sowingSlotReadyHelpers.js";
import { sellablePlantsOf } from "../../services/sowBatchStock.service.js";
import { findSowingEntry } from "./closeSowingStock.service.js";
import { sowDayFrom } from "./mapSowingEntry.js";
import {
  mixInflow,
  mixSourcesFrom,
  mixTotals,
  planMixRemainder,
} from "./mixRemainderMath.js";

function fail(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function todayStamp() {
  return fmtDDMMYYYY(new Date());
}

/** Plants the shed can still take, after earlier mix moves. */
function availableOf(entry) {
  const sellable = sellablePlantsOf({
    plantsSowed: entry.plantsSowed,
    destroyedPlants: entry.destroyedPlants,
    bufferPlants: entry.bufferPlants,
    sowingBufferPct: entry.sowingBufferPct,
    noMortalityReserve: entry.noMortalityReserve,
    isIrrelevant: entry.isIrrelevant,
    mortalityMovedToExcess: entry.mortalityMovedToExcess,
    excessMovedToMortality: entry.excessMovedToMortality,
  });
  const dispatched = Math.max(0, Math.floor(Number(entry.dispatchedPlants) || 0));
  const moved = Math.max(0, Math.floor(Number(entry.plantsTransferredOut) || 0));
  return Math.max(0, sellable - dispatched - moved);
}

async function findMix(source) {
  return SowingEntry.findOne({
    plantId: source.plantId,
    subtypeId: source.subtypeId || null,
    isIrrelevant: { $ne: true },
    $or: [
      { isMixBatch: true },
      { oldBatch: true },
      { requestNumber: { $in: ["Old", "Mix", "Mix sowing"] } },
    ],
  });
}

function arrivalFrom(source, plants) {
  return mixInflow({
    at: new Date(),
    plants,
    sowingDate: source.sowingDate || source.sowDay || "",
    requestNumber: source.requestNumber || "",
    sourceEntryId: source._id,
    sourceBatchId: source.sourceBatchId,
  });
}

function rememberArrival(entry, inflow) {
  if (!Array.isArray(entry.transferLog)) entry.transferLog = [];
  entry.transferLog.push({
    at: inflow.at,
    plants: inflow.plants,
    direction: "in",
    otherEntryId: inflow.sourceEntryId || null,
    otherRequestNumber: inflow.requestNumber || "",
  });
}

async function createMix(source, plants, inflow, today) {
  const sowDay = sowDayFrom(today);
  const year = Number(String(sowDay).slice(0, 4));
  const entry = new SowingEntry({
    sourceBatchId: new mongoose.Types.ObjectId(),
    requestNumber: "Mix sowing",
    plantId: source.plantId,
    plantName: source.plantName || "",
    subtypeId: source.subtypeId || null,
    subtypeName: source.subtypeName || "",
    shedName: source.shedName || "",
    year: Number.isFinite(year) && year > 2000 ? year : null,
    sowingDate: today,
    sowDay,
    plantReadyDate: today,
    out: today,
    plantsSowed: plants,
    excessPlants: plants,
    remainingPlants: plants,
    plantsTransferredIn: plants,
    noMortalityReserve: true,
    sowingBufferPct: 0,
    bufferPlants: 0,
    entryKind: "excess",
    isMixBatch: true,
    oldBatch: true,
    mixInflows: [inflow],
    mixSources: mixSourcesFrom([inflow]),
    dispatchedPlants: 0,
    isIrrelevant: false,
  });
  rememberArrival(entry, inflow);
  await entry.save();
  return entry;
}

function storedInflows(mix) {
  const rows = Array.isArray(mix.mixInflows) ? [...mix.mixInflows] : [];
  if (rows.length) return rows;
  return String(mix.mixSources || "")
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => mixInflow({ requestNumber: part }));
}

async function addToMix(mix, plants, inflow, today) {
  const next = mixTotals({
    existingPlants: mix.plantsSowed,
    add: plants,
    inflows: storedInflows(mix),
    inflow,
  });
  mix.plantsSowed = next.plants;
  mix.excessPlants = next.plants;
  mix.remainingPlants = Math.max(
    0,
    next.plants - Math.max(0, Math.floor(Number(mix.dispatchedPlants) || 0))
  );
  mix.plantsTransferredIn =
    Math.max(0, Math.floor(Number(mix.plantsTransferredIn) || 0)) + plants;
  mix.mixInflows = next.inflows;
  mix.mixSources = next.sources;
  mix.plantReadyDate = today;
  mix.out = today;
  mix.requestNumber = "Mix sowing";
  mix.isMixBatch = true;
  mix.oldBatch = true;
  mix.noMortalityReserve = true;
  mix.sowingBufferPct = 0;
  mix.bufferPlants = 0;
  rememberArrival(mix, inflow);
  await mix.save();
  return mix;
}

/**
 * Move a counted remainder off a sowing and onto the one ready mix batch
 * for that variety. The mix batch's out date is today. Each source sowing
 * is kept on the mix batch with the plants that came from it.
 */
export async function mixSowingRemainder(id, plants) {
  const source = await findSowingEntry(id);
  if (!source) throw fail("Sowing not found", 404);
  if (source.isIrrelevant) throw fail("This sowing is already old", 400);
  if (source.isMixBatch) throw fail("This sowing is already the mix batch", 400);

  const plan = planMixRemainder({ available: availableOf(source), plants });
  const inflow = arrivalFrom(source, plan.plants);
  const today = todayStamp();
  const existing = await findMix(source);
  const mix = existing
    ? await addToMix(existing, plan.plants, inflow, today)
    : await createMix(source, plan.plants, inflow, today);

  source.plantsTransferredOut =
    Math.max(0, Math.floor(Number(source.plantsTransferredOut) || 0)) + plan.takenFromSource;
  source.remainingPlants = plan.sourceLeft;
  if (!Array.isArray(source.transferLog)) source.transferLog = [];
  source.transferLog.push({
    at: inflow.at,
    plants: plan.takenFromSource,
    direction: "out",
    otherEntryId: mix._id,
    otherRequestNumber: "Mix sowing",
  });
  if (plan.markOld) {
    source.isIrrelevant = true;
    source.excessPlants = 0;
    source.remainingPlants = 0;
  }
  await source.save();

  return {
    entryId: String(source._id),
    mixEntryId: String(mix._id),
    created: !existing,
    plants: plan.plants,
    sources: mix.mixSources,
    inflows: (mix.mixInflows || []).map((row) => ({
      plants: row.plants,
      sowingDate: row.sowingDate || "",
      requestNumber: row.requestNumber || "",
      sourceEntryId: row.sourceEntryId ? String(row.sourceEntryId) : "",
    })),
    sourceMarkedOld: plan.markOld,
    sourceLeft: plan.sourceLeft,
  };
}
