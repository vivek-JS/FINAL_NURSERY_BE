/**
 * Mannat SR202611090011 remaining 887 → 700.
 * RedMaxx: new Ready sowing of 1500, and the other open RedMaxx sowings marked irrelevant and old.
 * Melody is not touched.
 *
 *   node scripts/apply-mannat-redmaxx-stock.mjs
 *   node scripts/apply-mannat-redmaxx-stock.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { applyPlantsToLinkedSlots, pushEvent } from "../controllers/sowingCompleteHelpers.js";
import { toSowYmd } from "../controllers/sowingSlotReadyHelpers.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";
import { setSowBatchIrrelevant } from "../services/sowBatchIrrelevant.service.js";
import { applyStockFieldUpdates } from "../utility/slotStockTrail.js";
import { sowingEntryRemaining } from "../utility/safeZone.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const MANNAT_REQ = "SR202611090011";
const MANNAT_PLANTS = 700;
const REDMAXX_PLANTS = 1500;
const STOCK_DAY = "2026-12-03";
const SHED = "Office";
const READY_NOTE = "Stock count · redmaxx-ready · ready as of 03/12/2026. Sheet 1500.";
const REDMAXX_OLD = ["SR202610190018", "SR202610210005", "SR202610260008"];

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

function findBatch(plantSlot, batchId) {
  for (const st of plantSlot?.subtypeSlots || []) {
    for (const slot of st.slots || []) {
      const batch = slot.sowingBatches.id(batchId);
      if (batch) return { slot, batch };
    }
  }
  return null;
}

async function setMannat700(admin) {
  const entry = await SowingEntry.findOne({ requestNumber: MANNAT_REQ });
  if (!entry) throw new Error(`${MANNAT_REQ} missing`);
  const before = sowingEntryRemaining(entry.toObject());
  const plantSlot = await PlantSlot.findOne({
    "subtypeSlots.slots.sowingBatches._id": entry.sourceBatchId,
  });
  const found = plantSlot ? findBatch(plantSlot, entry.sourceBatchId) : null;
  if (!found) throw new Error(`${MANNAT_REQ} slot batch missing`);

  const slotBefore = {
    available: found.slot.availablePlants,
    excessive: found.slot.excessiveSowing?.plants,
    primarySowed: found.slot.primarySowed,
    plantsSowed: found.slot.plantsSowed,
    actualPlants: found.slot.actualPlants,
    booked: found.slot.totalBookedPlants,
  };

  if (!APPLY) {
    return { requestNumber: MANNAT_REQ, beforeRemaining: before, slotBefore, afterRemaining: MANNAT_PLANTS };
  }

  found.batch.plantsSowed = MANNAT_PLANTS;
  found.batch.bufferPlants = 0;
  found.batch.sowingBufferPct = 0;
  found.batch.mortalityPct = 0;
  found.batch.noMortalityReserve = true;
  found.batch.excessPlants = MANNAT_PLANTS;
  found.batch.shownExcess = MANNAT_PLANTS;
  found.batch.availablePlantsApplied = MANNAT_PLANTS;
  found.batch.actualPlantsApplied = MANNAT_PLANTS;
  found.batch.expectedMortalityApplied = 0;
  found.slot.primarySowed = MANNAT_PLANTS;
  found.slot.plantsSowed = MANNAT_PLANTS;
  if (!found.slot.excessiveSowing) found.slot.excessiveSowing = { packets: 0, plants: 0 };
  found.slot.excessiveSowing.plants = MANNAT_PLANTS;
  applyStockFieldUpdates(
    found.slot,
    { availablePlants: MANNAT_PLANTS, actualPlants: MANNAT_PLANTS, expectedMortality: 0 },
    admin?._id,
    `Stock count · ${MANNAT_REQ} remaining ${before} → ${MANNAT_PLANTS}`
  );
  await plantSlot.save({ validateBeforeSave: true });

  await SowingEntry.updateOne(
    { _id: entry._id },
    {
      $set: {
        plantsSowed: MANNAT_PLANTS,
        bufferPlants: 0,
        sowingBufferPct: 0,
        noMortalityReserve: true,
        remainingPlants: MANNAT_PLANTS,
        excessPlants: MANNAT_PLANTS,
        stockCount: true,
        isIrrelevant: false,
      },
    }
  );
  if (entry.sowingRequestId) {
    await SowingRequest.updateOne(
      { _id: entry.sowingRequestId },
      { $set: { sowedQuantity: MANNAT_PLANTS } }
    );
  }
  const saved = await SowingEntry.findById(entry._id).lean();
  return {
    requestNumber: MANNAT_REQ,
    beforeRemaining: before,
    afterRemaining: sowingEntryRemaining(saved),
    plantsSowed: saved.plantsSowed,
    excessPlants: saved.excessPlants,
    slotBefore,
  };
}

async function ensureRedmaxxReady(plant, subtype, admin) {
  const sowingName = sowingNameOf("Ready");
  const existing = await SowingRequest.findOne({ notes: READY_NOTE }).select("_id requestNumber").lean();
  if (!APPLY) {
    return { create: !existing, requestNumber: existing?.requestNumber || "(new)", plants: REDMAXX_PLANTS, sowingName };
  }
  let request = existing;
  if (!request) {
    const sowedAt = noonUtc(STOCK_DAY);
    const requestNumber = await SowingRequest.generateRequestNumber();
    request = new SowingRequest({
      requestNumber,
      plantId: plant._id,
      plantName: plant.name,
      subtypeId: subtype._id,
      subtypeName: subtype.name,
      packetsNeeded: 0,
      packetsRequested: 0,
      excessPackets: 0,
      conversionFactor: 1,
      unitName: "plants",
      status: "issued",
      requestedBy: admin._id,
      issuedBy: admin._id,
      issuedDate: sowedAt,
      notes: READY_NOTE,
      linkedSlotIds: [],
      linkedOrderIds: [],
      isExcessiveSowing: true,
      seedSource: "COMPANY",
      packetsFromCompany: 0,
      packetsFromRaising: 0,
      packetsIssued: 0,
      packetsUsed: 0,
      packetsReturned: 0,
      sowedQuantity: REDMAXX_PLANTS,
      shedName: SHED,
      completionNotes: READY_NOTE,
      completedBy: admin._id,
      sowingCompleted: true,
      sowingCompletedDate: sowedAt,
      sowingInProgress: false,
      remainingSowingNeeded: 0,
      completionEvents: [],
    });
    await applyPlantsToLinkedSlots(request, REDMAXX_PLANTS, {
      packetsUsed: 0,
      requestNumber,
      linkedOrderIds: [],
      isExcessiveSowing: true,
      shedName: SHED,
      sowedAt,
      plantReadyDays: 0,
      mortalityPct: 0,
      sowingName,
      readyPlants: true,
      readyPlantsReceived: true,
      resolveByReadyDate: true,
      userId: admin._id,
    });
    pushEvent(request, {
      type: "SOW_COMPLETED",
      by: admin._id,
      quantity: REDMAXX_PLANTS,
      unit: "plants",
      message: READY_NOTE,
      meta: { stockCount: true, sowDate: toSowYmd(sowedAt) },
    });
    await request.saveWithUniqueRequestNumber();
  }
  await SowingEntry.updateOne(
    { sowingRequestId: request._id },
    {
      $set: {
        stockCount: true,
        stockPlan: false,
        isIrrelevant: false,
        oldBatch: false,
        sowingName,
        plantsSowed: REDMAXX_PLANTS,
        orderCoveredPlants: 0,
        dispatchedPlants: 0,
        remainingPlants: REDMAXX_PLANTS,
        excessPlants: REDMAXX_PLANTS,
        noMortalityReserve: true,
        bufferPlants: 0,
        sowingBufferPct: 0,
        readyPlants: true,
        readyPlantsReceived: true,
        shedName: SHED,
      },
    }
  );
  const saved = await SowingEntry.findOne({ sowingRequestId: request._id })
    .select("requestNumber sowingName plantsSowed remainingPlants excessPlants plantReadyDate sowingDate")
    .lean();
  return { created: !existing, ...saved, afterRemaining: sowingEntryRemaining(saved) };
}

async function markRedmaxxOld(admin) {
  const entries = await SowingEntry.find({ requestNumber: { $in: REDMAXX_OLD } }).lean();
  const plan = [];
  for (const entry of entries) {
    const plantSlot = await PlantSlot.findOne({
      "subtypeSlots.slots.sowingBatches._id": entry.sourceBatchId,
    });
    const found = plantSlot ? findBatch(plantSlot, entry.sourceBatchId) : null;
    const slotId = found ? String(found.slot._id) : "";
    const batchCount = found ? found.slot.sowingBatches.length : 0;
    plan.push({
      requestNumber: entry.requestNumber,
      alreadyIrrelevant: Boolean(entry.isIrrelevant),
      slotId,
      batchId: String(entry.sourceBatchId || ""),
      batchCount,
      available: found?.slot.availablePlants ?? null,
      excessive: found?.slot.excessiveSowing?.plants ?? null,
    });
    if (!APPLY || entry.isIrrelevant || !found) continue;
    await setSowBatchIrrelevant({
      slotId,
      batchId: String(entry.sourceBatchId),
      isIrrelevant: true,
      performedBy: admin?._id,
    });
    const again = await PlantSlot.findOne({ "subtypeSlots.slots._id": found.slot._id });
    const slot = findBatch(again, entry.sourceBatchId)?.slot;
    if (slot && batchCount === 1) {
      if (!slot.excessiveSowing) slot.excessiveSowing = { packets: 0, plants: 0 };
      slot.excessiveSowing.plants = 0;
      applyStockFieldUpdates(
        slot,
        { availablePlants: 0 },
        admin?._id,
        `Sowing marked old · ${entry.requestNumber}`
      );
      await again.save({ validateBeforeSave: true });
    }
    await SowingEntry.updateOne(
      { _id: entry._id },
      { $set: { isIrrelevant: true, oldBatch: true, excessPlants: 0 } }
    );
  }
  return plan;
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);

  const plant = await PlantCms.findOne({ name: /water|tarbuj/i }).select("name subtypes._id subtypes.name");
  const subtype = (plant?.subtypes || []).find((row) => row.name === "RedMaxx");
  if (!subtype) throw new Error("RedMaxx missing");
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  const mannat = await setMannat700(admin);
  const ready = await ensureRedmaxxReady(plant, subtype, admin);
  const oldRows = await markRedmaxxOld(admin);
  console.log(JSON.stringify({ apply: APPLY, mannat, ready, oldRows }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
