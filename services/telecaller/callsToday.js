import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import DoseSchedule from "../../models/doseSchedule.model.js";
import { addDaysIST, formatIstDay, startOfDayIST, todayStartIST } from "./istDay.js";
import { decorateChips, overdueBanner } from "./doseChips.js";
import { fillMessage, inputSummary } from "./scheduleRules.js";

const OPEN = ["PENDING", "PLANTED", "NOT_PLANTED"];
const SEASON_START = startOfDayIST("2026-11-22T00:00:00+05:30");

const CROP_REGEX = {
  banana: /banana|केळ|kela|केळी/i,
  papaya: /papaya|पपई|papai/i,
  all: /banana|केळ|kela|केळी|papaya|पपई|papai/i,
};

function cropFilter(crop = "all") {
  const key = String(crop || "all").toLowerCase();
  const re = CROP_REGEX[key] || CROP_REGEX.all;
  return { varietyLabel: { $regex: re.source, $options: "i" } };
}

function doseCropsSince(query, crop = "all") {
  const dispatch = { ...(query.dispatchDate || {}) };
  const current = dispatch.$gte ? new Date(dispatch.$gte).getTime() : 0;
  dispatch.$gte = new Date(Math.max(SEASON_START.getTime(), current));
  return { ...query, ...cropFilter(crop), dispatchDate: dispatch };
}

function range(day) {
  const start = startOfDayIST(day);
  return { $gte: start, $lt: addDaysIST(start, 1) };
}

/** Due for action today: no follow-up parked in the future. */
function dueTodayClause(today, tomorrow) {
  return {
    $or: [
      { nextFollowUpDate: null },
      { nextFollowUpDate: { $lt: tomorrow } },
    ],
  };
}

export async function callsToday(filter = "all", crop = "all") {
  const today = todayStartIST();
  const yesterday = addDaysIST(today, -1);
  const tomorrow = addDaysIST(today, 1);
  const windowStart = addDaysIST(today, -30);
  const base = { status: { $ne: "CANCELLED" } };
  const cropKey = ["banana", "papaya"].includes(String(crop || "").toLowerCase())
    ? String(crop).toLowerCase()
    : "all";

  let query = base;
  if (filter === "dispatchTomorrow") {
    query = { ...base, dispatchDate: range(tomorrow), status: { $in: OPEN }, ...dueTodayClause(today, tomorrow) };
  } else if (filter === "dispatchYesterday") {
    query = { ...base, dispatchDate: range(yesterday), status: { $in: OPEN }, ...dueTodayClause(today, tomorrow) };
  } else if (filter === "lagwadMissing") {
    // Fresh lagwad queue — exclude parked NOT_YET / CALL_LATER / NO_ANSWER until follow-up day.
    query = {
      status: "PENDING",
      lagwadDate: null,
      lastOutcome: null,
      dispatchDate: { $gte: windowStart, $lte: today },
      ...dueTodayClause(today, tomorrow),
    };
  } else if (filter === "retry") {
    // Anything due again today after a prior outcome.
    query = {
      status: { $in: ["PENDING", "NOT_PLANTED", "PLANTED"] },
      lastOutcome: { $in: ["NOT_YET", "CALL_LATER", "NO_ANSWER"] },
      nextFollowUpDate: { $ne: null, $lt: tomorrow },
    };
  } else if (filter === "notYet") {
    // Tab: लागवड झाली नाही (parked + due). Include legacy rows missing lastOutcome.
    query = {
      status: "NOT_PLANTED",
      lagwadDate: null,
      dispatchDate: { $gte: SEASON_START, $lt: tomorrow },
      $or: [{ lastOutcome: "NOT_YET" }, { lastOutcome: null }, { lastOutcome: { $exists: false } }],
    };
  } else if (filter === "callLater") {
    query = {
      status: { $in: OPEN },
      lastOutcome: "CALL_LATER",
      dispatchDate: { $gte: SEASON_START, $lt: tomorrow },
    };
  } else if (filter === "noAnswer") {
    query = {
      status: { $in: ["PENDING", "NOT_PLANTED", "UNREACHABLE"] },
      lastOutcome: "NO_ANSWER",
      dispatchDate: { $gte: SEASON_START, $lt: tomorrow },
    };
  } else {
    // Main today list — drop farmers parked to tomorrow after outcome.
    query = {
      status: { $in: OPEN },
      dispatchDate: { $gte: SEASON_START, $lt: tomorrow },
      ...dueTodayClause(today, tomorrow),
    };
  }

  query = doseCropsSince(query, cropKey);
  const [rows, pendingCount] = await Promise.all([
    CropPlan.find(query).sort({ dispatchDate: 1, farmerName: 1 }).lean(),
    CropPlan.countDocuments(query),
  ]);
  const [doseByPlan, taskMeta, plantingByVariety, markedByPlan] = await Promise.all([
    actionDoses(rows, today),
    doseTaskMeta(rows),
    plantingDoseByVariety(rows),
    markedDoses(rows, today),
  ]);

  const cards = rows.map((plan) => {
    const key = String(plan._id);
    const meta = taskMeta.get(key) || new Map();
    const doseChips = decorateChips(plan.doseChips || [], today).map((chip) => {
      const hit = meta.get(Number(chip.doseNo)) || null;
      return {
        ...chip,
        id: hit?.id || null,
        message: hit?.message || "",
      };
    });
    const bundle = doseByPlan.get(key) || { actionDoses: [], nextDose: null };
    const planting = plantingByVariety.get(`${plan.plantId}:${plan.subtypeId}`) || null;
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
      nextFollowUpDate: plan.nextFollowUpDate || null,
      lastOutcome: plan.lastOutcome || null,
      lastOutcomeAt: plan.lastOutcomeAt || null,
      parkedUntilTomorrow: Boolean(
        plan.nextFollowUpDate && startOfDayIST(plan.nextFollowUpDate).getTime() >= tomorrow.getTime()
      ),
      plantingDose: planting,
      doseChips,
      overdue: overdueBanner(doseChips, today),
      actionDose: bundle.actionDoses[0] || null,
      actionDoses: bundle.actionDoses,
      markedDoses: markedByPlan.get(key) || [],
      nextDose: bundle.nextDose,
    };
  });

  cards.sort((a, b) => {
    const aLate = a.overdue ? 0 : a.lagwadDate ? 2 : 1;
    const bLate = b.overdue ? 0 : b.lagwadDate ? 2 : 1;
    if (aLate !== bLate) return aLate - bLate;
    return new Date(a.dispatchDate || 0) - new Date(b.dispatchDate || 0);
  });

  // pendingCount is full DB match; cards is the full list (no artificial 200 cap).
  return { pendingCount, cards, returnedCount: cards.length, crop: cropKey };
}

