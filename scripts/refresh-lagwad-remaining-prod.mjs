/**
 * Re-stamp expectedPlants, expectedMortality, sellableRemaining on lagwad lines
 * for all active dispatch batches (isActive !== false).
 *
 *   node scripts/refresh-lagwad-remaining-prod.mjs
 *   node scripts/refresh-lagwad-remaining-prod.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import { refreshPlantOutwardExpected } from "../services/stockExpectedRefresh.service.js";
import { lagwadStockFields, stockToday } from "../utility/stockExpected.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const APPLY = process.argv.includes("--apply");
const qty = (n) => Math.max(0, Math.floor(Number(n) || 0));

function uri() {
  const url = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!url) throw new Error("PROD_MONGO_URL or MONGO_URL missing in .env");
  return url;
}

async function main() {
  console.log(
    APPLY
      ? "=== APPLY lagwad expected + sellableRemaining (active batches) ==="
      : "=== DRY RUN lagwad remaining refresh ==="
  );
  await mongoose.connect(uri());
  const today = stockToday();

  const batches = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber isActive")
    .lean();
  const batchIds = batches.map((b) => b._id);
  console.log(`Active batches: ${batchIds.length}`);

  const pos = await PlantOutward.find({ batchId: { $in: batchIds } })
    .select("batchId secondaryInward")
    .lean();
  const daysByBatch = new Map(
    (
      await DispatchBatch.find({ _id: { $in: batchIds } }).select("secondaryPlantReadyDays").lean()
    ).map((b) => [String(b._id), Number(b.secondaryPlantReadyDays) || 0])
  );

  let lagwadLines = 0;
  let wouldChange = 0;
  const samples = [];
  for (const po of pos) {
    const secondaryDays = daysByBatch.get(String(po.batchId)) || 0;
    for (const si of po.secondaryInward || []) {
      if (!si || si.oldStock) continue;
      lagwadLines += 1;
      const next = lagwadStockFields(si, today, secondaryDays);
      const mismatched =
        qty(si.expectedPlants) !== next.expectedPlants ||
        qty(si.expectedMortality) !== next.expectedMortality ||
        qty(si.sellableRemaining) !== next.sellableRemaining;
      if (mismatched) {
        wouldChange += 1;
        if (samples.length < 8 && next.sellableRemaining > 0) {
          samples.push({
            batchId: String(po.batchId),
            sowed: qty(si.totalQuantity),
            physical: qty(si.availableQuantity),
            was: {
              expected: qty(si.expectedPlants),
              sellable: qty(si.sellableRemaining),
            },
            next: {
              expected: next.expectedPlants,
              sellable: next.sellableRemaining,
            },
          });
        }
      }
    }
  }

  console.log(`Plant outwards: ${pos.length} · lagwad lines (excl. oldStock): ${lagwadLines}`);
  console.log(`Lines to update: ${wouldChange}`);
  for (const s of samples) {
    console.log(
      `  batch ${s.batchId} sowed ${s.sowed} phys ${s.physical} → expected ${s.was.expected}→${s.next.expected} sellable ${s.was.sellable}→${s.next.sellable}`
    );
  }

  if (!APPLY) {
    console.log("\nPass --apply to write.");
    await mongoose.disconnect();
    return;
  }

  const result = await refreshPlantOutwardExpected(
    { batchId: { $in: batchIds } },
    { today, force: true }
  );
  console.log(`\nWrote ${result.lines} lines on ${result.documents} plant outwards.`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});