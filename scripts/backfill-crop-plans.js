/**
 * Create CropPlans for farmer orders whose delivery date falls in the next 7 IST days.
 * Offline only. Does not scan the full order book.
 *
 *   node scripts/backfill-crop-plans.js
 */
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import Order from "../models/order.model.js";
import { addDaysIST, todayStartIST } from "../services/telecaller/istDay.js";
import { syncCropPlansForOrder } from "../services/telecaller/syncCropPlans.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const uri = process.env.MONGO_URL || process.env.PROD_MONGO_URL || process.env.STAGE_MONGO_URL;

async function main() {
  if (!uri) throw new Error("MONGO_URL is not set");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const start = addDaysIST(todayStartIST(), -1);
  const end = addDaysIST(todayStartIST(), 8);
  const orders = await Order.find({
    deliveryDate: { $gte: start, $lt: end },
    dealerOrder: { $ne: true },
    farmer: { $ne: null },
    orderStatus: { $nin: ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"] },
  })
    .select("_id")
    .lean();

  let done = 0;
  for (let i = 0; i < orders.length; i += 20) {
    const slice = orders.slice(i, i + 20);
    await Promise.all(slice.map((row) => syncCropPlansForOrder(row._id)));
    done += slice.length;
    console.log(`[telecaller] crop plans ${done}/${orders.length}`);
  }
  console.log(`[telecaller] finished ${done} orders`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState) await mongoose.disconnect();
  });