function doseChipFor(task, today) {
  const day = startOfDayIST(task.dueDate);
  if (!day) return "LOCKED";
  if (day.getTime() < today.getTime()) return "OVERDUE";
  if (day.getTime() === today.getTime()) return "DUE";
  return "LOCKED";
}

function toActionDose(task, plan, today) {
  return {
    id: task._id,
    doseNo: task.doseNo,
    dueDate: task.dueDate,
    offsetDays: task.snapshot?.offsetDays ?? null,
    titleMr: task.snapshot?.title?.mr || task.snapshot?.stage || "",
    titleEn: task.snapshot?.title?.en || task.snapshot?.stage || "",
    chip: doseChipFor(task, today),
    message: doseText(task, plan),
  };
}

/** Recently marked SENT doses — telecaller can unmark / put back on queue. */
async function markedDoses(plans, today) {
  const ids = plans.map((plan) => plan._id);
  const found = new Map();
  if (!ids.length) return found;
  const since = addDaysIST(today, -45);
  const tasks = await DoseTask.find({
    cropPlanId: { $in: ids },
    status: { $in: ["SENT", "DELIVERED", "DONE"] },
    $or: [{ dueDate: { $lte: addDaysIST(today, 1) } }, { sentAt: { $gte: since } }],
  })
    .select("cropPlanId doseNo dueDate status snapshot sentAt")
    .sort({ doseNo: 1 })
    .lean();
  const plansById = new Map(plans.map((plan) => [String(plan._id), plan]));
  for (const task of tasks) {
    const key = String(task.cropPlanId);
    if (!found.has(key)) found.set(key, []);
    found.get(key).push({
      ...toActionDose(task, plansById.get(key), today),
      chip: "SENT",
      sentAt: task.sentAt || null,
    });
  }
  return found;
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
    list.sort((a, b) => (a.doseNo || 0) - (b.doseNo || 0));
    const plan = plansById.get(key);
    const actionable = list
      .filter((task) => {
        const day = startOfDayIST(task.dueDate);
        return day && day.getTime() <= today.getTime();
      })
      .map((task) => toActionDose(task, plan, today));
    const lastOpen = actionable.length ? actionable[actionable.length - 1].doseNo : 0;
    const upcoming = list.find((task) => {
      const day = startOfDayIST(task.dueDate);
      if (!day) return false;
      if (actionable.some((row) => String(row.id) === String(task._id))) return false;
      return (task.doseNo || 0) > lastOpen || day.getTime() > today.getTime();
    });
    found.set(key, {
      actionDoses: actionable,
      nextDose: upcoming ? toActionDose(upcoming, plan, today) : null,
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

async function plantingDoseByVariety(plans) {
  const out = new Map();
  const pairs = new Map();
  for (const plan of plans) {
    if (!plan.plantId || !plan.subtypeId) continue;
    pairs.set(`${plan.plantId}:${plan.subtypeId}`, {
      plantId: plan.plantId,
      subtypeId: plan.subtypeId,
    });
  }
  if (!pairs.size) return out;
  const or = [...pairs.values()].map((row) => ({ plantId: row.plantId, subtypeId: row.subtypeId }));
  const schedules = await DoseSchedule.find({ status: "PUBLISHED", $or: or })
    .select("plantId subtypeId plantingDose")
    .lean();
  for (const schedule of schedules) {
    const msg = String(schedule.plantingDose?.messages?.mr || schedule.plantingDose?.messages?.en || "").trim();
    if (!msg) continue;
    out.set(`${schedule.plantId}:${schedule.subtypeId}`, {
      titleMr: schedule.plantingDose?.title?.mr || "D0 · लागवड करताना",
      titleEn: schedule.plantingDose?.title?.en || "D0 · At planting",
      message: msg,
    });
  }
  return out;
}

/** All dose tasks → id + filled WhatsApp text, for tapping D1…Dn chips. */
async function doseTaskMeta(plans) {
  const ids = plans.map((plan) => plan._id);
  const out = new Map();
  if (!ids.length) return out;
  const tasks = await DoseTask.find({ cropPlanId: { $in: ids } })
    .select("cropPlanId doseNo snapshot")
    .lean();
  const plansById = new Map(plans.map((plan) => [String(plan._id), plan]));
  for (const task of tasks) {
    const key = String(task.cropPlanId);
    if (!out.has(key)) out.set(key, new Map());
    out.get(key).set(Number(task.doseNo) || 0, {
      id: task._id,
      message: doseText(task, plansById.get(key)),
    });
  }
  return out;
}
