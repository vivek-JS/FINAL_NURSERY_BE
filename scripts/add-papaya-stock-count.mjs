/**
 * Papaya bench stock as of 24 Nov 2026, after the 25–26 Nov outs.
 * Today (27 Nov) is not included.
 *
 *   node scripts/add-papaya-stock-count.mjs
 *   node scripts/add-papaya-stock-count.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantCms from "../models/plantCms.model.js";
import Order from "../models/order.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import {
  applyPlantsToLinkedSlots,
  pushEvent,
} from "../controllers/sowingCompleteHelpers.js";
import { toSowYmd } from "../controllers/sowingSlotReadyHelpers.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const STOCK_DAY = "2026-11-24";
const SHED = "Vishalgad";

const STOCK_ROWS = [
  {
    key: "pandurang-june",
    variety: "Pandurang",
    sowingName: "June",
    plants: 10140,
    orders: [],
  },
  {
    key: "pandurang-mini-jumbo",
    variety: "Pandurang",
    sowingName: "Mini Jumbo",
    plants: 20400,
    orders: [
      { orderId: 4942, plants: 500 },
      { orderId: 4263, plants: 1400 },
      { orderId: 4846, plants: 2000 },
    ],
  },
  {
    key: "pandurang-fresh",
    variety: "Pandurang",
    sowingName: "Fresh",
    plants: 53160,
    orders: [
      { orderId: 4940, plants: 60 },
      { orderId: 4952, plants: 2000 },
      { orderId: 4968, plants: 120 },
      { orderId: 3986, plants: 5500 },
      { orderId: 4256, plants: 3500 },
    ],
  },
  {
    key: "gh15-fresh",
    variety: "GH15",
    sowingName: "Fresh",
    plants: 16500,
    orders: [{ orderId: 4799, plants: 800 }],
  },
];

const MARK_OLD = [
  "SR202609270003",
  "SR202609270004",
  "SR202609270005",
  "SR202609270006",
  "SR202609270007",
  "SR202609270008",
  "SR202609300001",
  "SR202610210007",
  "SR202610210008",
  "SR202610210010",
  "SR202610260015",
  "SR202610260014",
  "SR202611260004",
  "SR202611270002",
];

const RELEASE_STOCK_PLAN = "SR202611270001";

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

function noteFor(row) {
  return `Stock count · ${row.key} · as of 24/11/2026. Outs are 25–26 Nov only.`;
}

function outOf(row) {
  return row.orders.reduce((sum, order) => sum + order.plants, 0);
}

function subtypeOf(plant, variety) {
  const wanted = variety === "GH15" ? ["GH15", "GH 15", "GH-15"] : [variety];
  return (plant?.subtypes || []).find((row) => wanted.includes(row.name)) || null;
}

async function loadOrders() {
  const ids = [...new Set(STOCK_ROWS.flatMap((row) => row.orders.map((order) => order.orderId)))];
  const docs = await Order.find({ orderId: { $in: ids } })
    .select("_id orderId sowingCoverSources")
    .lean();
  const byNumber = new Map(docs.map((doc) => [doc.orderId, doc]));
  const missing = ids.filter((id) => !byNumber.has(id));
  if (missing.length) throw new Error(`Orders missing: ${missing.join(", ")}`);
  return byNumber;
}

async function ensureEntry(row, plant, subtype, admin, ordersByNumber) {
  const sowingName = sowingNameOf(row.sowingName);
  const notes = noteFor(row);
  const existingRequest = await SowingRequest.findOne({ notes }).select("_id requestNumber").lean();
  let request = existingRequest;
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

  const dispatched = outOf(row);
  const left = row.plants - dispatched;
  const dispatchedOrders = row.orders.map((order) => ({
    orderId: ordersByNumber.get(order.orderId)._id,
    plants: order.plants,
  }));
  await SowingEntry.updateOne(
    { sowingRequestId: request._id },
    {
      $set: {
        stockCount: true,
        stockPlan: false,
        isIrrelevant: false,
        sowingName,
        plantsSowed: row.plants,
        dispatchedPlants: dispatched,
        remainingPlants: left,
        excessPlants: left,
        dispatchedOrders,
        noMortalityReserve: true,
        bufferPlants: 0,
        sowingBufferPct: 0,
        shedName: SHED,
      },
    }
  );
  const saved = await SowingEntry.findOne({ sowingRequestId: request._id })
    .select("requestNumber sourceBatchId sowingRequestId sowingName sowingDate plantReadyDate shedName plantsSowed dispatchedPlants remainingPlants")
    .lean();
  if (!saved) throw new Error(`Sowing entry missing for ${row.key}`);

  for (const order of row.orders) {
    const doc = ordersByNumber.get(order.orderId);
    await Order.updateOne(
      { _id: doc._id },
      {
        $set: {
          sowingCoverSources: [
            {
              batchId: saved.sourceBatchId,
              sowingRequestId: saved.sowingRequestId,
              requestNumber: saved.requestNumber,
              plants: order.plants,
              sowingDate: saved.sowingDate || "24-11-2026",
              plantReadyDate: saved.plantReadyDate || "24-11-2026",
              shedName: saved.shedName || SHED,
            },
          ],
        },
      }
    );
  }

  return {
    key: row.key,
    created,
    requestNumber: saved.requestNumber,
    sowingName: saved.sowingName,
    plants: saved.plantsSowed,
    out: saved.dispatchedPlants,
    left: saved.remainingPlants,
    orders: row.orders.map((order) => order.orderId),
  };
}

async function markOld() {
  const found = await SowingEntry.find({ requestNumber: { $in: MARK_OLD } })
    .select("requestNumber subtypeName isIrrelevant")
    .lean();
  const foundNumbers = new Set(found.map((row) => row.requestNumber));
  const missing = MARK_OLD.filter((number) => !foundNumbers.has(number));
  if (missing.length) throw new Error(`Sowings to mark old are missing: ${missing.join(", ")}`);
  const result = await SowingEntry.updateMany(
    { requestNumber: { $in: MARK_OLD } },
    { $set: { isIrrelevant: true, excessPlants: 0, stockPlan: false } }
  );
  await SowingEntry.updateOne(
    { requestNumber: RELEASE_STOCK_PLAN },
    { $set: { stockPlan: false, isIrrelevant: false } }
  );
  return { marked: result.modifiedCount, found: found.length };
}

async function liveRows(plant) {
  const rows = await SowingEntry.find({
    plantId: plant._id,
    subtypeName: { $in: ["Pandurang", "GH15", "GH 15"] },
    isIrrelevant: { $ne: true },
  })
    .select("requestNumber subtypeName sowingName sowDay plantsSowed dispatchedPlants remainingPlants stockPlan stockCount isIrrelevant")
    .sort({ subtypeName: 1, sowDay: 1 })
    .lean();
  return rows.map((row) => ({
    requestNumber: row.requestNumber,
    variety: row.subtypeName,
    name: row.sowingName || row.sowDay,
    plants: row.plantsSowed,
    out: row.dispatchedPlants,
    left: row.remainingPlants,
    stockPlan: row.stockPlan === true,
    stockCount: row.stockCount === true,
  }));
}

async function main() {
  const uri = process.env.PROD_MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);

  const plant = await PlantCms.findOne({ name: /^papaya$/i }).select("name subtypes._id subtypes.name");
  if (!plant) throw new Error("Papaya missing");
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");
  const ordersByNumber = await loadOrders();

  const plan = STOCK_ROWS.map((row) => ({
    key: row.key,
    variety: row.variety,
    name: sowingNameOf(row.sowingName),
    plants: row.plants,
    out: outOf(row),
    left: row.plants - outOf(row),
    orders: row.orders,
  }));

  if (!APPLY) {
    console.log(JSON.stringify({ apply: false, plan, markOld: MARK_OLD, releaseStockPlan: RELEASE_STOCK_PLAN }, null, 2));
    return;
  }

  const saved = [];
  for (const row of STOCK_ROWS) {
    const subtype = subtypeOf(plant, row.variety);
    if (!subtype) throw new Error(`${row.variety} missing`);
    saved.push(await ensureEntry(row, plant, subtype, admin, ordersByNumber));
  }
  const old = await markOld();
  const live = await liveRows(plant);
  console.log(JSON.stringify({ apply: true, saved, old, live }, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
