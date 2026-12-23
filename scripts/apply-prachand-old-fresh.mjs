/**
 * Prachand only.
 * SR202611240021 → छोटा कप, 10000.
 * SR202611240003 → Old/June, 55250, still open.
 * Add Fresh, 57000.
 * Mark the other open Prachand rows old.
 * Leave SR202611200001 and SR202612050002 unchanged.
 * Does not read or write Simbha.
 *
 *   node scripts/apply-prachand-old-fresh.mjs
 *   node scripts/apply-prachand-old-fresh.mjs --apply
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

const CHHOTA_ID = "6b056f37ee03322680f092e0";
const OLD_ID = "6b0564dcee03322680f045e3";
const KEEP_NOV19 = "6b002637f2ca49dd181dd45e";
const KEEP_DEC6 = "6b1500afee033226806866a0";
const MARK_NOV7 = "6b0ed6f79a23c51ae7753067";
const MARK_READY = "6b0ed6f79a23c51ae775306a";
const FRESH_KEY = "prachand-fresh-57000";
const FRESH_PLANTS = 57000;
const FRESH_DAY = "2026-12-10";
const FRESH_DATE = "10-12-2026";

const KEEP_IDS = new Set([CHHOTA_ID, OLD_ID, KEEP_NOV19, KEEP_DEC6]);
const MARK_IDS = new Set([MARK_NOV7, MARK_READY]);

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

function assertPrachand(row, label) {
  if (!row) throw new Error(`${label} missing`);
  if (!/^prachand$/i.test(row.subtypeName || "")) throw new Error(`${label} is not Prachand`);
  if (/simbha|simba|candy/i.test(row.subtypeName || "")) throw new Error(`${label} is the wrong variety`);
}

async function setPlants(entry, { sowingName, plants, oldBatch }) {
  assertPrachand(entry, entry.requestNumber);
  if ((entry.orderCoveredPlants || 0) !== 0 || (entry.dispatchedPlants || 0) !== 0) {
    throw new Error(`${entry.requestNumber} has cover or out, so the plant count was not changed`);
  }
  const fields = {
    sowingName,
    plantsSowed: plants,
    remainingPlants: plants,
    excessPlants: plants,
    bufferPlants: 0,
    sowingBufferPct: 0,
    noMortalityReserve: true,
    stockCount: true,
    isIrrelevant: false,
    oldBatch,
  };
  if (APPLY) {
    await SowingEntry.updateOne({ _id: entry._id }, { $set: fields });
    if (entry.sowingRequestId) {
      await SowingRequest.updateOne({ _id: entry.sowingRequestId }, { $set: { sowedQuantity: plants } });
    }
  }
  return { req: entry.requestNumber, name: sowingName, plants, oldBatch };
}

async function markOld(entry, admin) {
  assertPrachand(entry, entry.requestNumber || String(entry._id));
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
    id: String(entry._id),
    req: entry.requestNumber || "",
    name: entry.sowingName || "",
    sow: entry.sowingDate || "",
    sowed: entry.plantsSowed || 0,
    hadSlot: Boolean(located),
  };
}

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

async function addFresh(sample, admin) {
  assertPrachand(sample, "Fresh template");
  const sowingName = sowingNameOf("Fresh");
  const notes = `Stock count · ${FRESH_KEY}`;
  let request = await SowingRequest.findOne({ notes, subtypeName: /^prachand$/i })
    .select("_id requestNumber")
    .lean();
  if (!APPLY) {
    return { name: sowingName, plants: FRESH_PLANTS, day: FRESH_DATE, exists: Boolean(request) };
  }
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
  if (!/^prachand$/i.test(saved?.subtypeName || "")) throw new Error("Fresh row was not Prachand");
  return saved;
}

function brief(row) {
  return {
    req: row.requestNumber || "",
    name: sowingNameOf(row.sowingName),
    sow: row.sowingDate || "",
    ready: row.plantReadyDate || "",
    sowed: row.plantsSowed || 0,
    rem: row.remainingPlants || 0,
    excess: row.excessPlants || 0,
    cover: row.orderCoveredPlants || 0,
    out: row.dispatchedPlants || 0,
    old: !!row.isIrrelevant,
  };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  const open = await SowingEntry.find({
    subtypeName: /^prachand$/i,
    isIrrelevant: { $ne: true },
  });
  const ids = new Set(open.map((row) => String(row._id)));
  const expected = new Set([...KEEP_IDS, ...MARK_IDS]);
  const missing = [...expected].filter((id) => !ids.has(id));
  const extra = [...ids].filter((id) => !expected.has(id));
  if (missing.length || extra.length || open.length !== expected.size) {
    throw new Error(
      `Open Prachand set changed. missing=${missing.join(",") || "-"} extra=${extra.join(",") || "-"}`
    );
  }

  const byId = new Map(open.map((row) => [String(row._id), row]));
  const chhota = byId.get(CHHOTA_ID);
  const oldRow = byId.get(OLD_ID);
  if (chhota.requestNumber !== "SR202611240021") throw new Error("Chhota request number changed");
  if (oldRow.requestNumber !== "SR202611240003") throw new Error("Old request number changed");
  if (byId.get(KEEP_NOV19).requestNumber !== "SR202611200001") throw new Error("19 Nov request changed");
  if (byId.get(KEEP_DEC6).requestNumber !== "SR202612050002") throw new Error("6 Dec request changed");

  const renamed = [
    await setPlants(chhota, { sowingName: sowingNameOf("छोटा कप"), plants: 10000, oldBatch: false }),
    await setPlants(oldRow, { sowingName: sowingNameOf("Old"), plants: 55250, oldBatch: true }),
  ];
  const fresh = await addFresh(chhota, admin);
  const marked = [];
  for (const id of MARK_IDS) marked.push(await markOld(byId.get(id), admin));

  const after = await SowingEntry.find({
    subtypeName: /^prachand$/i,
    isIrrelevant: { $ne: true },
  })
    .select(
      "requestNumber sowingName sowingDate plantReadyDate plantsSowed remainingPlants excessPlants orderCoveredPlants dispatchedPlants isIrrelevant"
    )
    .lean();
  const kept = await SowingEntry.find({ _id: { $in: [KEEP_NOV19, KEEP_DEC6] } })
    .select("requestNumber plantsSowed remainingPlants excessPlants orderCoveredPlants dispatchedPlants isIrrelevant")
    .lean();

  console.log(JSON.stringify({ apply: APPLY, renamed, fresh, marked, open: after.map(brief), kept: kept.map(brief) }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
