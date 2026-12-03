/**
 * Papaya CMS + sowing-entry mortality fix:
 *   Pandurang → 40% mortality (≈60% germination)
 *   Taiwan → 15% mortality, 15 ready days
 *
 *   node scripts/fix-papaya-pandurang-taiwan-mortality.mjs
 *   node scripts/fix-papaya-pandurang-taiwan-mortality.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import { excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const APPLY = process.argv.includes("--apply");
const PANDURANG_PCT = 40;
const TAIWAN_PCT = 15;
const TAIWAN_READY_DAYS = 45;
const FIX_REQUESTS = [
  "SR202611170016", // 13 Nov
  "SR202611170017", // 11 Nov
  "SR202611170018", // 10 Nov
  "SR202611270001", // 3 Nov
];
const fmt = (n) => Number(n || 0).toLocaleString("en-IN");

async function main() {
  console.log(APPLY ? "=== APPLY papaya mortality / ready-days ===" : "=== DRY RUN ===");
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("Missing MONGO_URL / PROD_MONGO_URL");
  await mongoose.connect(uri);
  const db = mongoose.connection.db;

  const plant = await db.collection("plantcms").findOne({ name: /^papaya$/i });
  if (!plant) throw new Error("Papaya PlantCms not found");

  const pandurang = (plant.subtypes || []).find((s) => /^pandurang$/i.test(s.name));
  const taiwan = (plant.subtypes || []).find((s) => /^taiwan$/i.test(s.name));
  if (!pandurang) throw new Error("Pandurang subtype missing");
  if (!taiwan) throw new Error("Taiwan subtype missing");

  console.log(
    `\nCMS Papaya mort=${plant.sowingMortality} buf=${plant.sowingBuffer}` +
      `\n  Pandurang ready=${pandurang.plantReadyDays} mort=${pandurang.sowingMortality ?? "—"}` +
      `\n  Taiwan ready=${taiwan.plantReadyDays} mort=${taiwan.sowingMortality ?? "—"}`
  );

  const cmsPlan = {
    pandurangMort: PANDURANG_PCT,
    taiwanMort: TAIWAN_PCT,
    taiwanReady: TAIWAN_READY_DAYS,
  };

  const entries = await db
    .collection("sowingentries")
    .find({
      requestNumber: { $in: FIX_REQUESTS },
      subtypeName: /pandurang/i,
      noMortalityReserve: { $ne: true },
    })
    .toArray();

  console.log(`\nSowing entries to retarget → ${PANDURANG_PCT}%`);
  console.log(
    "Req".padEnd(18) +
      "Sowed".padStart(10) +
      "Cover".padStart(10) +
      "Buf%".padStart(8) +
      "Buffer".padStart(20) +
      "Excess".padStart(20)
  );
  console.log("-".repeat(86));

  const entryPlans = [];
  for (const row of entries) {
    const next = excessFieldsForBatch(
      {
        ...row,
        sowingBufferPct: PANDURANG_PCT,
        bufferPlants: null,
      },
      PANDURANG_PCT
    );
    entryPlans.push({
      _id: row._id,
      requestNumber: row.requestNumber,
      from: {
        pct: row.sowingBufferPct,
        buffer: row.bufferPlants,
        excess: row.excessPlants,
        sowed: row.plantsSowed,
        cover: row.orderCoveredPlants,
      },
      to: next,
    });
    console.log(
      String(row.requestNumber).padEnd(18) +
        fmt(row.plantsSowed).padStart(10) +
        fmt(row.orderCoveredPlants).padStart(10) +
        `${row.sowingBufferPct}→${PANDURANG_PCT}`.padStart(8) +
        `${fmt(row.bufferPlants)}→${fmt(next.bufferPlants)}`.padStart(20) +
        `${fmt(row.excessPlants)}→${fmt(next.shownExcess)}`.padStart(20)
    );
  }

  const taiwanSlotCount = await db.collection("plantslots").countDocuments({
    plantId: plant._id,
    "subtypeSlots.subtypeId": taiwan._id,
  });
  console.log(
    `\nTaiwan slot docs ${taiwanSlotCount} → set plantReadyDays ${taiwan.plantReadyDays} → ${TAIWAN_READY_DAYS}`
  );

  if (!APPLY) {
    console.log("\nRe-run with --apply to write PROD.");
    await mongoose.disconnect();
    return;
  }

  await db.collection("plantcms").updateOne(
    { _id: plant._id, "subtypes._id": pandurang._id },
    { $set: { "subtypes.$.sowingMortality": cmsPlan.pandurangMort } }
  );
  await db.collection("plantcms").updateOne(
    { _id: plant._id, "subtypes._id": taiwan._id },
    {
      $set: {
        "subtypes.$.sowingMortality": cmsPlan.taiwanMort,
        "subtypes.$.plantReadyDays": cmsPlan.taiwanReady,
      },
    }
  );
  // Keep plant default at 15 for other Papaya subtypes.
  await db.collection("plantcms").updateOne(
    { _id: plant._id },
    { $set: { sowingMortality: 15, sowingBuffer: 15 } }
  );
  console.log("Updated Plant CMS (Pandurang 40%, Taiwan 15%/15d, plant default 15%)");

  for (const plan of entryPlans) {
    await db.collection("sowingentries").updateOne(
      { _id: plan._id },
      {
        $set: {
          sowingBufferPct: plan.to.sowingBufferPct,
          bufferPlants: plan.to.bufferPlants,
          excessPlants: plan.to.shownExcess,
        },
      }
    );
  }
  console.log(`Updated ${entryPlans.length} Pandurang sowing entries`);

  const slotDocs = await db.collection("plantslots").find({ plantId: plant._id }).toArray();
  let slotsTouched = 0;
  for (const doc of slotDocs) {
    let changed = false;
    for (const st of doc.subtypeSlots || []) {
      if (String(st.subtypeId) !== String(taiwan._id)) continue;
      for (const slot of st.slots || []) {
        if ((Number(slot.plantReadyDays) || 0) === TAIWAN_READY_DAYS) continue;
        slot.plantReadyDays = TAIWAN_READY_DAYS;
        changed = true;
        slotsTouched += 1;
      }
    }
    if (changed) {
      await db.collection("plantslots").updateOne(
        { _id: doc._id },
        { $set: { subtypeSlots: doc.subtypeSlots } }
      );
    }
  }
  console.log(`Updated ${slotsTouched} Taiwan slot plantReadyDays → ${TAIWAN_READY_DAYS}`);

  await mongoose.disconnect();
  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
