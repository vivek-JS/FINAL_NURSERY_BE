import DoseSchedule from "../../models/doseSchedule.model.js";
import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import PlantCms from "../../models/plantCms.model.js";
import { addDaysIST } from "./istDay.js";
import { refreshDoseChips } from "./doseChips.js";
import { snapshotFromDose, validateDoses } from "./scheduleRules.js";
import { sessionOpts, withTxn } from "./withTxn.js";

async function varietyNames(plantId, subtypeId) {
  const plant = await PlantCms.findById(plantId).select("name subtypes._id subtypes.name").lean();
  if (!plant) return null;
  const subtype = plant.subtypes?.find((row) => String(row._id) === String(subtypeId));
  if (!subtype) return null;
  return { plantName: plant.name, subtypeName: subtype.name };
}

function cleanPlantingDose(value) {
  if (!value || typeof value !== "object") return null;
  return {
    title: {
      mr: String(value.title?.mr || "").trim() || "D0 · लागवड करताना",
      en: String(value.title?.en || "").trim() || "D0 · At planting",
    },
    messages: {
      mr: String(value.messages?.mr || ""),
      hi: String(value.messages?.hi || value.messages?.mr || ""),
      en: String(value.messages?.en || value.messages?.mr || ""),
    },
  };
}

export async function listSchedules(plantId) {
  const filter = { status: { $ne: "ARCHIVED" } };
  if (plantId) filter.plantId = plantId;
  return DoseSchedule.find(filter)
    .select("plantId subtypeId plantName subtypeName version status plantingDose doses publishedAt updatedAt")
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();
}

export async function saveDraft({ id, plantId, subtypeId, doses, plantingDose, userId }) {
  const names = await varietyNames(plantId, subtypeId);
  if (!names) {
    const error = new Error("Crop variety not found");
    error.statusCode = 404;
    throw error;
  }
  const cleanDoses = Array.isArray(doses) ? doses : [];
  const nextPlanting = cleanPlantingDose(plantingDose);

  if (id) {
    const schedule = await DoseSchedule.findById(id);
    if (!schedule) {
      const error = new Error("Schedule not found");
      error.statusCode = 404;
      throw error;
    }
    if (schedule.status !== "DRAFT") {
      const error = new Error("Only a draft can be edited. Published schedules stay as they were.");
      error.statusCode = 409;
      throw error;
    }
    schedule.plantId = plantId;
    schedule.subtypeId = subtypeId;
    schedule.plantName = names.plantName;
    schedule.subtypeName = names.subtypeName;
    schedule.doses = cleanDoses;
    if (nextPlanting) schedule.plantingDose = nextPlanting;
    await schedule.save();
    return schedule.toObject();
  }

  const existing = await DoseSchedule.findOne({ plantId, subtypeId, status: "DRAFT" });
  if (existing) {
    if (nextPlanting && !String(existing.plantingDose?.messages?.mr || existing.plantingDose?.messages?.en || "").trim()) {
      existing.plantingDose = nextPlanting;
      if (cleanDoses.length) existing.doses = cleanDoses;
      await existing.save();
    }
    return existing.toObject();
  }

  const latest = await DoseSchedule.findOne({ plantId, subtypeId }).sort({ version: -1 }).select("version").lean();
  const created = await DoseSchedule.create({
    plantId,
    subtypeId,
    plantName: names.plantName,
    subtypeName: names.subtypeName,
    version: (latest?.version || 0) + 1,
    status: "DRAFT",
    plantingDose: nextPlanting || undefined,
    doses: cleanDoses,
    publishedBy: userId || null,
  });
  return created.toObject();
}

async function rebuildPending(schedule) {
  const doseNos = schedule.doses.map((dose) => dose.doseNo);
  await DoseTask.updateMany(
    {
      plantId: schedule.plantId,
      subtypeId: schedule.subtypeId,
      status: "PENDING",
      doseNo: { $nin: doseNos },
    },
    { $set: { status: "SKIPPED", skipReason: "schedule published" } }
  );

  for (const dose of schedule.doses) {
    const snap = snapshotFromDose(dose);
    await DoseTask.updateMany(
      {
        plantId: schedule.plantId,
        subtypeId: schedule.subtypeId,
        status: "PENDING",
        doseNo: dose.doseNo,
      },
      [
        {
          $set: {
            scheduleVersion: schedule.version,
            dueDate: { $add: ["$lagwadDate", dose.offsetDays * 86400000] },
            snapshot: snap,
          },
        },
      ]
    );
  }

  const plans = await CropPlan.find({
    plantId: schedule.plantId,
    subtypeId: schedule.subtypeId,
    lagwadDate: { $ne: null },
    status: "PLANTED",
  })
    .select("_id lagwadDate orderNo farmerId")
    .lean();

  const planIds = plans.map((plan) => plan._id);
  if (!planIds.length) return 0;

  const present = await DoseTask.find({ cropPlanId: { $in: planIds } }).select("cropPlanId doseNo").lean();
  const have = new Set(present.map((row) => `${row.cropPlanId}:${row.doseNo}`));
  const inserts = [];
  for (const plan of plans) {
    for (const dose of schedule.doses) {
      if (have.has(`${plan._id}:${dose.doseNo}`)) continue;
      inserts.push({
        cropPlanId: plan._id,
        orderNo: plan.orderNo,
        farmerId: plan.farmerId,
        plantId: schedule.plantId,
        subtypeId: schedule.subtypeId,
        doseNo: dose.doseNo,
        scheduleVersion: schedule.version,
        lagwadDate: plan.lagwadDate,
        snapshot: snapshotFromDose(dose),
        dueDate: addDaysIST(plan.lagwadDate, dose.offsetDays),
        status: "PENDING",
      });
    }
  }
  if (inserts.length) await DoseTask.insertMany(inserts, { ordered: false });
  await refreshDoseChips(planIds);
  return planIds.length;
}

export async function publishSchedule({ id, userId, applyToPending }) {
  const schedule = await DoseSchedule.findById(id);
  if (!schedule) {
    const error = new Error("Schedule not found");
    error.statusCode = 404;
    throw error;
  }
  if (schedule.status === "ARCHIVED") {
    const error = new Error("This version is archived");
    error.statusCode = 409;
    throw error;
  }
  const problems = validateDoses(schedule.doses);
  if (problems.length) {
    const error = new Error(problems[0]);
    error.statusCode = 400;
    error.problems = problems;
    throw error;
  }

  await withTxn(async (session) => {
    const opts = sessionOpts(session);
    await DoseSchedule.updateMany(
      {
        plantId: schedule.plantId,
        subtypeId: schedule.subtypeId,
        status: "PUBLISHED",
        _id: { $ne: schedule._id },
      },
      { $set: { status: "ARCHIVED" } },
      opts
    );
    if (session) schedule.$session(session);
    schedule.status = "PUBLISHED";
    schedule.publishedAt = new Date();
    schedule.publishedBy = userId || null;
    await schedule.save(opts);
  });

  let pendingPlans = 0;
  if (applyToPending) pendingPlans = await rebuildPending(schedule);
  return { schedule: schedule.toObject(), pendingPlans };
}
