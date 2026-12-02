/**
 * Pandurang stock-plan sowing: 57,360 plants on 3 Nov 2026.
 * Stays live (not Old/June). Dispatches from 25 Nov virtual-out from this row only.
 *   node scripts/add-pandurang-3nov-sowing.mjs
 *   node scripts/add-pandurang-3nov-sowing.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantCms from "../models/plantCms.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import {
  applyPlantsToLinkedSlots,
  pushEvent,
} from "../controllers/sowingCompleteHelpers.js";
import { toSowYmd } from "../controllers/sowingSlotReadyHelpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const SOW_DAY = "2026-11-03";
const PLANTS = 57360;
const MORTALITY = 15;
const READY_DAYS = 40;
const SHED = "Vishalgad";
const VARIETY = "Pandurang";

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

async function main() {
  const uri = process.env.PROD_MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);

  const plant = await PlantCms.findOne({ name: /^papaya$/i }).select(
    "name subtypes._id subtypes.name subtypes.plantReadyDays"
  );
  const subtype = (plant?.subtypes || []).find((row) => row.name === VARIETY);
  if (!plant || !subtype) throw new Error("Papaya / Pandurang missing");

  const admin = await mongoose.connection.db.collection("users").findOne({
    jobTitle: "SUPER_ADMIN",
  });
  if (!admin?._id) throw new Error("Super admin missing");

  const existing = await SowingEntry.findOne({
    plantId: plant._id,
    subtypeId: subtype._id,
    sowDay: SOW_DAY,
    plantsSowed: PLANTS,
  }).select("requestNumber plantsSowed remainingPlants stockPlan isIrrelevant sowingName shedName");

  if (existing) {
    if (APPLY && existing.stockPlan !== true) {
      await SowingEntry.updateOne(
        { _id: existing._id },
        { $set: { stockPlan: true, isIrrelevant: false, sowingName: "" } }
      );
    }
    console.log(JSON.stringify({
      apply: APPLY,
      action: existing.stockPlan ? "already" : "mark-stock-plan",
      requestNumber: existing.requestNumber,
      plants: existing.plantsSowed,
      remaining: existing.remainingPlants,
    }, null, 2));
    return;
  }

  const preview = {
    apply: APPLY,
    action: "create",
    variety: VARIETY,
    sowDay: SOW_DAY,
    plants: PLANTS,
    mortalityPct: MORTALITY,
    readyDays: READY_DAYS,
    shed: SHED,
    stockPlan: true,
  };
  if (!APPLY) {
    console.log(JSON.stringify(preview, null, 2));
    return;
  }

  const sowedAt = noonUtc(SOW_DAY);
  const requestNumber = await SowingRequest.generateRequestNumber();
  const notes = `Stock plan · ${VARIETY} · 3/11/2026 · ${PLANTS} plants. Dispatches from 25 Nov virtual-out from this sowing only.`;
  const request = new SowingRequest({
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
    sowedQuantity: PLANTS,
    shedName: SHED,
    completionNotes: notes,
    completedBy: admin._id,
    sowingCompleted: true,
    sowingCompletedDate: sowedAt,
    sowingInProgress: false,
    remainingSowingNeeded: 0,
    completionEvents: [],
  });

  const slotResult = await applyPlantsToLinkedSlots(request, PLANTS, {
    packetsUsed: 0,
    requestNumber,
    linkedOrderIds: [],
    isExcessiveSowing: true,
    shedName: SHED,
    sowedAt,
    plantReadyDays: READY_DAYS,
    mortalityPct: MORTALITY,
    resolveByReadyDate: true,
    userId: admin._id,
  });
  pushEvent(request, {
    type: "SOW_COMPLETED",
    by: admin._id,
    quantity: PLANTS,
    unit: "plants",
    message: notes,
    meta: { stockPlan: true, sowDate: toSowYmd(sowedAt), plantReadyDate: slotResult.plantReadyDate || null },
  });
  await request.saveWithUniqueRequestNumber();
  await SowingEntry.updateOne(
    { sowingRequestId: request._id },
    { $set: { stockPlan: true, isIrrelevant: false, sowingName: "" } }
  );
  const saved = await SowingEntry.findOne({ sowingRequestId: request._id }).select(
    "requestNumber sowDay plantsSowed remainingPlants bufferPlants excessPlants plantReadyDate shedName stockPlan isIrrelevant"
  ).lean();
  console.log(JSON.stringify({ ...preview, saved }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
