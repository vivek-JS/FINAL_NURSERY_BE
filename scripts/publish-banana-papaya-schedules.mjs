/**
 * Fill Banana G9 + Papaya drafts from ERP templates JSON, publish, apply to planted.
 *
 * Usage (on droplet):
 *   node scripts/publish-banana-papaya-schedules.mjs /path/to/dose-templates-dump.json
 */
import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";
import DoseSchedule from "../models/doseSchedule.model.js";
import { saveDraft, publishSchedule } from "../services/telecaller/publishSchedule.js";

const uri = process.env.MONGO_URL || process.env.PROD_MONGO_URL || process.env.MONGODB_URI;
const dumpPath = process.argv[2] || "/tmp/dose-templates-dump.json";

function matchPlant(plants, re) {
  return plants.find((row) => re.test(String(row.name || "")));
}

function matchSubtype(plant, re) {
  return (plant?.subtypes || []).find((row) => re.test(String(row.name || ""))) || plant?.subtypes?.[0];
}

async function upsertAndPublish({ plantId, subtypeId, doses, plantingDose, label }) {
  const draft = await saveDraft({ plantId, subtypeId, doses, plantingDose });
  // saveDraft may return existing draft without overwriting doses if D0 already set —
  // force full template onto the DRAFT row.
  const schedule = await DoseSchedule.findById(draft._id || draft.id);
  if (!schedule) throw new Error(`${label}: draft missing after save`);
  if (schedule.status !== "DRAFT") {
    // create a fresh draft version if somehow published empty
    const latest = await DoseSchedule.findOne({ plantId, subtypeId }).sort({ version: -1 }).select("version").lean();
    const created = await DoseSchedule.create({
      plantId,
      subtypeId,
      plantName: schedule.plantName,
      subtypeName: schedule.subtypeName,
      version: (latest?.version || 0) + 1,
      status: "DRAFT",
      plantingDose,
      doses,
    });
    const published = await publishSchedule({ id: created._id, applyToPending: true });
    return { label, id: String(created._id), version: created.version, doses: doses.length, pendingPlans: published.pendingPlans, status: "PUBLISHED" };
  }
  schedule.doses = doses;
  schedule.plantingDose = plantingDose;
  await schedule.save();
  const published = await publishSchedule({ id: schedule._id, applyToPending: true });
  return {
    label,
    id: String(schedule._id),
    version: schedule.version,
    doses: doses.length,
    pendingPlans: published.pendingPlans,
    status: published.schedule?.status || "PUBLISHED",
  };
}

await mongoose.connect(uri);
const dump = JSON.parse(fs.readFileSync(dumpPath, "utf8"));
const plants = await PlantCms.find({}).select("name subtypes._id subtypes.name").lean();

const bananaPlant = matchPlant(plants, /banana|केळी|केळ/i);
const bananaSub = matchSubtype(bananaPlant, /g9|grand\s*naine/i);
const papayaPlant = matchPlant(plants, /papaya|पपई|papai/i);
const papayaSub = matchSubtype(papayaPlant, /./i);

if (!bananaPlant || !bananaSub) {
  console.error("Banana G9 not found in Plant CMS", { plant: bananaPlant?.name, subtypes: bananaPlant?.subtypes?.map((s) => s.name) });
  process.exit(1);
}
if (!papayaPlant || !papayaSub) {
  console.error("Papaya not found in Plant CMS", { plant: papayaPlant?.name, subtypes: papayaPlant?.subtypes?.map((s) => s.name) });
  process.exit(1);
}

const bananaTpl = dump["banana-g9"];
const papayaTpl = dump.papaya;
if (!bananaTpl?.doses?.length || !papayaTpl?.doses?.length) {
  console.error("Template dump missing banana-g9 / papaya doses");
  process.exit(1);
}

console.log("Banana", bananaPlant.name, "·", bananaSub.name, "→", bananaTpl.doses.length, "doses");
console.log("Papaya", papayaPlant.name, "·", papayaSub.name, "→", papayaTpl.doses.length, "doses");

const results = [];
results.push(
  await upsertAndPublish({
    label: "Banana G9",
    plantId: bananaPlant._id,
    subtypeId: bananaSub._id,
    doses: bananaTpl.doses,
    plantingDose: bananaTpl.plantingDose,
  })
);
results.push(
  await upsertAndPublish({
    label: `Papaya · ${papayaSub.name}`,
    plantId: papayaPlant._id,
    subtypeId: papayaSub._id,
    doses: papayaTpl.doses,
    plantingDose: papayaTpl.plantingDose,
  })
);

console.log(JSON.stringify(results, null, 2));

// Vivek #5016 sanity
const DoseTask = (await import("../models/doseTask.model.js")).default;
const CropPlan = (await import("../models/cropPlan.model.js")).default;
const vivek = await CropPlan.findOne({ orderNo: 5016 }).lean();
if (vivek) {
  const n = await DoseTask.countDocuments({ cropPlanId: vivek._id });
  console.log("Vivek #5016", { status: vivek.status, lagwadDate: vivek.lagwadDate, doseTasks: n });
}

await mongoose.disconnect();
