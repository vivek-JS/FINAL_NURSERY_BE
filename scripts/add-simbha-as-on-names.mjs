/**
 * Add two named Simbha rows so the sowing list shows the name instead of a date.
 * Does not change the four regular sowings, Prachand, or Candy.
 *
 *   node scripts/add-simbha-as-on-names.mjs
 *   node scripts/add-simbha-as-on-names.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const KEEP_SOWINGS = [
  "6b0025dcf2ca49dd181dd2b7",
  "6b0eb18cee033226802c3ee4",
  "6b12a8c8ee033226805e43cd",
  "6b1a7bd47de2c0387f49fe1d",
];

const ROWS = [
  {
    key: "simbha-fresh-as-on-10-12",
    sowingName: "Fresh as on 10/12",
    plants: 11000,
    sowingDate: "10-12-2026",
    sowDay: "2026-12-10",
    oldBatch: false,
  },
  {
    key: "simbha-old-as-on-09-12",
    sowingName: "Old as on 09/12",
    plants: 21500,
    sowingDate: "09-12-2026",
    sowDay: "2026-12-09",
    oldBatch: true,
  },
];

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

async function ensureRow(row, sample, admin) {
  const sowingName = sowingNameOf(row.sowingName);
  const notes = `Stock count · ${row.key}`;
  let request = await SowingRequest.findOne({ notes }).select("_id requestNumber").lean();
  let created = false;

  if (!request) {
    const sowedAt = noonUtc(row.sowDay);
    const requestNumber = await SowingRequest.generateRequestNumber();
    const doc = new SowingRequest({
      requestNumber,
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
      sowedQuantity: row.plants,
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
    created = true;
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
    sowingDate: row.sowingDate,
    sowDay: row.sowDay,
    plantReadyDate: row.sowingDate,
    out: row.sowingDate,
    plantsSowed: row.plants,
    orderCoveredPlants: 0,
    sowingBufferPct: 0,
    bufferPlants: 0,
    excessPlants: row.plants,
    noMortalityReserve: true,
    entryKind: "sowing",
    oldBatch: row.oldBatch,
    isIrrelevant: false,
    stockCount: true,
    stockPlan: false,
    remainingPlants: row.plants,
    dispatchedPlants: 0,
    readyPlants: false,
    readyPlantsReceived: true,
  };

  const existing = await SowingEntry.findOne({ sowingRequestId: request._id }).select("_id sourceBatchId").lean();
  if (existing) {
    delete fields.sourceBatchId;
    await SowingEntry.updateOne({ _id: existing._id }, { $set: fields });
  } else {
    await SowingEntry.create(fields);
  }

  const saved = await SowingEntry.findOne({ sowingRequestId: request._id })
    .select("requestNumber sowingName plantsSowed remainingPlants excessPlants isIrrelevant sowDay")
    .lean();
  return { key: row.key, created, saved };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);

  const sample = await SowingEntry.findById(KEEP_SOWINGS[3])
    .select("plantId plantName subtypeId subtypeName shedName sowingName plantsSowed")
    .lean();
  if (!sample || !/simbha|simba/i.test(sample.subtypeName || "")) {
    throw new Error("Simbha 10/12 template missing");
  }
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          apply: false,
          add: ROWS.map((row) => ({ name: sowingNameOf(row.sowingName), plants: row.plants })),
          untouched: "Simbha 19/11, 1/12, 4/12, 10/12",
        },
        null,
        2
      )
    );
    return;
  }

  const saved = [];
  for (const row of ROWS) saved.push(await ensureRow(row, sample, admin));

  const kept = await SowingEntry.find({ _id: { $in: KEEP_SOWINGS } })
    .select("requestNumber sowingName sowingDate plantsSowed isIrrelevant")
    .lean();
  console.log(JSON.stringify({ apply: true, saved, kept }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
