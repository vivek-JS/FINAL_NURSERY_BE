import DoseTask from "../../models/doseTask.model.js";
import CropPlan from "../../models/cropPlan.model.js";
import { inputSummary } from "./scheduleRules.js";
import { daysBetweenIST, startOfDayIST, todayStartIST } from "./istDay.js";

const CLOSED = new Set(["SENT", "DELIVERED", "DONE", "SKIPPED"]);

export function chipState(status, dueDate, today = todayStartIST()) {
  if (status === "FAILED") return "FAILED";
  if (status === "SKIPPED") return "SKIPPED";
  if (CLOSED.has(status)) return "SENT";
  const due = startOfDayIST(dueDate);
  const day = startOfDayIST(today);
  if (!due || !day) return "LOCKED";
  if (due.getTime() > day.getTime()) return "LOCKED";
  if (due.getTime() === day.getTime()) return "DUE";
  return "OVERDUE";
}

export function chipsFromTasks(tasks, today = todayStartIST()) {
  return [...tasks]
    .sort((a, b) => a.doseNo - b.doseNo)
    .map((task) => ({
      doseNo: task.doseNo,
      dueDate: task.dueDate,
      status: task.status,
      chip: chipState(task.status, task.dueDate, today),
      titleMr: task.titleMr || task.snapshot?.title?.mr || "",
      titleEn: task.titleEn || task.snapshot?.title?.en || "",
      inputSummary: task.inputSummary || inputSummary(task.snapshot?.inputs) || "",
    }));
}

export function decorateChips(chips, today = todayStartIST()) {
  return (chips || []).map((chip) => ({
    ...chip,
    chip: chipState(chip.status, chip.dueDate, today),
  }));
}

export function overdueBanner(chips, today = todayStartIST()) {
  const hit = (chips || []).find((chip) => chip.chip === "OVERDUE" || chipState(chip.status, chip.dueDate, today) === "OVERDUE");
  if (!hit) return null;
  const late = daysBetweenIST(hit.dueDate, today);
  return {
    doseNo: hit.doseNo,
    daysLate: late,
    text: `D${hit.doseNo} Overdue: follow-up required, ${late} day${late === 1 ? "" : "s"} late`,
  };
}

export async function refreshDoseChips(planIds) {
  const ids = [...new Set((planIds || []).filter(Boolean).map(String))];
  if (!ids.length) return;
  const tasks = await DoseTask.find({ cropPlanId: { $in: ids } })
    .select("cropPlanId doseNo dueDate status snapshot")
    .lean();
  const grouped = new Map();
  for (const task of tasks) {
    const key = String(task.cropPlanId);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(task);
  }
  const ops = ids.map((id) => ({
    updateOne: {
      filter: { _id: id },
      update: { $set: { doseChips: chipsFromTasks(grouped.get(id) || []).map(({ chip, ...rest }) => rest) } },
    },
  }));
  await CropPlan.bulkWrite(ops, { ordered: false });
}
