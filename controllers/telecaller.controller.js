import mongoose from "mongoose";
import generateResponse from "../utility/responseFormat.js";
import { listSchedules, publishSchedule, saveDraft } from "../services/telecaller/publishSchedule.js";
import { callsToday } from "../services/telecaller/callsToday.js";
import { applyLagwadDate } from "../services/telecaller/applyLagwadDate.js";
import { recordOutcome } from "../services/telecaller/recordOutcome.js";
import { queueDoseSend, unmarkDose } from "../services/telecaller/sendDose.js";
import { plantedFarmers } from "../services/telecaller/plantedFarmers.js";

const FILTERS = new Set([
  "all",
  "dispatchYesterday",
  "dispatchTomorrow",
  "lagwadMissing",
  "retry",
  "notYet",
  "callLater",
  "noAnswer",
]);

function fail(res, error) {
  const status = error.statusCode || 500;
  return res.status(status).json(
    generateResponse(status >= 500 ? "error" : "fail", error.message || "Request failed", error.problems || null, error.message)
  );
}

function requireId(res, id) {
  if (mongoose.isValidObjectId(id)) return true;
  res.status(400).json(generateResponse("fail", "Invalid id", null, "Invalid id"));
  return false;
}

export async function getDoseSchedules(req, res) {
  try {
    const rows = await listSchedules(req.query.plantId);
    const data = rows.map((row) => ({
      id: row._id,
      plantId: row.plantId,
      subtypeId: row.subtypeId,
      plantName: row.plantName,
      subtypeName: row.subtypeName,
      version: row.version,
      status: row.status,
      doseCount: row.doses?.length || 0,
      plantingDose: row.plantingDose || null,
      doses: row.doses || [],
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
    }));
    return res.json(generateResponse("Success", "Schedules", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function postDoseSchedule(req, res) {
  try {
    const saved = await saveDraft({
      plantId: req.body.plantId,
      subtypeId: req.body.subtypeId,
      doses: req.body.doses,
      plantingDose: req.body.plantingDose,
      userId: req.user?._id,
    });
    return res.status(201).json(generateResponse("Success", "Draft saved", saved));
  } catch (error) {
    return fail(res, error);
  }
}

export async function putDoseSchedule(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const saved = await saveDraft({
      id: req.params.id,
      plantId: req.body.plantId,
      subtypeId: req.body.subtypeId,
      doses: req.body.doses,
      plantingDose: req.body.plantingDose,
      userId: req.user?._id,
    });
    return res.json(generateResponse("Success", "Draft saved", saved));
  } catch (error) {
    return fail(res, error);
  }
}

export async function postPublishSchedule(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const result = await publishSchedule({
      id: req.params.id,
      userId: req.user?._id,
      applyToPending: Boolean(req.body.applyToPending),
    });
    return res.json(generateResponse("Success", "Schedule published", result));
  } catch (error) {
    return fail(res, error);
  }
}

export async function getCallsToday(req, res) {
  try {
    const filter = FILTERS.has(req.query.filter) ? req.query.filter : "all";
    const crop = ["banana", "papaya", "all"].includes(String(req.query.crop || "").toLowerCase())
      ? String(req.query.crop).toLowerCase()
      : "all";
    const data = await callsToday(filter, crop);
    return res.json(generateResponse("Success", "Calls", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function getPlantedFarmers(req, res) {
  try {
    const data = await plantedFarmers({
      limit: req.query.limit,
      q: req.query.q,
    });
    return res.json(generateResponse("Success", "Planted farmers", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function putLagwadDate(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const data = await applyLagwadDate({
      cropPlanId: req.params.id,
      lagwadDate: req.body.lagwadDate,
      userId: req.user?._id,
      reason: req.body.reason,
      lat: req.body.lat,
      lng: req.body.lng,
    });
    if (req.body.sendDose1) {
      const dose1 = (data.doses || []).find((dose) => dose.doseNo === 1);
      const canSend = dose1 && ["PENDING", "FAILED"].includes(dose1.status) && ["DUE", "OVERDUE", "FAILED"].includes(dose1.chip);
      if (canSend) {
        try {
          data.dose1Send = await queueDoseSend({ doseTaskId: dose1.id, user: req.user });
          dose1.status = data.dose1Send.status;
          dose1.chip = data.dose1Send.chip;
        } catch (error) {
          data.dose1Send = { error: error.message, statusCode: error.statusCode || 409 };
        }
      } else {
        data.dose1Send = { skipped: true };
      }
    }
    return res.json(generateResponse("Success", "Lagwad saved", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function postCallOutcome(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const data = await recordOutcome({
      cropPlanId: req.params.id,
      userId: req.user?._id,
      outcome: req.body.outcome,
      expectedDate: req.body.expectedDate,
      followUpDate: req.body.followUpDate,
      notes: req.body.notes,
      durationSec: req.body.durationSec,
      lat: req.body.lat,
      lng: req.body.lng,
    });
    return res.json(generateResponse("Success", "Call saved", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function postSendDose(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const markOnly = Boolean(req.body?.markOnly);
    const data = await queueDoseSend({
      doseTaskId: req.params.id,
      user: req.user,
      reason: req.body.reason,
      markOnly,
    });
    return res.json(generateResponse("Success", markOnly ? "Dose marked sent" : "Dose queued", data));
  } catch (error) {
    return fail(res, error);
  }
}

export async function postUnmarkDose(req, res) {
  try {
    if (!requireId(res, req.params.id)) return undefined;
    const data = await unmarkDose({
      doseTaskId: req.params.id,
      user: req.user,
      reason: req.body?.reason,
    });
    return res.json(generateResponse("Success", "Dose unmarked", data));
  } catch (error) {
    return fail(res, error);
  }
}
