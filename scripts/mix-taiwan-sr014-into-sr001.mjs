/**
 * Mix Taiwan SR202611170014 into SR202612040001.
 * Mode B: direct add / no mortality, total sowed 35,520, all covers moved.
 *
 *   node scripts/mix-taiwan-sr014-into-sr001.mjs
 *   node scripts/mix-taiwan-sr014-into-sr001.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import { excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const APPLY = process.argv.includes("--apply");
const KEEP_REQ = "SR202612040001";
const FROM_REQ = "SR202611170014";
const TARGET_SOWED = 35520;

function mergeCovers(keep, from) {
  const map = new Map();
  for (const row of [...(keep.orderCovers || []), ...(from.orderCovers || [])]) {
    const id = String(row.orderId);
    const prev = map.get(id);
    if (prev) {
      prev.plants += Number(row.plants) || 0;
    } else {
      map.set(id, {
        orderId: row.orderId,
        plants: Number(row.plants) || 0,
        partial: Boolean(row.partial),
        ...(row.orderNumber != null ? { orderNumber: row.orderNumber } : {}),
      });
    }
  }
  return [...map.values()];
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;

  const keep = await db.collection("sowingentries").findOne({ requestNumber: KEEP_REQ });
  const from = await db.collection("sowingentries").findOne({ requestNumber: FROM_REQ });
  if (!keep || !from) throw new Error("Missing Taiwan sowing entry");
  if (from.isIrrelevant) throw new Error(`${FROM_REQ} already irrelevant`);

  const covers = mergeCovers(keep, from);
  const coverTotal = covers.reduce((sum, row) => sum + (Number(row.plants) || 0), 0);
  const linked = [
    ...new Set([
      ...(keep.linkedOrderIds || []).map(String),
      ...(from.linkedOrderIds || []).map(String),
      ...covers.map((row) => String(row.orderId)),
    ]),
  ].map((id) => new mongoose.Types.ObjectId(id));

  const add = TARGET_SOWED - Number(keep.plantsSowed || 0);
  const leftBehind = Number(from.plantsSowed || 0) - add;
  const out =
    (Number(keep.dispatchedPlants) || 0) + (Number(from.dispatchedPlants) || 0);

  const draft = {
    ...keep,
    plantsSowed: TARGET_SOWED,
    sowingBufferPct: 0,
    bufferPlants: 0,
    noMortalityReserve: true,
    orderCoveredPlants: coverTotal,
    orderCovers: covers,
    linkedOrderIds: linked,
    dispatchedPlants: out,
    isIrrelevant: false,
  };
  const stamp = excessFieldsForBatch(draft, 0);
  const remaining = Math.max(0, TARGET_SOWED - out);

  const report = {
    apply: APPLY,
    before: {
      keep: {
        req: KEEP_REQ,
        sowed: keep.plantsSowed,
        cover: keep.orderCoveredPlants,
        excess: keep.excessPlants,
        rem: keep.remainingPlants,
      },
      from: {
        req: FROM_REQ,
        sowed: from.plantsSowed,
        cover: from.orderCoveredPlants,
        excess: from.excessPlants,
        rem: from.remainingPlants,
      },
    },
    after: {
      keep: {
        req: KEEP_REQ,
        sowed: TARGET_SOWED,
        add,
        cover: coverTotal,
        excess: stamp.shownExcess,
        rem: remaining,
        noMort: true,
        covers: covers.length,
      },
      from: {
        req: FROM_REQ,
        sowed: 0,
        cover: 0,
        excess: 0,
        leftBehind,
        isIrrelevant: true,
        oldBatch: true,
      },
    },
  };

  if (!APPLY) {
    console.log(JSON.stringify(report, null, 2));
    console.log("Pass --apply to write");
    return;
  }

  await db.collection("sowingentries").updateOne(
    { _id: keep._id },
    {
      $set: {
        plantsSowed: TARGET_SOWED,
        plantsTransferredIn:
          (Number(keep.plantsTransferredIn) || 0) + Math.max(0, add),
        sowingBufferPct: 0,
        bufferPlants: 0,
        noMortalityReserve: true,
        orderCoveredPlants: coverTotal,
        orderCovers: covers,
        linkedOrderIds: linked,
        dispatchedPlants: out,
        remainingPlants: remaining,
        excessPlants: stamp.shownExcess,
        stockCount: true,
        isIrrelevant: false,
        oldBatch: false,
        updatedAt: new Date(),
      },
    }
  );

  await db.collection("sowingrequests").updateOne(
    { _id: keep.sowingRequestId },
    {
      $set: {
        sowedQuantity: TARGET_SOWED,
        linkedOrderIds: linked,
      },
    }
  );

  // Repoint order cover sources that still name the absorbed sowing.
  const fromOrders = await db
    .collection("orders")
    .find({ _id: { $in: (from.linkedOrderIds || []).map((id) => id) } })
    .project({ orderId: 1, numberOfPlants: 1, additionalPlants: 1, sowingCoverSources: 1 })
    .toArray();

  for (const order of fromOrders) {
    const coverRow = covers.find((row) => String(row.orderId) === String(order._id));
    const plantsOnKeep = coverRow
      ? Number(coverRow.plants) || 0
      : (Number(order.numberOfPlants) || 0) + (Number(order.additionalPlants) || 0);
    const sources = Array.isArray(order.sowingCoverSources) ? order.sowingCoverSources : [];
    const withoutFrom = sources.filter((src) => src?.requestNumber !== FROM_REQ);
    const withoutKeep = withoutFrom.filter((src) => src?.requestNumber !== KEEP_REQ);
    const nextSources = [
      ...withoutKeep,
      {
        batchId: keep.sourceBatchId,
        sowingRequestId: keep.sowingRequestId,
        requestNumber: KEEP_REQ,
        plants: plantsOnKeep,
        sowingDate: keep.sowingDate || "",
        plantReadyDate: keep.plantReadyDate || "",
        shedName: keep.shedName || "",
        reservedOnSource: true,
        moved: false,
      },
    ];
    await db.collection("orders").updateOne(
      { _id: order._id },
      {
        $set: {
          sowingDone: true,
          sowingDoneRequestId: keep.sowingRequestId,
          sowingCoverSources: nextSources,
          leftoverFromIncomplete: false,
        },
        $unset: { sowingPartialCover: "", sowingCoverReversedAt: "" },
      }
    );
  }

  await db.collection("sowingentries").updateOne(
    { _id: from._id },
    {
      $set: {
        plantsSowed: 0,
        plantsTransferredOut:
          (Number(from.plantsTransferredOut) || 0) + Number(from.plantsSowed || 0),
        orderCoveredPlants: 0,
        orderCovers: [],
        linkedOrderIds: [],
        bufferPlants: 0,
        sowingBufferPct: 0,
        remainingPlants: 0,
        excessPlants: 0,
        isIrrelevant: true,
        oldBatch: true,
        stockCount: true,
        irrelevantAt: new Date(),
        updatedAt: new Date(),
      },
    }
  );

  await db.collection("sowingrequests").updateOne(
    { _id: from.sowingRequestId },
    { $set: { sowedQuantity: 0, linkedOrderIds: [] } }
  );

  const afterKeep = await db.collection("sowingentries").findOne({ requestNumber: KEEP_REQ });
  const afterFrom = await db.collection("sowingentries").findOne({ requestNumber: FROM_REQ });
  console.log(
    JSON.stringify(
      {
        ...report,
        written: {
          keep: {
            sowed: afterKeep.plantsSowed,
            cover: afterKeep.orderCoveredPlants,
            excess: afterKeep.excessPlants,
            rem: afterKeep.remainingPlants,
            noMort: afterKeep.noMortalityReserve,
            covers: (afterKeep.orderCovers || []).length,
            irr: afterKeep.isIrrelevant,
          },
          from: {
            sowed: afterFrom.plantsSowed,
            cover: afterFrom.orderCoveredPlants,
            excess: afterFrom.excessPlants,
            irr: afterFrom.isIrrelevant,
            old: afterFrom.oldBatch,
          },
        },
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
