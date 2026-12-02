/**
 * One-shot: set freePlantsPerCrate = 1 on Watermelon and Muskmelon plant CMS docs.
 * Usage: node scripts/setWatermelonFreePerCrate.js
 * Requires MONGO_URI or MONGODB_URI in env / .env
 */
import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";

const uri =
  process.env.MONGO_URL ||
  process.env.MONGO_URI ||
  process.env.MONGODB_URI ||
  process.env.DATABASE ||
  "";

if (!uri) {
  console.error("Set MONGO_URL / MONGO_URI / MONGODB_URI");
  process.exit(1);
}

await mongoose.connect(uri);
const watermelon = await PlantCms.updateMany(
  { name: { $regex: /^watermelon$/i } },
  { $set: { freePlantsPerCrate: 1 } }
);
const muskmelon = await PlantCms.updateMany(
  { name: { $regex: /musk\s*melon|खरबूज/i } },
  { $set: { freePlantsPerCrate: 1 } }
);
console.log(
  `Watermelon matched ${watermelon.matchedCount}, modified ${watermelon.modifiedCount}`
);
console.log(
  `Muskmelon matched ${muskmelon.matchedCount}, modified ${muskmelon.modifiedCount}`
);
await mongoose.disconnect();
