/**
 * Simbha only. Keep the four regular sowings. Mark every other open Simbha sowing old.
 * Does not read or write Prachand or Candy.
 *
 *   node scripts/apply-simbha-sheet.mjs
 *   node scripts/apply-simbha-sheet.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantSlot from "../models/slots.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { setSowBatchIrrelevant } from "../services/sowBatchIrrelevant.service.js";
import { applyStockFieldUpdates } from "../utility/slotStockTrail.js";
import { sowingEntryRemaining } from "../utility/safeZone.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");

/** 19/11, 1/12, 4/12, and 10/12. 10/12 is not updated. */
const KEEP = new Set([
  "6b0025dcf2ca49dd181dd2b7",
  "6b0eb18cee033226802c3ee4",
  "6b12a8c8ee033226805e43cd",
  "6b1a7bd47de2c0387f49fe1d",
]);

function findBatch(plantSlot, batchId) {
  for (const st of plantSlot?.subtypeSlots || []) {
    for (const slot of st.slots || []) {
      const batch = slot.sowingBatches.id(batchId);
      if (batch) return { slot, batch };
    }
  }
  return null;
}

async function loadSlot(batchId) {
  if (!batchId) return null;
  const plantSlot = await PlantSlot.findOne({ "subtypeSlots.slots.sowingBatches._id": batchId });
  if (!plantSlot) return null;
  const found = findBatch(plantSlot, batchId);
  return found ? { plantSlot, ...found } : null;
}

async function markOld(entry, admin) {
  const located = await loadSlot(entry.sourceBatchId);
  if (APPLY && located && !entry.isIrrelevant) {
    await setSowBatchIrrelevant({
      slotId: String(located.slot._id),
      batchId: String(entry.sourceBatchId),
      isIrrelevant: true,
      performedBy: admin?._id,
    });
    if (located.slot.sowingBatches.length === 1) {
      const again = await PlantSlot.findOne({ "subtypeSlots.slots._id": located.slot._id });
      const slot = findBatch(again, entry.sourceBatchId)?.slot;
      if (slot) {
        if (!slot.excessiveSowing) slot.excessiveSowing = { packets: 0, plants: 0 };
        slot.excessiveSowing.plants = 0;
        applyStockFieldUpdates(
          slot,
          { availablePlants: 0 },
          admin?._id,
          `Sowing marked old · ${entry.requestNumber || entry.sowingName || "Simbha"}`
        );
        await again.save({ validateBeforeSave: true });
      }
    }
  }
  if (APPLY) {
    await SowingEntry.updateOne(
      { _id: entry._id },
      { $set: { isIrrelevant: true, oldBatch: true, excessPlants: 0 } }
    );
  }
  return {
    id: String(entry._id),
    req: entry.requestNumber || "",
    name: entry.sowingName || "",
    sow: entry.sowingDate || "",
    rem: sowingEntryRemaining(entry.toObject ? entry.toObject() : entry),
    excess: entry.excessPlants,
    hadSlot: Boolean(located),
  };
}

function brief(row) {
  return {
    id: String(row._id),
    req: row.requestNumber || "",
    name: row.sowingName || "",
    sow: row.sowingDate || "",
    sowed: row.plantsSowed || 0,
    excess: row.excessPlants || 0,
    irr: !!row.isIrrelevant,
  };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });

  const open = await SowingEntry.find({
    subtypeName: /^SImbha$/i,
    isIrrelevant: { $ne: true },
  });
  const missing = [...KEEP].filter((id) => !open.some((row) => String(row._id) === id));
  if (missing.length) throw new Error(`Kept Simbha sowing missing: ${missing.join(", ")}`);

  const drop = open.filter((row) => !KEEP.has(String(row._id)));
  const expected = new Set([
    "6b0568a1ee03322680f06682",
    "6afbef6264c7831d40c6094f",
    "6b0e9250ee033226802ae7b2",
  ]);
  const unexpected = drop.filter((row) => !expected.has(String(row._id)));
  if (unexpected.length || drop.length !== expected.size) {
    throw new Error(
      `Simbha drop set changed: ${drop.map((row) => row.requestNumber || row._id).join(", ")}`
    );
  }

  const oldRows = [];
  for (const row of drop) oldRows.push(await markOld(row, admin));

  const kept = await SowingEntry.find({ _id: { $in: [...KEEP] } }).lean();
  console.log(
    JSON.stringify(
      {
        apply: APPLY,
        kept: kept.map(brief),
        markOld: oldRows,
      },
      null,
      2
    )
  );
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
