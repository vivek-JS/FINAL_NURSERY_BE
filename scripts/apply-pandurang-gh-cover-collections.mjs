/**
 * Move listed orders onto Regular RB, 3/11, 11/11, 13/11, GH ready, and new Upcoming GH.
 * Recalculate cover, mortality buffer, and excess. Other links on those sowings are released.
 *
 *   node scripts/apply-pandurang-gh-cover-collections.mjs --apply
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
import { excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const UPCOMING_NOTE = "Stock count · gh15-upcoming · pending receive 08/12/2026.";

const PLAN = [
  { key: "Regular RB", req: "SR202612030002", orders: [4161, 3985, 3818, 3774, 3583, 4879, 4628], pct: 0, noMort: true },
  { key: "3/11", req: "SR202611270001", orders: [4611, 4470, 3680, 4905, 4168], pct: 40, noMort: false },
  { key: "11/11", req: "SR202611170017", orders: [4991, 3692, 1931, 1925, 4863], pct: 40, noMort: false },
  { key: "13/11", req: "SR202611170016", orders: [4850, 4918], pct: 40, noMort: false },
  { key: "GH ready", req: "SR202611270014", orders: [4600, 4469, 4387, 4124, 3825, 4835, 4833, 4657], plantsSowed: 22080, pct: 0, noMort: true },
  { key: "Upcoming GH", req: null, orders: [4902, 4864, 4853, 4836, 4767, 4253], plantsSowed: 50000, pct: 0, noMort: true, pending: true },
];

const fmt = (n) => Number(n || 0).toLocaleString("en-IN");

async function ensureUpcoming(plant, subtype, admin) {
  let request = await SowingRequest.findOne({ notes: UPCOMING_NOTE }).select("_id requestNumber").lean();
  if (!request) {
    const sowedAt = new Date("2026-12-08T12:00:00.000Z");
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
      notes: UPCOMING_NOTE,
      linkedSlotIds: [],
      linkedOrderIds: [],
      isExcessiveSowing: true,
      seedSource: "COMPANY",
      packetsIssued: 0,
      packetsUsed: 0,
      sowedQuantity: 50000,
      shedName: "Pending",
      completionNotes: UPCOMING_NOTE,
      completedBy: admin._id,
      sowingCompleted: true,
      sowingCompletedDate: sowedAt,
      sowingInProgress: false,
      remainingSowingNeeded: 0,
      completionEvents: [],
    });
    await applyPlantsToLinkedSlots(request, 50000, {
      packetsUsed: 0,
      requestNumber,
      linkedOrderIds: [],
      isExcessiveSowing: true,
      shedName: "Pending",
      sowedAt,
      plantReadyDays: 0,
      mortalityPct: 0,
      sowingName: "Upcoming",
      readyPlants: true,
      readyPlantsReceived: false,
      userId: admin._id,
    });
    pushEvent(request, {
      type: "SOW_COMPLETED",
      by: admin._id,
      quantity: 50000,
      unit: "plants",
      message: UPCOMING_NOTE,
      meta: { stockCount: true, sowDate: toSowYmd(sowedAt) },
    });
    await request.saveWithUniqueRequestNumber();
    request = await SowingRequest.findOne({ notes: UPCOMING_NOTE }).select("_id requestNumber").lean();
  }
  await SowingEntry.updateOne(
    { sowingRequestId: request._id },
    {
      $set: {
        sowingName: "Upcoming",
        sowingDate: "08-12-2026",
        sowDay: "2026-12-08",
        plantReadyDate: "08-12-2026",
        out: "08-12-2026",
        plantsSowed: 50000,
        shedName: "Pending",
        readyPlants: true,
        readyPlantsReceived: false,
        noMortalityReserve: true,
        sowingBufferPct: 0,
        bufferPlants: 0,
        stockCount: true,
        isIrrelevant: false,
      },
    }
  );
  return request.requestNumber;
}

function figures(entry, cover) {
  const pct = entry.noMortalityReserve ? 0 : Number(entry.sowingBufferPct) || 0;
  const next = excessFieldsForBatch(
    { ...entry, orderCoveredPlants: cover, sowingBufferPct: pct, noMortalityReserve: entry.noMortalityReserve },
    pct
  );
  return next;
}

async function main() {
  if (!APPLY) {
    console.log("Pass --apply");
    return;
  }
  await mongoose.connect(process.env.PROD_MONGO_URL || process.env.MONGO_URL);
  const db = mongoose.connection.db;
  const plant = await PlantCms.findOne({ name: /^papaya$/i }).select("name subtypes._id subtypes.name");
  const gh = (plant.subtypes || []).find((row) => row.name === "GH15");
  const admin = await db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!gh || !admin) throw new Error("GH15 or admin missing");

  const upcomingReq = await ensureUpcoming(plant, gh, admin);
  const plan = PLAN.map((row) => (row.pending ? { ...row, req: upcomingReq } : row));

  const allNums = [...new Set(plan.flatMap((row) => row.orders))];
  const orders = await db.collection("orders").find({ orderId: { $in: allNums } }).toArray();
  const byNum = new Map(orders.map((order) => [order.orderId, order]));
  const missing = allNums.filter((id) => !byNum.has(id));
  if (missing.length) throw new Error(`Missing orders ${missing.join(",")}`);

  const targetReq = new Map(plan.map((row) => [row.req, row]));
  const orderTarget = new Map();
  for (const row of plan) for (const id of row.orders) orderTarget.set(id, row.req);

  const entries = await db.collection("sowingentries").find({
    requestNumber: { $in: plan.map((row) => row.req) },
  }).toArray();
  const entryByReq = new Map(entries.map((entry) => [entry.requestNumber, entry]));

  const movedIds = orders.map((order) => order._id);
  const holders = await db.collection("sowingentries").find({
    $or: [{ linkedOrderIds: { $in: movedIds } }, { "orderCovers.orderId": { $in: movedIds } }],
  }).toArray();

  const touched = new Map();
  for (const entry of [...entries, ...holders]) touched.set(String(entry._id), entry);

  for (const entry of holders) {
    const keepCovers = (entry.orderCovers || []).filter((row) => {
      const order = orders.find((item) => String(item._id) === String(row.orderId));
      return !order;
    });
    const keepLinks = (entry.linkedOrderIds || []).filter((id) => !movedIds.some((oid) => String(oid) === String(id)));
    entry.orderCovers = keepCovers;
    entry.linkedOrderIds = keepLinks;
    touched.set(String(entry._id), entry);
  }

  for (const row of plan) {
    const entry = entryByReq.get(row.req);
    if (!entry) throw new Error(`Entry missing ${row.req}`);
    if (row.plantsSowed) entry.plantsSowed = row.plantsSowed;
    entry.noMortalityReserve = row.noMort;
    entry.sowingBufferPct = row.noMort ? 0 : row.pct;
    const covers = row.orders.map((orderId) => {
      const order = byNum.get(orderId);
      return { orderId: order._id, plants: Number(order.numberOfPlants) || 0, partial: false };
    });
    entry.orderCovers = covers;
    entry.linkedOrderIds = covers.map((cover) => cover.orderId);
    entry.orderCoveredPlants = covers.reduce((sum, cover) => sum + cover.plants, 0);
    const next = figures(entry, entry.orderCoveredPlants);
    entry.bufferPlants = next.bufferPlants;
    entry.excessPlants = next.shownExcess;
    entry.sowingBufferPct = next.sowingBufferPct;
    if (row.pending) {
      entry.readyPlants = true;
      entry.readyPlantsReceived = false;
      entry.remainingPlants = 0;
    }
    touched.set(String(entry._id), entry);
  }

  for (const entry of touched.values()) {
    if (targetReq.has(entry.requestNumber)) continue;
    const cover = (entry.orderCovers || []).reduce((sum, row) => sum + (Number(row.plants) || 0), 0);
    entry.orderCoveredPlants = cover;
    const next = figures(entry, cover);
    entry.bufferPlants = entry.isIrrelevant ? entry.bufferPlants : next.bufferPlants;
    entry.excessPlants = entry.isIrrelevant ? 0 : next.shownExcess;
    entry.sowingBufferPct = entry.isIrrelevant ? entry.sowingBufferPct : next.sowingBufferPct;
  }

  for (const entry of touched.values()) {
    await db.collection("sowingentries").updateOne(
      { _id: entry._id },
      {
        $set: {
          plantsSowed: entry.plantsSowed,
          orderCoveredPlants: entry.orderCoveredPlants,
          orderCovers: entry.orderCovers || [],
          linkedOrderIds: entry.linkedOrderIds || [],
          bufferPlants: entry.bufferPlants,
          excessPlants: entry.excessPlants,
          sowingBufferPct: entry.sowingBufferPct,
          noMortalityReserve: Boolean(entry.noMortalityReserve),
          ...(entry.requestNumber === upcomingReq
            ? { readyPlants: true, readyPlantsReceived: false, remainingPlants: 0, shedName: "Pending" }
            : {}),
        },
      }
    );
  }

  for (const row of plan) {
    const entry = entryByReq.get(row.req);
    const ids = row.orders.map((orderId) => byNum.get(orderId)._id);
    await db.collection("sowingrequests").updateOne(
      { requestNumber: row.req },
      { $set: { linkedOrderIds: ids, ...(row.plantsSowed ? { sowedQuantity: row.plantsSowed } : {}) } }
    );
    for (const orderId of row.orders) {
      const order = byNum.get(orderId);
      await db.collection("orders").updateOne(
        { _id: order._id },
        {
          $set: {
            sowingDone: true,
            sowingDoneAt: order.sowingDoneAt || new Date(),
            sowingDoneRequestId: entry.sowingRequestId,
            sowingCoverSources: [
              {
                batchId: entry.sourceBatchId,
                sowingRequestId: entry.sowingRequestId,
                requestNumber: entry.requestNumber,
                plants: Number(order.numberOfPlants) || 0,
                sowingDate: entry.sowingDate || "",
                plantReadyDate: entry.plantReadyDate || "",
                shedName: entry.shedName || "",
                reservedOnSource: true,
                moved: false,
              },
            ],
            leftoverFromIncomplete: false,
          },
          $unset: { sowingPartialCover: "", sowingCoverReversedAt: "" },
        }
      );
    }
  }

  const releasedIds = [];
  for (const entry of entries) {
    const row = plan.find((item) => item.req === entry.requestNumber);
    const keep = new Set(row.orders);
    const oldOrders = await db.collection("orders").find({
      _id: { $in: entry.linkedOrderIds || [] },
    }).project({ orderId: 1, sowingCoverSources: 1 }).toArray();
    for (const order of oldOrders) {
      if (keep.has(order.orderId)) continue;
      if (orderTarget.has(order.orderId)) continue;
      const left = (order.sowingCoverSources || []).filter((source) => source.requestNumber !== row.req);
      releasedIds.push(order.orderId);
      await db.collection("orders").updateOne(
        { _id: order._id },
        left.length
          ? { $set: { sowingCoverSources: left } }
          : { $set: { sowingDone: false, sowingCoverSources: [] }, $unset: { sowingDoneRequestId: "" } }
      );
      await db.collection("sowingrequests").updateOne(
        { requestNumber: row.req },
        { $pull: { linkedOrderIds: order._id } }
      );
    }
  }

  console.log("\nAPPLIED");
  for (const row of plan) {
    const entry = await db.collection("sowingentries").findOne({ requestNumber: row.req });
    const saleable = entry.noMortalityReserve
      ? entry.plantsSowed
      : entry.plantsSowed - entry.bufferPlants;
    console.log(
      `${row.key} ${entry.requestNumber} sowed ${fmt(entry.plantsSowed)} buffer ${fmt(entry.bufferPlants)} cover ${fmt(entry.orderCoveredPlants)} excess ${fmt(entry.excessPlants)} saleable ${fmt(saleable)} orders ${(entry.linkedOrderIds || []).length}`
    );
  }
  console.log("Released from old collections:", releasedIds.join(", ") || "none");
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
