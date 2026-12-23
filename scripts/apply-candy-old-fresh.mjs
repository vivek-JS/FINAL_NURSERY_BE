/**
 * Candy only. Two open sowings: Old/June 4500 and Fresh 34500.
 * Marks the open Ready row old. Does not read or write Prachand or Simbha.
 *
 *   node scripts/apply-candy-old-fresh.mjs
 *   node scripts/apply-candy-old-fresh.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantSlot from "../models/slots.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";
import { setSowBatchIrrelevant } from "../services/sowBatchIrrelevant.service.js";
import { applyStockFieldUpdates } from "../utility/slotStockTrail.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const OLD_ID = "6b0568a3ee03322680f066c0";
const READY_ID = "6b0568a3ee03322680f066ca";
const FRESH_KEY = "candy-fresh-34500";
const FRESH_PLANTS = 34500;
const OLD_PLANTS = 4500;
const FRESH_DAY = "2026-12-10";
const FRESH_DATE = "10-12-2026";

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

function assertCandy(row, label) {
  if (!row) throw new Error(`${label} missing`);
  if (!/^candy$/i.test(row.subtypeName || "")) throw new Error(`${label} is not Candy`);
}

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

async function setOld(entry) {
  assertCandy(entry, entry.requestNumber);
  if (entry.requestNumber !== "SR202611240014") throw new Error("Candy Old request changed");
  if ((entry.orderCoveredPlants || 0) !== 0 || (entry.dispatchedPlants || 0) !== 0) {
    throw new Error("Candy Old has cover or out");
  }
  const sowingName = sowingNameOf("Old");
  const fields = {
    sowingName,
    plantsSowed: OLD_PLANTS,
    remainingPlants: OLD_PLANTS,
    excessPlants: OLD_PLANTS,
    bufferPlants: 0,
    sowingBufferPct: 0,
    noMortalityReserve: true,
    stockCount: true,
    isIrrelevant: false,
    oldBatch: true,
  };
  if (APPLY) {
    await SowingEntry.updateOne({ _id: entry._id }, { $set: fields });
    if (entry.sowingRequestId) {
      await SowingRequest.updateOne({ _id: entry.sowingRequestId }, { $set: { sowedQuantity: OLD_PLANTS } });
    }
  }
  return { req: entry.requestNumber, name: sowingName, plants: OLD_PLANTS };
}

async function markOld(entry, admin) {
  assertCandy(entry, entry.requestNumber || String(entry._id));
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
          `Sowing marked old · ${entry.requestNumber || entry.sowingName || "Candy"}`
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
    sowed: entry.plantsSowed || 0,
    hadSlot: Boolean(located),
  };
}

async function addFresh(sample, admin) {
  assertCandy(sample, "Fresh template");
  const sowingName = sowingNameOf("Fresh");
  const notes = `Stock count · ${FRESH_KEY}`;
  let request = await SowingRequest.findOne({ notes, subtypeName: /^candy$/i }).select("_id requestNumber").lean();
  if (!APPLY) return { name: sowingName, plants: FRESH_PLANTS, day: FRESH_DATE, exists: Boolean(request) };
  if (!request) {
    const sowedAt = noonUtc(FRESH_DAY);
    const doc = new SowingRequest({
      requestNumber: await SowingRequest.generateRequestNumber(),
      plantId: sample.plantId,
      plantName: sample.plantName,
      subtypeId: sample.subtypeId,
      subtypeName: sample.subtypeName,
      packetsNeeded: 0,
      packetsRequested: 0,
      excessPackets: 0,
      conversionFactor: 1,
      unitName: "plants",
      status: "issued",
      requestedBy: admin._id,
      issuedBy: admin._id,
      issuedDate: sowedAt,
      notes,
      linkedSlotIds: [],
      linkedOrderIds: [],
      isExcessiveSowing: true,
      seedSource: "COMPANY",
      packetsFromCompany: 0,
      packetsFromRaising: 0,
      packetsIssued: 0,
      packetsUsed: 0,
      packetsReturned: 0,
      sowedQuantity: FRESH_PLANTS,
      shedName: sample.shedName || "",
      completionNotes: notes,
      completedBy: admin._id,
      sowingCompleted: true,
      sowingCompletedDate: sowedAt,
      sowingInProgress: false,
      remainingSowingNeeded: 0,
    });
    await doc.saveWithUniqueRequestNumber();
    request = { _id: doc._id, requestNumber: doc.requestNumber };
  }
  const fields = {
    sourceBatchId: new mongoose.Types.ObjectId(),
    sowingRequestId: request._id,
    requestNumber: request.requestNumber,
    sowingName,
    plantId: sample.plantId,
    plantName: sample.plantName,
    subtypeId: sample.subtypeId,
    subtypeName: sample.subtypeName,
    shedName: sample.shedName || "",
    year: 2026,
    sowingDate: FRESH_DATE,
    sowDay: FRESH_DAY,
    plantReadyDate: FRESH_DATE,
    out: FRESH_DATE,
    plantsSowed: FRESH_PLANTS,
    orderCoveredPlants: 0,
    sowingBufferPct: 0,
    bufferPlants: 0,
    excessPlants: FRESH_PLANTS,
    noMortalityReserve: true,
    entryKind: "sowing",
    oldBatch: false,
    isIrrelevant: false,
    stockCount: true,
    stockPlan: false,
    remainingPlants: FRESH_PLANTS,
    dispatchedPlants: 0,
    readyPlants: false,
    readyPlantsReceived: true,
  };
  const existing = await SowingEntry.findOne({ sowingRequestId: request._id }).select("_id").lean();
  if (existing) {
    delete fields.sourceBatchId;
    await SowingEntry.updateOne({ _id: existing._id }, { $set: fields });
  } else {
    await SowingEntry.create(fields);
  }
  const saved = await SowingEntry.findOne({ sowingRequestId: request._id })
    .select("requestNumber sowingName plantsSowed remainingPlants excessPlants isIrrelevant subtypeName")
    .lean();
  if (!/^candy$/i.test(saved?.subtypeName || "")) throw new Error("Fresh row was not Candy");
  return saved;
}

function brief(row) {
  return {
    req: row.requestNumber || "",
    name: sowingNameOf(row.sowingName),
    sowed: row.plantsSowed || 0,
    rem: row.remainingPlants || 0,
    excess: row.excessPlants || 0,
    old: !!row.isIrrelevant,
  };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  const open = await SowingEntry.find({ subtypeName: /^candy$/i, isIrrelevant: { $ne: true } });
  if (open.length !== 1 || String(open[0]._id) !== READY_ID || open[0].requestNumber !== "SR202611240015") {
    throw new Error(`Open Candy set changed: ${open.map((row) => row.requestNumber || row._id).join(", ")}`);
  }
  const oldRow = await SowingEntry.findById(OLD_ID);
  assertCandy(oldRow, "Old");
  const fresh = await addFresh(oldRow, admin);
  const oldSaved = await setOld(oldRow);
  const marked = await markOld(open[0], admin);
  const after = await SowingEntry.find({ subtypeName: /^candy$/i, isIrrelevant: { $ne: true } })
    .select("requestNumber sowingName plantsSowed remainingPlants excessPlants isIrrelevant")
    .lean();
  console.log(JSON.stringify({ apply: APPLY, old: oldSaved, fresh, marked, open: after.map(brief) }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
