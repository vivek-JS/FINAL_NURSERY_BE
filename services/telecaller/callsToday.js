import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import { addDaysIST, formatIstDay, startOfDayIST, todayStartIST } from "./istDay.js";
import { decorateChips, overdueBanner } from "./doseChips.js";
import { fillMessage, inputSummary } from "./scheduleRules.js";

const OPEN = ["PENDING", "PLANTED", "NOT_PLANTED"];
const DOSE_CROPS = { varietyLabel: { $regex: "banana|केळ|kela|papaya|पपई", $options: "i" } };
const SEASON_START = startOfDayIST("2026-11-22T00:00:00+05:30");

function doseCropsSince(query) {
  const dispatch = { ...(query.dispatchDate || {}) };
  const current = dispatch.$gte ? new Date(dispatch.$gte).getTime() : 0;
  dispatch.$gte = new Date(Math.max(SEASON_START.getTime(), current));
  return { ...query, ...DOSE_CROPS, dispatchDate: dispatch };
}

function range(day) {
  const start = startOfDayIST(day);
  return { $gte: start, $lt: addDaysIST(start, 1) };
}

export async function callsToday(filter = "all") {
  const today = todayStartIST();
  const yesterday = addDaysIST(today, -1);
  const tomorrow = addDaysIST(today, 1);
  const windowStart = addDaysIST(today, -30);
  const base = { status: { $ne: "CANCELLED" } };

  let query = base;
  if (filter === "dispatchTomorrow") {
    query = { ...base, dispatchDate: range(tomorrow), status: { $in: OPEN } };
  } else if (filter === "dispatchYesterday") {
    query = { ...base, dispatchDate: range(yesterday), status: { $in: OPEN } };
  } else if (filter === "lagwadMissing") {
    query = {
      status: "PENDING",
      lagwadDate: null,
      dispatchDate: { $gte: windowStart, $lte: today },
    };
  } else if (filter === "retry") {
    query = {
      status: { $in: ["PENDING", "NOT_PLANTED"] },
      nextFollowUpDate: { $ne: null, $lt: addDaysIST(today, 1) },
    };
  } else {
    query = {
      status: { $in: OPEN },
      dispatchDate: { $gte: SEASON_START, $lt: tomorrow },
    };
  }

  query = doseCropsSince(query);
  const [rows, pendingCount] = await Promise.all([
    CropPlan.find(query).sort({ dispatchDate: 1, farmerName: 1 }).lean(),
    CropPlan.countDocuments(query),
  ]);
  const doseByPlan = await actionDoses(rows, today);

  const cards = rows.map((plan) => {
    const doseChips = decorateChips(plan.doseChips || [], today);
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
      attemptNo: plan.attemptNo || 0,
      doseChips,
      overdue: overdueBanner(doseChips, today),
      actionDose: doseByPlan.get(String(plan._id)) || null,
    };
  });

  cards.sort((a, b) => {
    const aLate = a.overdue ? 0 : a.lagwadDate ? 2 : 1;
    const bLate = b.overdue ? 0 : b.lagwadDate ? 2 : 1;
    if (aLate !== bLate) return aLate - bLate;
    return new Date(a.dispatchDate || 0) - new Date(b.dispatchDate || 0);
  });

  // pendingCount is full DB match; cards is the full list (no artificial 200 cap).
  return { pendingCount, cards, returnedCount: cards.length };
}

async function actionDoses(plans, today) {
  const ids = plans.map((plan) => plan._id);
  const found = new Map();
  if (!ids.length) return found;
  const tasks = await DoseTask.find({
    cropPlanId: { $in: ids },
    status: { $in: ["PENDING", "FAILED"] },
  })
    .select("cropPlanId doseNo dueDate status snapshot")
    .lean();
  const grouped = new Map();
  for (const task of tasks) {
    const key = String(task.cropPlanId);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(task);
  }
  const plansById = new Map(plans.map((plan) => [String(plan._id), plan]));
  for (const [key, list] of grouped) {
    list.sort((a, b) => new Date(a.dueDate || 0) - new Date(b.dueDate || 0));
    const due = list.find((task) => {
      const day = startOfDayIST(task.dueDate);
      return day && day.getTime() <= today.getTime();
    });
    const task = due || list[0];
    const plan = plansById.get(key);
    const titleMr = task.snapshot?.title?.mr || task.snapshot?.stage || "";
    const titleEn = task.snapshot?.title?.en || task.snapshot?.stage || "";
    found.set(key, {
      id: task._id,
      doseNo: task.doseNo,
      dueDate: task.dueDate,
      offsetDays: task.snapshot?.offsetDays ?? null,
      titleMr,
      titleEn,
      chip: (() => {
        const day = startOfDayIST(task.dueDate);
        if (!day) return "LOCKED";
        if (day.getTime() < today.getTime()) return "OVERDUE";
        if (day.getTime() === today.getTime()) return "DUE";
        return "LOCKED";
      })(),
      message: doseText(task, plan),
    });
  }
  return found;
}

function doseText(task, plan) {
  const inputs = task.snapshot?.inputs || [];
  const first = inputs[0] || {};
  return fillMessage(task.snapshot?.messages?.mr || task.snapshot?.messages?.en || "", {
    farmer_name: plan?.farmerName || "",
    lagwad_date: formatIstDay(plan?.lagwadDate),
    days: task.snapshot?.offsetDays ?? "",
    inputs_list: inputSummary(inputs),
    product: first.name || "",
    qty: [first.qty, first.unit].filter(Boolean).join(" "),
    acre: "",
    next_dose_date: "",
  }).trim();
}
