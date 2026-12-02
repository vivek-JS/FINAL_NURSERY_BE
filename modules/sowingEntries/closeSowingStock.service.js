import mongoose from "mongoose";
import PlantSlot from "../../models/slots.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { findSowBatchForRequest } from "../../controllers/sowingCompleteHelpers.js";
import { setSowBatchIrrelevant } from "../../services/sowBatchIrrelevant.service.js";
import { planCloseStock } from "./closeSowingStockMath.js";

const FIGURES = [
  "bufferPlants",
  "sowingBufferPct",
  "noMortalityReserve",
  "excessPlants",
  "remainingPlants",
  "isIrrelevant",
  "mortalityMovedToExcess",
  "excessMovedToMortality",
];

function fail(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Entry id, sowing request id, or the batch id the shed app sends. */
export async function findSowingEntry(id) {
  const key = String(id || "").trim();
  if (!mongoose.Types.ObjectId.isValid(key)) return null;
  const oid = new mongoose.Types.ObjectId(key);
  return (
    (await SowingEntry.findById(oid)) ||
    (await SowingEntry.findOne({ sowingRequestId: oid })) ||
    (await SowingEntry.findOne({ sourceBatchId: oid }))
  );
}

async function syncBatch(entry) {
  if (!entry?.sowingRequestId) return;
  const found = await findSowBatchForRequest(entry.sowingRequestId);
  const batchId = found?.[0]?.batch?._id;
  if (!batchId) return;
  await PlantSlot.updateOne(
    { "subtypeSlots.slots.sowingBatches._id": batchId },
    {
      $set: {
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].bufferPlants": entry.bufferPlants,
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].sowingBufferPct": entry.sowingBufferPct,
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].noMortalityReserve": Boolean(
          entry.noMortalityReserve
        ),
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].excessPlants": entry.excessPlants,
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].isIrrelevant": Boolean(entry.isIrrelevant),
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].mortalityMovedToExcess":
          entry.mortalityMovedToExcess,
        "subtypeSlots.$[st].slots.$[sl].sowingBatches.$[b].excessMovedToMortality":
          entry.excessMovedToMortality,
      },
    },
    {
      arrayFilters: [
        { "st.slots.sowingBatches._id": batchId },
        { "sl.sowingBatches._id": batchId },
        { "b._id": batchId },
      ],
    }
  );
}

/** Count plants still on a sowing. Zero marks it old and moves the remainder into mortality. */
export async function closeSowingStock(id, plantsLeft) {
  const entry = await findSowingEntry(id);
  if (!entry) throw fail("Sowing not found", 404);
  if (entry.isIrrelevant) throw fail("This sowing is already old", 400);
  const plan = planCloseStock(entry.toObject(), plantsLeft);
  for (const key of FIGURES) {
    entry[key] = plan.entry[key];
  }
  await entry.save();
  await syncBatch(entry);
  return {
    entryId: String(entry._id),
    expected: plan.expected,
    plantsLeft: plan.plantsLeft,
    markedOld: plan.markOld,
    remainingPlants: entry.remainingPlants,
    bufferPlants: entry.bufferPlants,
  };
}

/** Second sowing on a load: mark it old and keep the leftover plant count. */
export async function finishSowingAfterLoad(id, plantsLeft, performedBy) {
  const entry = await findSowingEntry(id);
  if (!entry) throw fail("Sowing not found", 404);
  const left = Math.max(0, Math.floor(Number(plantsLeft) || 0));
  if (entry.sowingRequestId) {
    const rows = await findSowBatchForRequest(entry.sowingRequestId);
    const hit = rows[0];
    if (hit?.slotId && hit?.batch?._id && !hit.batch.isIrrelevant) {
      await setSowBatchIrrelevant({
        slotId: hit.slotId,
        batchId: hit.batch._id,
        isIrrelevant: true,
        performedBy,
      });
    }
  }
  await SowingEntry.updateOne(
    { _id: entry._id },
    { $set: { isIrrelevant: true, closedLeftoverPlants: left } }
  );
  return { entryId: String(entry._id), plantsLeft: left, markedOld: true };
}
