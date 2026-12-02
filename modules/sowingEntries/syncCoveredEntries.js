import mongoose from "mongoose";
import PlantSlot from "../../models/slots.model.js";
import { upsertSowingEntryFromBatch } from "./saveSowingEntry.js";

function oid(value) {
  const text = String(value || "");
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
}

/** After excess cover or reverse, copy each live slot batch onto its sowing entry. */
export async function syncSowingEntriesForPicks(picks = [], session = null) {
  const ids = [];
  const seen = new Set();
  for (const pick of picks) {
    const batchId = oid(pick?.batchId);
    if (!batchId) continue;
    const key = String(batchId);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(batchId);
  }
  if (!ids.length) return;

  const agg = PlantSlot.aggregate([
    { $match: { "subtypeSlots.slots.sowingBatches._id": { $in: ids } } },
    { $unwind: "$subtypeSlots" },
    { $unwind: "$subtypeSlots.slots" },
    { $unwind: "$subtypeSlots.slots.sowingBatches" },
    { $match: { "subtypeSlots.slots.sowingBatches._id": { $in: ids } } },
    {
      $project: {
        slotId: "$subtypeSlots.slots._id",
        batch: "$subtypeSlots.slots.sowingBatches",
      },
    },
  ]);
  if (session) agg.session(session);
  const rows = await agg;
  for (const row of rows) {
    if (!row?.batch) continue;
    await upsertSowingEntryFromBatch(row.batch, row.slotId, session);
  }
}
