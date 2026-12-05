import DoseTask from "../../models/doseTask.model.js";
import CropPlan from "../../models/cropPlan.model.js";
import DoseMessageLog from "../../models/doseMessageLog.model.js";
import { sendWhatsAppText } from "../whatsapp/transport.js";
import { fillMessage, inputSummary } from "./scheduleRules.js";
import { formatIstDay, startOfDayIST, todayStartIST } from "./istDay.js";
import { chipState, refreshDoseChips } from "./doseChips.js";

function isAdmin(user) {
  return [user?.role, user?.jobTitle].some((role) =>
    ["ADMIN", "SUPER_ADMIN", "SUPERADMIN"].includes(role)
  );
}

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function publicDose(task) {
  return {
    id: task._id,
    doseNo: task.doseNo,
    dueDate: task.dueDate,
    status: task.status,
    chip: chipState(task.status, task.dueDate),
    sentAt: task.sentAt,
  };
}

async function deliver(taskId, logId) {
  const task = await DoseTask.findById(taskId);
  const plan = task ? await CropPlan.findById(task.cropPlanId).select("mobile farmerName lagwadDate").lean() : null;
  const log = await DoseMessageLog.findById(logId);
  if (!task || !plan || !log) return;

  try {
    const siblings = await DoseTask.find({ cropPlanId: task.cropPlanId }).select("doseNo dueDate").lean();
    const next = siblings.find((row) => row.doseNo === task.doseNo + 1);
    const inputs = task.snapshot?.inputs || [];
    const first = inputs[0] || {};
    const text = fillMessage(task.snapshot?.messages?.mr || task.snapshot?.messages?.en || "", {
      farmer_name: plan.farmerName || "",
      lagwad_date: formatIstDay(plan.lagwadDate),
      days: task.snapshot?.offsetDays ?? "",
      inputs_list: inputSummary(inputs),
      product: first.name || "",
      qty: [first.qty, first.unit].filter(Boolean).join(" "),
      acre: "",
      next_dose_date: next ? formatIstDay(next.dueDate) : "",
    }).trim();

    if (!text || !plan.mobile) {
      task.status = "FAILED";
      log.status = "FAILED";
      log.errorReason = text ? "Farmer mobile is missing" : "Message is empty";
      await task.save();
      await log.save();
      await refreshDoseChips([task.cropPlanId]);
      return;
    }

    const sent = await sendWhatsAppText(plan.mobile, text);
    if (!sent?.ok) {
      task.status = "FAILED";
      log.status = "FAILED";
      log.errorReason = sent?.reason || "WhatsApp did not accept the message";
    } else {
      task.status = "SENT";
      log.status = "SENT";
      log.providerMessageId = sent.messageId || "";
    }
    await task.save();
    await log.save();
    await refreshDoseChips([task.cropPlanId]);
  } catch (error) {
    task.status = "FAILED";
    log.status = "FAILED";
    log.errorReason = error?.message || "send failed";
    await task.save();
    await log.save();
    await refreshDoseChips([task.cropPlanId]);
  }
}

/** Claims the dose and returns. WhatsApp runs after the response unless markOnly. */
export async function queueDoseSend({ doseTaskId, user, reason, markOnly = false }) {
  const task = await DoseTask.findById(doseTaskId);
  if (!task) throw httpError("Dose not found", 404);
  if (!["PENDING", "FAILED"].includes(task.status)) throw httpError("This dose was already sent", 409);

  const today = todayStartIST();
  const due = startOfDayIST(task.dueDate);
  if (due && due.getTime() > today.getTime()) {
    if (!isAdmin(user)) throw httpError("This dose is locked until its due date", 409);
    if (!String(reason || "").trim()) throw httpError("A reason is required to send a locked dose", 400);
  }

  const template = String(task.snapshot?.messages?.mr || task.snapshot?.messages?.en || "").trim();
  if (!template && !markOnly) throw httpError("This dose has no farmer message", 422);

  const claimed = await DoseTask.findOneAndUpdate(
    { _id: task._id, status: { $in: ["PENDING", "FAILED"] } },
    {
      $set: {
        status: "SENT",
        sentAt: new Date(),
        sentBy: user?._id ? String(user._id) : "SYSTEM",
        notes: reason ? String(reason) : task.notes,
      },
    },
    { new: true }
  );
  if (!claimed) throw httpError("This dose was already sent", 409);

  if (markOnly) {
    await DoseMessageLog.create({
      doseTaskId: claimed._id,
      channel: "WHATSAPP",
      status: "SENT",
      errorReason: "Marked sent from telecaller (manual WhatsApp)",
    });
    await refreshDoseChips([claimed.cropPlanId]);
    return { ...publicDose(claimed), markOnly: true };
  }

  const log = await DoseMessageLog.create({
    doseTaskId: claimed._id,
    channel: "WHATSAPP",
    status: "QUEUED",
  });
  await refreshDoseChips([claimed.cropPlanId]);

  setImmediate(() => {
    deliver(claimed._id, log._id).catch((error) => {
      console.error("[telecaller] dose send:", error?.message || error);
    });
  });

  return publicDose(claimed);
}

/** Undo mark/send — put dose back on today’s queue as PENDING. */
export async function unmarkDose({ doseTaskId, user, reason }) {
  const task = await DoseTask.findById(doseTaskId);
  if (!task) throw httpError("Dose not found", 404);
  if (!["SENT", "DELIVERED", "DONE"].includes(task.status)) {
    throw httpError("Only a marked / sent dose can be unmarked", 409);
  }

  const note = String(reason || "").trim() || "Unmarked from telecaller";
  const previous = task.status;
  const updated = await DoseTask.findOneAndUpdate(
    { _id: task._id, status: { $in: ["SENT", "DELIVERED", "DONE"] } },
    {
      $set: {
        status: "PENDING",
        sentAt: null,
        sentBy: null,
        notes: `${note} (was ${previous})`,
      },
    },
    { new: true }
  );
  if (!updated) throw httpError("Dose status changed — refresh and try again", 409);

  await DoseMessageLog.create({
    doseTaskId: updated._id,
    channel: "WHATSAPP",
    status: "FAILED",
    errorReason: `Unmarked by ${user?._id ? String(user._id) : "agent"}: ${note}`,
  });
  await refreshDoseChips([updated.cropPlanId]);
  return { ...publicDose(updated), unmarked: true };
}
