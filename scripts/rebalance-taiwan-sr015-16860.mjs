/**
 * SR202611170015 → sowed 16860 (direct / no mort).
 * Old deliveries stay; late overflow uses SR202612040001 excess first, rest → SR202611270006.
 *
 *   node scripts/rebalance-taiwan-sr015-16860.mjs
 *   node scripts/rebalance-taiwan-sr015-16860.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import { excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const APPLY = process.argv.includes("--apply");
const SR015 = "SR202611170015";
const SR001 = "SR202612040001";
const SR006 = "SR202611270006";
const TARGET = 16860;

function delYmd(order) {
  const d = order?.deliveryDate ? new Date(order.deliveryDate) : null;
  if (!d || Number.isNaN(d.getTime())) return "9999-99-99";
  return d.toISOString().slice(0, 10);
}

function mergeCoverAdds(baseCovers, adds) {
  const map = new Map();
  for (const row of baseCovers || []) {
    map.set(String(row.orderId), {
      orderId: row.orderId,
      plants: Number(row.plants) || 0,
      partial: Boolean(row.partial),
    });
  }
  for (const row of adds) {
    const id = String(row.orderId);
    const prev = map.get(id);
    if (prev) {
      prev.plants += row.plants;
      prev.partial = true;
    } else {
      map.set(id, { orderId: row.orderId, plants: row.plants, partial: true });
    }
  }
  const covers = [...map.values()].filter((row) => row.plants > 0);
  const cover = covers.reduce((sum, row) => sum + row.plants, 0);
  return { covers, cover };
}

function coverSourceRow(entry, plants) {
  return {
    batchId: entry.sourceBatchId,
    sowingRequestId: entry.sowingRequestId,
    requestNumber: entry.requestNumber,
    plants,
    sowingDate: entry.sowingDate || "",
    plantReadyDate: entry.plantReadyDate || "",
    shedName: entry.shedName || "",
    reservedOnSource: true,
    moved: false,
  };
}

async function rewriteOrderSources(db, orderId, entryPlantsByReq, entriesByReq) {
  const order = await db.collection("orders").findOne({ _id: orderId });
  if (!order) return;
  const sources = Array.isArray(order.sowingCoverSources) ? order.sowingCoverSources : [];
  const keepOthers = sources.filter(
    (src) => ![SR015, SR001, SR006].includes(String(src?.requestNumber || ""))
  );
  const next = [...keepOthers];
  for (const [req, plants] of Object.entries(entryPlantsByReq)) {
    if (plants > 0) next.push(coverSourceRow(entriesByReq[req], plants));
  }
  const primary =
    (entryPlantsByReq[SR015] > 0 && entriesByReq[SR015]) ||
    (entryPlantsByReq[SR001] > 0 && entriesByReq[SR001]) ||
    (entryPlantsByReq[SR006] > 0 && entriesByReq[SR006]) ||
    null;

  if (!next.length) {
    await db.collection("orders").updateOne(
      { _id: orderId },
      {
        $set: { sowingDone: false, sowingCoverSources: [], leftoverFromIncomplete: false },
        $unset: { sowingDoneRequestId: "", sowingPartialCover: "", sowingCoverReversedAt: "" },
      }
    );
    return;
  }

  await db.collection("orders").updateOne(
    { _id: orderId },
    {
      $set: {
        sowingDone: true,
        ...(primary ? { sowingDoneRequestId: primary.sowingRequestId } : {}),
        sowingCoverSources: next,
        leftoverFromIncomplete: false,
      },
      $unset: { sowingPartialCover: "", sowingCoverReversedAt: "" },
    }
  );
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;

  const e015 = await db.collection("sowingentries").findOne({ requestNumber: SR015 });
  const e001 = await db.collection("sowingentries").findOne({ requestNumber: SR001 });
  const e006 = await db.collection("sowingentries").findOne({ requestNumber: SR006 });
  if (!e015 || !e001 || !e006) throw new Error("Missing Taiwan sowing entry");

  const oids = (e015.orderCovers || []).map((row) => row.orderId);
  const orders = await db.collection("orders").find({ _id: { $in: oids } }).toArray();
  const byId = Object.fromEntries(orders.map((o) => [String(o._id), o]));

  const rows = (e015.orderCovers || [])
    .map((c) => {
      const o = byId[String(c.orderId)];
      return {
        orderId: c.orderId,
        order: o?.orderId,
        plants: Number(c.plants) || 0,
        delivery: delYmd(o),
        status: o?.orderStatus,
      };
    })
    .sort((a, b) => a.delivery.localeCompare(b.delivery) || a.order - b.order);

  let used = 0;
  const stay = [];
  const overflow = [];
  for (const row of rows) {
    if (used + row.plants <= TARGET) {
      stay.push({ ...row });
      used += row.plants;
    } else {
      const room = TARGET - used;
      if (room > 0) {
        stay.push({ ...row, plants: room, split: true });
        overflow.push({ ...row, plants: row.plants - room, split: true });
        used = TARGET;
      } else {
        overflow.push({ ...row });
      }
    }
  }

  const free001 = Math.max(
    0,
    Number(e001.excessPlants) || excessFieldsForBatch(e001, 0).shownExcess || 0
  );
  let pool001 = free001;
  const to001 = [];
  const to006 = [];
  for (const row of overflow) {
    if (pool001 <= 0) {
      to006.push({ ...row });
      continue;
    }
    if (row.plants <= pool001) {
      to001.push({ ...row });
      pool001 -= row.plants;
    } else {
      to001.push({ ...row, plants: pool001, split: true });
      to006.push({ ...row, plants: row.plants - pool001, split: true });
      pool001 = 0;
    }
  }

  const stayCover = stay.reduce((s, r) => s + r.plants, 0);
  const add001 = to001.reduce((s, r) => s + r.plants, 0);
  const add006 = to006.reduce((s, r) => s + r.plants, 0);
  const after001 = mergeCoverAdds(e001.orderCovers, to001);
  const after006 = mergeCoverAdds(e006.orderCovers, to006);

  const draft015 = {
    ...e015,
    plantsSowed: TARGET,
    noMortalityReserve: true,
    sowingBufferPct: 0,
    bufferPlants: 0,
    orderCoveredPlants: stayCover,
    orderCovers: stay,
  };
  const stamp015 = excessFieldsForBatch(draft015, 0);
  const draft001 = {
    ...e001,
    orderCoveredPlants: after001.cover,
    orderCovers: after001.covers,
    noMortalityReserve: true,
    sowingBufferPct: 0,
    bufferPlants: 0,
  };
  const stamp001 = excessFieldsForBatch(draft001, 0);
  const draft006 = {
    ...e006,
    orderCoveredPlants: after006.cover,
    orderCovers: after006.covers,
  };
  const stamp006 = excessFieldsForBatch(draft006, Number(e006.sowingBufferPct) || 15);

  const report = {
    apply: APPLY,
    stayCover,
    add001,
    add006,
    free001Before: free001,
    after: {
      SR015: { sowed: TARGET, cover: stayCover, excess: stamp015.shownExcess },
      SR001: { cover: after001.cover, excess: stamp001.shownExcess },
      SR006: { cover: after006.cover, excess: stamp006.shownExcess },
    },
    stay: stay.map((r) => ({ order: r.order, del: r.delivery, plants: r.plants })),
    to001: to001.map((r) => ({ order: r.order, del: r.delivery, plants: r.plants })),
    to006: to006.map((r) => ({ order: r.order, del: r.delivery, plants: r.plants })),
  };

  if (!APPLY) {
    console.log(JSON.stringify(report, null, 2));
    console.log("Pass --apply to write");
    return;
  }

  const stayCovers = stay.map((row) => ({
    orderId: row.orderId,
    plants: row.plants,
    partial: Boolean(row.split),
  }));
  const stayLinks = stay.map((row) => row.orderId);

  await db.collection("sowingentries").updateOne(
    { _id: e015._id },
    {
      $set: {
        plantsSowed: TARGET,
        plantsTransferredOut:
          (Number(e015.plantsTransferredOut) || 0) +
          Math.max(0, Number(e015.plantsSowed || 0) - TARGET),
        noMortalityReserve: true,
        sowingBufferPct: 0,
        bufferPlants: 0,
        orderCoveredPlants: stayCover,
        orderCovers: stayCovers,
        linkedOrderIds: stayLinks,
        remainingPlants: TARGET - (Number(e015.dispatchedPlants) || 0),
        excessPlants: stamp015.shownExcess,
        stockCount: true,
        updatedAt: new Date(),
      },
    }
  );
  await db.collection("sowingrequests").updateOne(
    { _id: e015.sowingRequestId },
    { $set: { sowedQuantity: TARGET, linkedOrderIds: stayLinks } }
  );

  const links001 = after001.covers.map((row) => row.orderId);
  await db.collection("sowingentries").updateOne(
    { _id: e001._id },
    {
      $set: {
        orderCoveredPlants: after001.cover,
        orderCovers: after001.covers,
        linkedOrderIds: links001,
        excessPlants: stamp001.shownExcess,
        remainingPlants: Number(e001.plantsSowed) - (Number(e001.dispatchedPlants) || 0),
        noMortalityReserve: true,
        sowingBufferPct: 0,
        bufferPlants: 0,
        updatedAt: new Date(),
      },
    }
  );
  await db.collection("sowingrequests").updateOne(
    { _id: e001.sowingRequestId },
    { $set: { linkedOrderIds: links001 } }
  );

  const links006 = after006.covers.map((row) => row.orderId);
  await db.collection("sowingentries").updateOne(
    { _id: e006._id },
    {
      $set: {
        orderCoveredPlants: after006.cover,
        orderCovers: after006.covers,
        linkedOrderIds: links006,
        excessPlants: stamp006.shownExcess,
        updatedAt: new Date(),
      },
    }
  );
  await db.collection("sowingrequests").updateOne(
    { _id: e006.sowingRequestId },
    { $set: { linkedOrderIds: links006 } }
  );

  // Absolute plants on the three sowings after the move (from final cover lists).
  const plantsByOrder = new Map();
  const ensure = (orderId) => {
    const key = String(orderId);
    if (!plantsByOrder.has(key)) {
      plantsByOrder.set(key, { orderId, [SR015]: 0, [SR001]: 0, [SR006]: 0 });
    }
    return plantsByOrder.get(key);
  };
  for (const row of e015.orderCovers || []) ensure(row.orderId);
  for (const row of stayCovers) ensure(row.orderId)[SR015] = row.plants;
  for (const row of after001.covers) ensure(row.orderId)[SR001] = row.plants;
  for (const row of after006.covers) ensure(row.orderId)[SR006] = row.plants;

  const entriesByReq = { [SR015]: e015, [SR001]: e001, [SR006]: e006 };
  for (const row of plantsByOrder.values()) {
    await rewriteOrderSources(
      db,
      row.orderId,
      { [SR015]: row[SR015], [SR001]: row[SR001], [SR006]: row[SR006] },
      entriesByReq
    );
  }

  const w015 = await db.collection("sowingentries").findOne({ requestNumber: SR015 });
  const w001 = await db.collection("sowingentries").findOne({ requestNumber: SR001 });
  const w006 = await db.collection("sowingentries").findOne({ requestNumber: SR006 });
  console.log(
    JSON.stringify(
      {
        ...report,
        written: {
          SR015: {
            sowed: w015.plantsSowed,
            cover: w015.orderCoveredPlants,
            excess: w015.excessPlants,
            rem: w015.remainingPlants,
            noMort: w015.noMortalityReserve,
            covers: (w015.orderCovers || []).length,
          },
          SR001: {
            sowed: w001.plantsSowed,
            cover: w001.orderCoveredPlants,
            excess: w001.excessPlants,
            covers: (w001.orderCovers || []).length,
          },
          SR006: {
            sowed: w006.plantsSowed,
            cover: w006.orderCoveredPlants,
            excess: w006.excessPlants,
            covers: (w006.orderCovers || []).length,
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
