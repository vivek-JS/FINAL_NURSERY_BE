import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import { chipState } from "./doseChips.js";
import { inputSummary } from "./scheduleRules.js";

const CROPS = {
  banana: /banana|केळ|kela|केळी/i,
  papaya: /papaya|पपई|papai/i,
  all: /banana|केळ|kela|केळी|papaya|पपई|papai/i,
};

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function parseDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw badRequest("Select a valid from and to date");
  }
  const utc = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== value) {
    throw badRequest("Select a valid from and to date");
  }
  return new Date(`${value}T00:00:00+05:30`);
}

export async function exportDoses({ from, to, dateType = "dispatch", crop = "all" } = {}) {
  const start = parseDay(from);
  const end = new Date(parseDay(to).getTime() + 86400000);
  if (start >= end) throw badRequest("From date must be on or before to date");
  if (!["dispatch", "lagwad", "doseDue"].includes(dateType)) throw badRequest("Invalid date type");
  if (!Object.prototype.hasOwnProperty.call(CROPS, crop)) throw badRequest("Invalid crop");

  const range = { $gte: start, $lt: end };
  const query = {
    status: { $ne: "CANCELLED" },
    varietyLabel: { $regex: CROPS[crop].source, $options: "i" },
  };

  if (dateType === "dispatch") query.dispatchDate = range;
  else if (dateType === "lagwad") query.lagwadDate = range;
  else {
    const [taskIds, chipPlans] = await Promise.all([
      DoseTask.distinct("cropPlanId", { dueDate: range }),
      CropPlan.find({ ...query, doseChips: { $elemMatch: { dueDate: range } } }).select("_id").lean(),
    ]);
    query._id = { $in: [...taskIds, ...chipPlans.map((p) => p._id)] };
  }

  const plans = await CropPlan.find(query).sort({ dispatchDate: 1, farmerName: 1 }).lean();
  const byPlan = new Map(plans.map((p) => [String(p._id), new Map()]));

  for (const plan of plans) {
    for (const chip of plan.doseChips || []) {
      byPlan.get(String(plan._id)).set(Number(chip.doseNo), {
        doseNo: Number(chip.doseNo),
        dueDate: chip.dueDate || null,
        status: chip.status,
        titleEn: chip.titleEn || "",
        titleMr: chip.titleMr || "",
        inputSummary: chip.inputSummary || "",
        sentAt: null,
        notes: "",
      });
    }
  }

  const ids = plans.map((p) => p._id);
  for (let i = 0; i < ids.length; i += 1000) {
    const tasks = await DoseTask.find({ cropPlanId: { $in: ids.slice(i, i + 1000) } })
      .select("cropPlanId doseNo dueDate status sentAt notes skipReason snapshot")
      .lean();
    for (const task of tasks) {
      byPlan.get(String(task.cropPlanId))?.set(Number(task.doseNo), {
        doseNo: Number(task.doseNo),
        dueDate: task.dueDate || null,
        status: task.status,
        titleEn: task.snapshot?.title?.en || "",
        titleMr: task.snapshot?.title?.mr || "",
        inputSummary: inputSummary(task.snapshot?.inputs || []),
        sentAt: task.sentAt || null,
        notes: task.notes || task.skipReason || "",
      });
    }
  }

  let farmers = plans.map((plan) => {
    const doses = Array.from(byPlan.get(String(plan._id)).values())
      .sort((a, b) => a.doseNo - b.doseNo)
      .map((dose) => ({
        ...dose,
        chip: chipState(dose.status, dose.dueDate),
        sent: ["SENT", "DELIVERED", "DONE"].includes(dose.status),
      }));
    const history = plan.lagwadHistory || [];
    return {
      id: String(plan._id),
      orderNo: plan.orderNo,
      farmerName: plan.farmerName || "",
      mobile: plan.mobile || "",
      village: plan.village || "",
      varietyLabel: plan.varietyLabel || "",
      quantity: plan.quantity || 0,
      dispatchDate: plan.dispatchDate || null,
      lagwadDate: plan.lagwadDate || null,
      status: plan.status,
      lastOutcome: plan.lastOutcome || "",
      lastOutcomeAt: plan.lastOutcomeAt || null,
      nextFollowUpDate: plan.nextFollowUpDate || null,
      attemptNo: plan.attemptNo || 0,
      remark: history.length ? history[history.length - 1].reason || "" : "",
      doses,
    };
  });

  if (dateType === "doseDue") {
    farmers = farmers.filter((f) => f.doses.some((d) => {
      if (!d.dueDate) return false;
      const time = new Date(d.dueDate).getTime();
      return time >= start.getTime() && time < end.getTime();
    }));
  }

  return { from, to, dateType, crop, farmers };
}
