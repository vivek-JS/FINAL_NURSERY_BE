import CropPlan from "../../models/cropPlan.model.js";
import DoseTask from "../../models/doseTask.model.js";
import DoseSchedule from "../../models/doseSchedule.model.js";
import CallTask from "../../models/callTask.model.js";
import User from "../../models/user.model.js";
import { startOfDayIST } from "./istDay.js";

const SEASON_START = startOfDayIST("2026-11-22T00:00:00+05:30");

function nameMap(users) {
  return Object.fromEntries(
    (users || []).map((user) => [String(user._id), user.name || user.phoneNumber || "Agent"])
  );
}

/**
 * Planted farmers for ERP board — lagwad, who saved, remarks, dose schedule status.
 */
export async function plantedFarmers({ limit = 80, q = "" } = {}) {
  const cap = Math.min(Math.max(Number(limit) || 80, 1), 200);
  const filter = {
    status: "PLANTED",
    lagwadDate: { $ne: null },
    dispatchDate: { $gte: SEASON_START },
  };
  const text = String(q || "").trim();
  if (text) {
    const asNum = Number(text);
    filter.$or = [
      { farmerName: { $regex: text, $options: "i" } },
      { village: { $regex: text, $options: "i" } },
      { varietyLabel: { $regex: text, $options: "i" } },
      ...(Number.isFinite(asNum) && asNum > 0 ? [{ orderNo: asNum }] : []),
    ];
  }

  const plans = await CropPlan.find(filter)
    .sort({ lagwadDate: -1, updatedAt: -1 })
    .limit(cap)
    .lean();

  if (!plans.length) return { count: 0, farmers: [] };

  const planIds = plans.map((plan) => plan._id);
  const varietyKeys = [
    ...new Set(plans.map((plan) => `${plan.plantId}:${plan.subtypeId}`)),
  ];

  const [schedules, taskCounts, calls] = await Promise.all([
    DoseSchedule.find({
      $or: varietyKeys.map((key) => {
        const [plantId, subtypeId] = key.split(":");
        return { plantId, subtypeId };
      }),
    })
      .select("plantId subtypeId status version doses")
      .lean(),
    DoseTask.aggregate([
      { $match: { cropPlanId: { $in: planIds } } },
      {
        $group: {
          _id: "$cropPlanId",
          count: { $sum: 1 },
          pending: {
            $sum: { $cond: [{ $in: ["$status", ["PENDING", "FAILED"]] }, 1, 0] },
          },
          sent: {
            $sum: { $cond: [{ $eq: ["$status", "SENT"] }, 1, 0] },
          },
        },
      },
    ]),
    CallTask.find({ cropPlanId: { $in: planIds } })
      .sort({ createdAt: -1 })
      .select("cropPlanId outcome notes agentId createdAt")
      .lean(),
  ]);

  const scheduleByVariety = new Map(
    schedules.map((row) => [`${row.plantId}:${row.subtypeId}`, row])
  );
  const tasksByPlan = new Map(
    taskCounts.map((row) => [String(row._id), row])
  );
  const callsByPlan = new Map();
  for (const call of calls) {
    const key = String(call.cropPlanId);
    if (!callsByPlan.has(key)) callsByPlan.set(key, []);
    const list = callsByPlan.get(key);
    if (list.length < 4) list.push(call);
  }

  const agentIds = [
    ...new Set(
      plans
        .flatMap((plan) => (plan.lagwadHistory || []).map((row) => row.changedBy))
        .concat(calls.map((call) => call.agentId))
        .filter(Boolean)
        .map(String)
    ),
  ];
  const users = agentIds.length
    ? await User.find({ _id: { $in: agentIds } }).select("name phoneNumber").lean()
    : [];
  const agents = nameMap(users);

  const farmers = plans.map((plan) => {
    const key = String(plan._id);
    const schedule = scheduleByVariety.get(`${plan.plantId}:${plan.subtypeId}`) || null;
    const tasks = tasksByPlan.get(key) || { count: 0, pending: 0, sent: 0 };
    const history = [...(plan.lagwadHistory || [])].sort(
      (a, b) => new Date(b.changedAt || 0) - new Date(a.changedAt || 0)
    );
    const latest = history[0] || null;
    const remark = String(latest?.reason || "").trim();
    const scheduleStatus = schedule?.status || "MISSING";
    const doseReady = tasks.count > 0;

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
      scheduleStatus,
      scheduleVersion: schedule?.version || null,
      scheduleDoseCount: schedule?.doses?.length || 0,
      doseTasks: tasks.count,
      dosesPending: tasks.pending,
      dosesSent: tasks.sent,
      scheduleReady: doseReady,
      savedBy: latest?.changedBy ? agents[String(latest.changedBy)] || "Agent" : null,
      savedAt: latest?.changedAt || plan.updatedAt,
      remark: remark || null,
      lagwadHistory: history.slice(0, 5).map((row) => ({
        date: row.date,
        reason: row.reason || "",
        by: row.changedBy ? agents[String(row.changedBy)] || "Agent" : null,
        at: row.changedAt,
      })),
      recentCalls: (callsByPlan.get(key) || []).map((call) => ({
        outcome: call.outcome,
        notes: call.notes || "",
        by: call.agentId ? agents[String(call.agentId)] || "Agent" : null,
        at: call.createdAt,
      })),
    };
  });

  return { count: farmers.length, farmers };
}
