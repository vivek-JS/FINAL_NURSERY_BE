import DoseSchedule from "../../models/doseSchedule.model.js";
import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import { addDaysIST, startOfDayIST } from "./istDay.js";
import { chipsFromTasks } from "./doseChips.js";
import { snapshotFromDose } from "./scheduleRules.js";
import { sessionOpts, withTxn } from "./withTxn.js";

function publicDose(task, today) {
  const chip = chipsFromTasks([task], today)[0];
  return {
    id: task._id,
    doseNo: task.doseNo,
    dueDate: task.dueDate,
    status: task.status,
    chip: chip?.chip || "LOCKED",
    title: task.snapshot?.title || { mr: "", en: "" },
    stage: task.snapshot?.stage || "",
    offsetDays: task.snapshot?.offsetDays ?? 0,
    method: task.snapshot?.method || "",
    inputs: task.snapshot?.inputs || [],
    inputSummary: chip?.inputSummary || "",
    messages: task.snapshot?.messages || {},
    sendMode: task.snapshot?.sendMode || "MANUAL",
    sendTime: task.snapshot?.sendTime || "09:00",
  };
}

function publicPlan(plan) {
  return {
    id: plan._id,
    orderNo: plan.orderNo,
    farmerName: plan.farmerName,
    village: plan.village,
    mobile: plan.mobile,
    varietyLabel: plan.varietyLabel,
    quantity: plan.quantity,
    dispatchDate: plan.dispatchDate,
    lagwadDate: plan.lagwadDate,
    status: plan.status,
    doseChips: chipsFromTasks(
      (plan.doseChips || []).map((chip) => ({
        doseNo: chip.doseNo,
        dueDate: chip.dueDate,
        status: chip.status,
        snapshot: { title: { mr: chip.titleMr, en: chip.titleEn }, inputs: [] },
        inputSummary: chip.inputSummary,
      }))
    ),
  };
}

function bind(query, session) {
  return session ? query.session(session) : query;
}

async function writeLagwad(session, { cropPlanId, schedule, lagwad, userId, reason, lat, lng }) {
  const opts = sessionOpts(session);
  const plan = await bind(CropPlan.findById(cropPlanId), session);
  if (!plan || plan.status === "CANCELLED") {
    const error = new Error(plan ? "This order is cancelled" : "Crop plan not found");
    error.statusCode = plan ? 409 : 404;
    throw error;
  }
  const existing = await bind(DoseTask.find({ cropPlanId: plan._id }), session);
  const byNo = new Map(existing.map((task) => [task.doseNo, task]));

  for (const dose of schedule.doses) {
    const due = addDaysIST(lagwad, dose.offsetDays);
    const found = byNo.get(dose.doseNo);
    if (!found) {
      const [created] = await DoseTask.create(
        [
          {
            cropPlanId: plan._id,
            orderNo: plan.orderNo,
            farmerId: plan.farmerId,
            plantId: plan.plantId,
            subtypeId: plan.subtypeId,
            doseNo: dose.doseNo,
            scheduleVersion: schedule.version,
            lagwadDate: lagwad,
            snapshot: snapshotFromDose(dose),
            dueDate: due,
            status: "PENDING",
          },
        ],
        opts
      );
      byNo.set(dose.doseNo, created);
      continue;
    }
    if (found.status !== "PENDING") continue;
    found.dueDate = due;
    found.lagwadDate = lagwad;
    found.scheduleVersion = schedule.version;
    found.snapshot = snapshotFromDose(dose);
    await found.save(opts);
  }

  const tasks = [...byNo.values()].sort((a, b) => a.doseNo - b.doseNo);
  plan.lagwadDate = lagwad;
  plan.status = "PLANTED";
  plan.lastOutcome = null;
  plan.lastOutcomeAt = null;
  plan.nextFollowUpDate = null;
  plan.doseChips = chipsFromTasks(tasks).map(({ chip, ...rest }) => rest);
  plan.lagwadHistory.push({
    date: lagwad,
    changedBy: userId || null,
    changedAt: new Date(),
    reason: reason || "Planted on call",
    lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
    lng: Number.isFinite(Number(lng)) ? Number(lng) : null,
  });
  await plan.save(opts);
  return tasks;
}

export async function applyLagwadDate({ cropPlanId, lagwadDate, userId, reason, lat, lng }) {
  const lagwad = startOfDayIST(lagwadDate);
  if (!lagwad) {
    const error = new Error("Planting date is required");
    error.statusCode = 400;
    throw error;
  }

  const plan = await CropPlan.findById(cropPlanId);
  if (!plan) {
    const error = new Error("Crop plan not found");
    error.statusCode = 404;
    throw error;
  }
  if (plan.status === "CANCELLED") {
    const error = new Error("This order is cancelled");
    error.statusCode = 409;
    throw error;
  }

  // Prefer published schedule; if not published yet, still save lagwad (no dose tasks).
  const schedule = await DoseSchedule.findOne({
    plantId: plan.plantId,
    subtypeId: plan.subtypeId,
    status: "PUBLISHED",
  }).lean();

  let tasks = [];
  if (schedule?.doses?.length) {
    tasks = await withTxn((session) =>
      writeLagwad(session, { cropPlanId: plan._id, schedule, lagwad, userId, reason, lat, lng })
    );
  } else {
    // Lagwad-only save — dose schedule can be published later and applied on next edit/publish.
    plan.lagwadDate = lagwad;
    plan.status = "PLANTED";
    plan.lastOutcome = null;
    plan.lastOutcomeAt = null;
    plan.nextFollowUpDate = null;
    plan.doseChips = [];
    plan.lagwadHistory.push({
      date: lagwad,
      changedBy: userId || null,
      changedAt: new Date(),
      reason: reason || "Planted on call (schedule not published yet)",
      lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
      lng: Number.isFinite(Number(lng)) ? Number(lng) : null,
    });
    await plan.save();
  }

  const fresh = await CropPlan.findById(plan._id).lean();
  return {
    plan: publicPlan(fresh),
    doses: tasks.map((task) => publicDose(task)),
    scheduleMissing: !schedule,
  };
}
