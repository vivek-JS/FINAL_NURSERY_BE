import CropPlan from "../../models/cropPlan.model.js";
import CallTask from "../../models/callTask.model.js";
import { addDaysIST, startOfDayIST, todayStartIST } from "./istDay.js";

const MAX_ATTEMPTS = 3;

/**
 * Tap outcome → save status, park farmer until nextFollowUp (default tomorrow).
 * They drop off today's main list and show under outcome tabs until due again.
 */
export async function recordOutcome({ cropPlanId, userId, outcome, expectedDate, followUpDate, notes, durationSec, lat, lng }) {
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

  const key = String(outcome || "").toUpperCase();
  let callType = "OUTBOUND_PLANTING_CHECK";
  const tomorrow = addDaysIST(todayStartIST(), 1);
  let nextFollowUp = tomorrow;

  if (key === "NOT_YET") {
    plan.status = "NOT_PLANTED";
    plan.expectedPlantingDate = expectedDate ? startOfDayIST(expectedDate) : tomorrow;
    nextFollowUp = plan.expectedPlantingDate || tomorrow;
  } else if (key === "CALL_LATER") {
    nextFollowUp = startOfDayIST(followUpDate) || tomorrow;
    callType = "FOLLOW_UP";
    if (plan.status === "PLANTED") {
      /* keep planted; follow-up only */
    } else if (plan.status !== "NOT_PLANTED") {
      plan.status = "PENDING";
    }
  } else if (key === "NO_ANSWER") {
    plan.attemptNo = (plan.attemptNo || 0) + 1;
    callType = "RETRY";
    if (plan.attemptNo >= MAX_ATTEMPTS) {
      plan.status = "UNREACHABLE";
      nextFollowUp = null;
    } else {
      nextFollowUp = tomorrow;
      if (plan.status !== "NOT_PLANTED" && plan.status !== "PLANTED") {
        plan.status = "PENDING";
      }
    }
  } else {
    const error = new Error("Outcome must be Not Yet, Call Later, or No Answer");
    error.statusCode = 400;
    throw error;
  }

  plan.nextFollowUpDate = nextFollowUp;
  plan.lastOutcome = key;
  plan.lastOutcomeAt = new Date();
  await plan.save();

  await CallTask.create({
    cropPlanId: plan._id,
    farmerId: plan.farmerId,
    agentId: userId || null,
    callType,
    attemptNo: plan.attemptNo || 1,
    outcome: key,
    notes: notes || "",
    durationSec: Number(durationSec) || 0,
    phoneUsed: plan.mobile || "",
    followUpDate: nextFollowUp,
    lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
    lng: Number.isFinite(Number(lng)) ? Number(lng) : null,
  });

  return {
    id: plan._id,
    status: plan.status,
    attemptNo: plan.attemptNo,
    lastOutcome: plan.lastOutcome,
    nextFollowUpDate: plan.nextFollowUpDate,
    expectedPlantingDate: plan.expectedPlantingDate,
  };
}
