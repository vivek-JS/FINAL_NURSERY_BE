/**
 * Prachand sheet:
 * - Current Ready 26000 absorbs the 21120 Ready row → 47120.
 * - Keep 07 Nov, 19 Nov, Pingat Ready 4000, Pingat Chhota Cup 12000.
 * - Every other open Prachand sowing becomes irrelevant and old.
 *
 *   node scripts/apply-prachand-sheet.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantSlot from "../models/slots.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import { setSowBatchIrrelevant } from "../services/sowBatchIrrelevant.service.js";
import { applyStockFieldUpdates } from "../utility/slotStockTrail.js";
import { sowingEntryRemaining } from "../utility/safeZone.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");

const READY_ID = "6b0ed6f79a23c51ae775306a";
const NOV7_ID = "6b0ed6f79a23c51ae7753067";
const NOV19_ID = "6b002637f2ca49dd181dd45e";
const PINGAT_ID = "6b0564dcee03322680f045e3";
const CHHOTA_ID = "6b056f37ee03322680f092e0";
const MERGED_AWAY_ID = "6b0e684bee0332268029a495";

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

function paintBatch(batch, { sowed, excess, cover, noMort = true }) {
  batch.plantsSowed = sowed;
  batch.bufferPlants = 0;
  batch.sowingBufferPct = 0;
  batch.mortalityPct = 0;
  batch.noMortalityReserve = noMort;
  batch.excessPlants = excess;
  batch.shownExcess = excess;
  if (cover != null) batch.orderCoveredPlants = cover;
  batch.availablePlantsApplied = excess;
  batch.actualPlantsApplied = sowed;
  batch.expectedMortalityApplied = 0;
}

async function setEntryStock(entry, fields) {
  await SowingEntry.updateOne({ _id: entry._id }, { $set: fields });
  if (entry.sowingRequestId && fields.plantsSowed != null) {
    await SowingRequest.updateOne({ _id: entry.sowingRequestId }, { $set: { sowedQuantity: fields.plantsSowed } });
  }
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
          `Sowing marked old · ${entry.requestNumber || entry.sowingName || "Prachand"}`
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
    req: entry.requestNumber || "",
    name: entry.sowingName || "",
    rem: sowingEntryRemaining(entry.toObject ? entry.toObject() : entry),
    hadSlot: Boolean(located),
  };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });

  const open = await SowingEntry.find({
    plantName: /water/i,
    subtypeName: /^prachand$/i,
    isIrrelevant: { $ne: true },
  });
  const byId = new Map(open.map((row) => [String(row._id), row]));
  const ready = byId.get(READY_ID);
  const nov7 = byId.get(NOV7_ID);
  const nov19 = byId.get(NOV19_ID);
  const pingat = byId.get(PINGAT_ID);
  const chhota = byId.get(CHHOTA_ID);
  if (!ready || !nov7 || !nov19 || !pingat || !chhota) throw new Error("A Prachand row from the sheet is missing");

  const readyPlants = 47120;
  const pingatPlants = 4000;
  const chhotaOut = Number(chhota.dispatchedPlants) || 0;
  const chhotaSowed = 12000 + chhotaOut;

  const drop = open.filter((row) => !new Set([READY_ID, NOV7_ID, NOV19_ID, PINGAT_ID, CHHOTA_ID]).has(String(row._id)));

  if (APPLY) {
    const readySlot = await loadSlot(ready.sourceBatchId);
    if (readySlot) {
      paintBatch(readySlot.batch, { sowed: readyPlants, excess: readyPlants, cover: 0 });
      readySlot.slot.primarySowed = readyPlants;
      readySlot.slot.plantsSowed = readyPlants;
      if (!readySlot.slot.excessiveSowing) readySlot.slot.excessiveSowing = { packets: 0, plants: 0 };
      readySlot.slot.excessiveSowing.plants = readyPlants;
      applyStockFieldUpdates(
        readySlot.slot,
        { availablePlants: readyPlants, actualPlants: readyPlants, expectedMortality: 0 },
        admin?._id,
        "Stock count · Prachand Ready 26000 + 21120"
      );
      await readySlot.plantSlot.save({ validateBeforeSave: true });
    }
    await setEntryStock(ready, {
      sowingName: "Ready",
      plantsSowed: readyPlants,
      bufferPlants: 0,
      sowingBufferPct: 0,
      noMortalityReserve: true,
      orderCoveredPlants: 0,
      dispatchedPlants: 0,
      remainingPlants: readyPlants,
      excessPlants: readyPlants,
      stockCount: true,
      isIrrelevant: false,
      oldBatch: false,
    });

    const pingatSlot = await loadSlot(pingat.sourceBatchId);
    if (pingatSlot) {
      paintBatch(pingatSlot.batch, { sowed: pingatPlants, excess: pingatPlants, cover: 0 });
      if (!pingatSlot.slot.excessiveSowing) pingatSlot.slot.excessiveSowing = { packets: 0, plants: 0 };
      pingatSlot.slot.excessiveSowing.plants = pingatPlants;
      pingatSlot.slot.primarySowed = pingatPlants;
      pingatSlot.slot.plantsSowed = pingatPlants;
      applyStockFieldUpdates(
        pingatSlot.slot,
        { availablePlants: pingatPlants, actualPlants: pingatPlants, expectedMortality: 0 },
        admin?._id,
        "Stock count · Prachand Pingat Ready 4000"
      );
      await pingatSlot.plantSlot.save({ validateBeforeSave: true });
    }
    await setEntryStock(pingat, {
      sowingName: "Pingat Ready",
      plantsSowed: pingatPlants,
      bufferPlants: 0,
      sowingBufferPct: 0,
      noMortalityReserve: true,
      orderCoveredPlants: 0,
      remainingPlants: pingatPlants,
      excessPlants: pingatPlants,
      stockCount: true,
      isIrrelevant: false,
      oldBatch: false,
    });

    const chhotaSlot = await loadSlot(chhota.sourceBatchId);
    if (chhotaSlot) {
      paintBatch(chhotaSlot.batch, {
        sowed: chhotaSowed,
        excess: 12000,
        cover: Number(chhota.orderCoveredPlants) || 0,
      });
      if (!chhotaSlot.slot.excessiveSowing) chhotaSlot.slot.excessiveSowing = { packets: 0, plants: 0 };
      chhotaSlot.slot.excessiveSowing.plants = 12000;
      applyStockFieldUpdates(
        chhotaSlot.slot,
        { availablePlants: 12000, actualPlants: chhotaSowed, expectedMortality: 0 },
        admin?._id,
        "Stock count · Prachand Pingat Chhota Cup 12000"
      );
      await chhotaSlot.plantSlot.save({ validateBeforeSave: true });
    }
    await setEntryStock(chhota, {
      sowingName: "Pingat Chhota Cup",
      plantsSowed: chhotaSowed,
      bufferPlants: 0,
      sowingBufferPct: 0,
      noMortalityReserve: true,
      remainingPlants: 12000,
      excessPlants: 12000,
      stockCount: true,
      isIrrelevant: false,
      oldBatch: false,
    });

    const nov19Slot = await loadSlot(nov19.sourceBatchId);
    if (nov19Slot) {
      nov19Slot.batch.plantReadyDate = "09-12-2026";
      await nov19Slot.plantSlot.save({ validateBeforeSave: true });
    }
    await SowingEntry.updateOne({ _id: nov19._id }, { $set: { plantReadyDate: "09-12-2026" } });
  }

  const oldRows = [];
  for (const row of drop) oldRows.push(await markOld(row, admin));

  const keptIds = [READY_ID, NOV7_ID, NOV19_ID, PINGAT_ID, CHHOTA_ID];
  const kept = await SowingEntry.find({ _id: { $in: keptIds } }).lean();
  console.log(JSON.stringify({
    apply: APPLY,
    ready: readyPlants,
    mergedAway: MERGED_AWAY_ID,
    kept: kept.map((row) => ({
      req: row.requestNumber || "",
      name: row.sowingName || "",
      sow: row.sowingDate || "",
      ready: row.plantReadyDate || "",
      rem: sowingEntryRemaining(row),
      excess: row.excessPlants,
      irr: !!row.isIrrelevant,
    })),
    oldRows,
  }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
