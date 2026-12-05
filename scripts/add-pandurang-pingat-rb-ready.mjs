/**
 * Add two Pandurang ready-stock rows from the 15# sheet.
 * Mini Jumbo, GH, Fresh, Old/June, and dated sowings are not touched.
 *
 *   node scripts/add-pandurang-pingat-rb-ready.mjs
 *   node scripts/add-pandurang-pingat-rb-ready.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantCms from "../models/plantCms.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { applyPlantsToLinkedSlots, pushEvent } from "../controllers/sowingCompleteHelpers.js";
import { toSowYmd } from "../controllers/sowingSlotReadyHelpers.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const STOCK_DAY = "2026-11-24";
const SHED = "Vishalgad";

const ROWS = [
  {
    key: "pandurang-pingat",
    sowingName: "Pingat",
    plants: 7280,
    cover: 0,
  },
  {
    key: "pandurang-regular-rb",
    sowingName: "Regular RB",
    plants: 13700,
    cover: 13700,
  },
];

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

function noteFor(row) {
  return `Stock count · ${row.key} · ready as of 24/11/2026. Sheet booking ${row.cover}.`;
}

async function ensureEntry(row, plant, subtype, admin) {
  const sowingName = sowingNameOf(row.sowingName);
  const notes = noteFor(row);
  const existing = await SowingRequest.findOne({ notes }).select("_id requestNumber").lean();
  let request = existing;
  let created = false;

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
      shedName: SHED,
      completionNotes: notes,
      completedBy: admin._id,
      sowingCompleted: true,
      sowingCompletedDate: sowedAt,
      sowingInProgress: false,
      remainingSowingNeeded: 0,
      completionEvents: [],
    });
    await applyPlantsToLinkedSlots(request, row.plants, {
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
      quantity: row.plants,
      unit: "plants",
      message: notes,
      meta: { stockCount: true, sowDate: toSowYmd(sowedAt) },
    });
    await request.saveWithUniqueRequestNumber();
    created = true;
  }

  const excess = Math.max(0, row.plants - row.cover);
  await SowingEntry.updateOne(
    { sowingRequestId: request._id },
    {
      $set: {
        stockCount: true,
        stockPlan: false,
        isIrrelevant: false,
        sowingName,
        plantsSowed: row.plants,
        orderCoveredPlants: row.cover,
        dispatchedPlants: 0,
        remainingPlants: excess,
        excessPlants: excess,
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
    .select("requestNumber sowingName plantsSowed orderCoveredPlants excessPlants remainingPlants")
    .lean();
  return { key: row.key, created, ...saved };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);

  const plant = await PlantCms.findOne({ name: /^papaya$/i }).select("name subtypes._id subtypes.name");
  const subtype = (plant?.subtypes || []).find((row) => row.name === "Pandurang");
  if (!subtype) throw new Error("Pandurang missing");
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  if (!APPLY) {
    console.log(JSON.stringify({ apply: false, add: ROWS, leave: ["Mini Jumbo", "Fresh", "Old/June", "GH15", "dated sowings"] }, null, 2));
    return;
  }

  const saved = [];
  for (const row of ROWS) saved.push(await ensureEntry(row, plant, subtype, admin));
  console.log(JSON.stringify({ apply: true, saved }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
