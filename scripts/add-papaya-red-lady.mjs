/**
 * Add Papaya / Red Lady with Taiwan slot settings and no list rate.
 * Also adds a seed product so excess sowing can calculate packets.
 *
 *   node scripts/add-papaya-red-lady.mjs
 */
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import Product from "../models/product.model.js";
import { createSlotsForNewSubtype } from "../controllers/plantcms.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const NAME = "Red Lady";

function sameName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

async function main() {
  const uri = process.env.MONGO_URL || process.env.MONGODB_URI;
  if (!uri) {
    console.error("Missing MONGO_URL");
    process.exit(1);
  }
  await mongoose.connect(uri);
  const plant = await PlantCms.findOne({ name: /^papaya$/i });
  if (!plant) throw new Error("Papaya not found");
  const taiwan = (plant.subtypes || []).find((row) => sameName(row.name) === "taiwan");
  if (!taiwan) throw new Error("Taiwan not found");

  let subtype = (plant.subtypes || []).find((row) => sameName(row.name) === "redlady");
  if (!subtype) {
    plant.subtypes.push({
      name: NAME,
      description: taiwan.description || "",
      rates: [19],
      monthlyRates: [],
      raisingRate: 0,
      isBillable: taiwan.isBillable !== false,
      dailyDispatch: Number(taiwan.dailyDispatch) || 0,
      buffer: Number(taiwan.buffer) || 0,
      plantReadyDays: Number(taiwan.plantReadyDays) || 0,
      sowingMortality: taiwan.sowingMortality ?? null,
      slotDays: taiwan.slotDays,
      slotStartDate: taiwan.slotStartDate,
      slotEndDate: taiwan.slotEndDate,
      slotCapacity: taiwan.slotCapacity,
    });
    await plant.save();
    subtype = plant.subtypes[plant.subtypes.length - 1];
    console.log("added subtype", String(subtype._id));
  } else {
    subtype.rates = [19];
    subtype.monthlyRates = [];
    await plant.save();
    console.log("subtype already present", String(subtype._id));
  }

  const slotDocs = await PlantSlot.find({ plantId: plant._id }).select("year subtypeSlots.subtypeId").lean();
  const hasSlots = slotDocs.some((doc) =>
    (doc.subtypeSlots || []).some((row) => String(row.subtypeId) === String(subtype._id))
  );
  if (!hasSlots) {
    const createdSlots = await createSlotsForNewSubtype(plant._id, subtype._id, subtype);
    if (!createdSlots) throw new Error("Slot creation failed");
    console.log("slots created");
  } else {
    console.log("slots already present");
  }

  const existingProduct = await Product.findOne({
    plantId: plant._id,
    subtypeId: subtype._id,
    category: { $regex: /^seeds$/i },
    isActive: true,
  }).select("_id name");
  if (!existingProduct) {
    const taiwanProduct = await Product.findOne({
      plantId: plant._id,
      subtypeId: taiwan._id,
      category: { $regex: /^seeds$/i },
      purpose: "production",
      isActive: true,
    }).lean();
    if (!taiwanProduct) throw new Error("Taiwan seed product not found");
    const created = await Product.create({
      code: "RAG-PAPAYA-REDLADY",
      name: NAME,
      category: "seeds",
      purpose: "production",
      plantId: plant._id,
      subtypeId: subtype._id,
      primaryUnit: taiwanProduct.primaryUnit,
      secondaryUnit: taiwanProduct.secondaryUnit,
      conversionFactor: taiwanProduct.conversionFactor,
      tentativePlantsPerPacket: taiwanProduct.tentativePlantsPerPacket,
      minStockLevel: 0,
      currentStock: 0,
      stockValue: 0,
      averagePrice: 0,
      gst: 0,
      isActive: true,
      isRamAgriSales: false,
      createdBy: taiwanProduct.createdBy,
    });
    console.log("seed product", String(created._id), created.code);
  } else {
    console.log("seed product already present", existingProduct.name);
  }

  const fresh = await PlantCms.findById(plant._id).lean();
  const saved = (fresh.subtypes || []).find((row) => sameName(row.name) === "redlady");
  console.log(
    JSON.stringify({
      name: saved?.name,
      rates: saved?.rates,
      plantReadyDays: saved?.plantReadyDays,
      sowingMortality: saved?.sowingMortality,
      slotDays: saved?.slotDays,
      slotStartDate: saved?.slotStartDate,
      slotEndDate: saved?.slotEndDate,
      slotCapacity: saved?.slotCapacity,
    })
  );
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
