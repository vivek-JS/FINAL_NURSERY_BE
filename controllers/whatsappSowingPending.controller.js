import PlantCms from "../models/plantCms.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import WhatsAppSowingPending from "../models/whatsappSowingPending.model.js";
import { completeSowingRequest } from "./sowingRequestComplete.controller.js";
import { alertAdmins } from "../services/whatsappAlertService.js";
import { sendWhatsAppText } from "../services/whatsapp/transport.js";
import { parseSowingSlipBlocksWithCatalog } from "../services/sowingWhatsappSlipBlocks.service.js";
import { recordUnmatchedSowingItem } from "../services/whatsappSowingDirectRecord.service.js";
import { sendPendingSowingFollowup } from "../services/pendingSowingFollowupSend.service.js";
import { sendSowingRecordAck } from "../services/sowingRecordAck.service.js";

const DEFAULT_TRAY_SIZE = 104;

async function runCompleteSowing(requestId, body, user) {
  let statusCode = 200;
  let payload = null;
  const mockReq = {
    params: { requestId: String(requestId) },
    body,
    user: user || { name: "Office Admin", role: "SUPER_ADMIN" },
  };
  const mockRes = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      payload = data;
      return this;
    },
  };
  await completeSowingRequest(mockReq, mockRes);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    statusCode,
    payload,
  };
}

/**
 * GET /api/v1/sowing/whatsapp-pending
 * Returns pending WhatsApp sowing slips + PlantCms catalog + open issued SowingRequests.
 */
export async function getWhatsAppPendingSowings(req, res) {
  try {
    const [pending, catalog, openRequests] = await Promise.all([
      WhatsAppSowingPending.find({ status: "pending" }).sort({ createdAt: 1 }).lean(),
      PlantCms.find({ sowingAllowed: true })
        .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
        .sort({ name: 1 })
        .lean(),
      SowingRequest.find({
        status: "issued",
        sowingCompleted: { $ne: true },
      })
        .select("_id requestNumber plantId plantName subtypeId subtypeName packetsIssued status createdAt")
        .sort({ createdAt: 1 })
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      pending,
      catalog,
      openRequests,
    });
  } catch (err) {
    console.error("[WhatsAppPendingSowing] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending slips" });
  }
}

/**
 * POST /api/v1/sowing/whatsapp-pending/:id/approve
 * Applies admin edits, records sowing for matched items, and marks slip approved.
 */
export async function approveWhatsAppPendingSowing(req, res) {
  try {
    const doc = await WhatsAppSowingPending.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: "Pending sowing slip not found" });
    }
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }

    const {
      sowDate,
      shedName,
      laboursLadies,
      laboursGents,
      machineStartTime,
      machineEndTime,
      items,
    } = req.body || {};

    const finalSowDate = String(sowDate || doc.sowDate || new Date().toISOString().slice(0, 10)).trim();
    const finalShed = String(shedName || doc.shedName || "12 no").trim();
    const ladies = Number(laboursLadies ?? doc.laboursLadies) || 0;
    const gents = Number(laboursGents ?? doc.laboursGents) || 0;
    const startTime = String(machineStartTime ?? doc.machineStartTime ?? "").trim();
    const stopTime = String(machineEndTime ?? doc.machineEndTime ?? "").trim();

    const editedItems = Array.isArray(items) && items.length ? items : doc.items.toObject();
    const updatedItems = [];
    const errors = [];

    for (const raw of editedItems) {
      const plantsSowed = Math.max(0, Math.floor(Number(raw.plantsSowed) || 0));
      const packetsUsed = Math.max(0, Number(raw.packetsUsed) || 0);
      const traySize = Math.max(1, Math.floor(Number(raw.traySize) || DEFAULT_TRAY_SIZE));
      const itemShed = String(raw.shedName || finalShed || "12 no").trim();
      const matchedRequestId = raw.matchedRequestId || null;

      const nextItem = {
        rawLine: raw.rawLine || "",
        rawCrop: raw.rawCrop || "",
        rawVariety: raw.rawVariety || "",
        plantId: raw.plantId || null,
        plantName: raw.plantName || raw.rawCrop || "",
        subtypeId: raw.subtypeId || null,
        subtypeName: raw.subtypeName || raw.rawVariety || "",
        plantReadyDays: Number(raw.plantReadyDays) || null,
        plantsSowed,
        packetsUsed,
        traySize,
        shedName: itemShed,
        matchedRequestId,
        matchedRequestNumber: raw.matchedRequestNumber || "",
        matchStatus: matchedRequestId ? "matched" : "unmatched",
        matchNote: matchedRequestId
          ? raw.matchNote || `Matched ${raw.matchedRequestNumber || ""}`.trim()
          : raw.matchNote || "Unmatched — kept in record only",
        recorded: false,
        recordError: "",
      };

      if (!matchedRequestId && plantsSowed > 0 && !nextItem.plantId) {
        nextItem.recordError = "Variety not identified — pick plant & subtype";
        errors.push(`${nextItem.rawLine || "item"}: variety not identified`);
      } else if (!matchedRequestId && plantsSowed > 0) {
        const direct = await recordUnmatchedSowingItem({
          item: nextItem,
          sowDate: finalSowDate,
          shedName: itemShed,
          laboursLadies: ladies,
          laboursGents: gents,
          user: req.user,
        });
        if (direct.ok) {
          nextItem.recorded = true;
          nextItem.matchNote = `Recorded without request ${direct.requestNumber}`.trim();
        } else {
          nextItem.recordError = direct.message;
          errors.push(`${nextItem.plantName} / ${nextItem.subtypeName}: ${direct.message}`);
        }
      }

      if (matchedRequestId && plantsSowed > 0) {
        const trays = Math.ceil(plantsSowed / traySize);
        const body = {
          plantsSowed,
          traySize,
          trays,
          packetsUsed,
          packetsToReturn: 0,
          shedName: itemShed,
          laboursLadies: ladies,
          laboursGents: gents,
          sowDate: finalSowDate,
          plantReadyDays: nextItem.plantReadyDays || undefined,
          completeSowing: true,
          notes: "Approved from WhatsApp sowing slip",
          ...(startTime && stopTime
            ? { machineStartTime: startTime, machineEndTime: stopTime }
            : {}),
        };
        const result = await runCompleteSowing(matchedRequestId, body, req.user);
        if (result.ok) {
          nextItem.recorded = true;
        } else {
          const msg = result.payload?.message || `Save failed (HTTP ${result.statusCode})`;
          nextItem.recordError = msg;
          errors.push(`${nextItem.plantName} / ${nextItem.subtypeName}: ${msg}`);
        }
      }

      updatedItems.push(nextItem);
    }

    doc.sowDate = finalSowDate;
    doc.shedName = finalShed;
    doc.laboursLadies = ladies;
    doc.laboursGents = gents;
    doc.machineStartTime = startTime;
    doc.machineEndTime = stopTime;
    doc.items = updatedItems;
    doc.calculatedTotal = updatedItems.reduce((s, it) => s + (Number(it.plantsSowed) || 0), 0);

    if (errors.length > 0) {
      await doc.save();
      return res.status(400).json({
        success: false,
        message: errors.join("; "),
        slip: doc,
      });
    }

    doc.status = "approved";
    doc.approvedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.approvedAt = new Date();
    await doc.save();

    try {
      const ack = await sendSowingRecordAck({
        groupJid: doc.groupJid,
        sowDate: doc.sowDate,
        items: doc.items,
      });
      if (!ack?.ok) {
        console.error("[WhatsAppPendingSowing] ack failed:", ack?.reason || ack);
      }
    } catch (ackErr) {
      console.error("[WhatsAppPendingSowing] ack error:", ackErr?.message || ackErr);
    }

    return res.status(200).json({
      success: true,
      message: "WhatsApp sowing slip approved",
      slip: doc,
    });
  } catch (err) {
    console.error("[WhatsAppPendingSowing] approve error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Approve failed" });
  }
}

/**
 * POST /api/v1/sowing/whatsapp-pending/:id/reject
 */
export async function rejectWhatsAppPendingSowing(req, res) {
  try {
    const doc = await WhatsAppSowingPending.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: "Pending sowing slip not found" });
    }
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }

    doc.status = "rejected";
    doc.rejectedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "").trim();
    await doc.save();

    return res.status(200).json({ success: true, message: "Pending sowing slip rejected", slip: doc });
  } catch (err) {
    console.error("[WhatsAppPendingSowing] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Reject failed" });
  }
}

/**
 * POST /api/v1/sowing/whatsapp/send-sow-plan
 * Sends the "WhatsApp sow needed" message automatically from our scanned WhatsApp number
 * to WHATSAPP_ADMIN_NUMBERS and (when configured) WHATSAPP_SOWING_GROUP_JID.
 */
export async function sendSowPlanWhatsApp(req, res) {
  try {
    const message = String(req.body?.message || "").trim();
    if (!message) {
      return res.status(400).json({ success: false, message: "Message text is required" });
    }

    const adminRes = await alertAdmins(message, "sow plan");
    const groupJids = String(process.env.WHATSAPP_SOWING_GROUP_JID || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let groupSent = 0;
    for (const jid of groupJids) {
      const r = await sendWhatsAppText(jid, message);
      if (r?.ok) groupSent += 1;
    }

    const delivered = (adminRes?.delivered || 0) + groupSent;
    if (delivered === 0) {
      return res.status(503).json({
        success: false,
        message: adminRes?.reason || "WhatsApp is not connected or alerts are disabled",
      });
    }

    return res.status(200).json({
      success: true,
      delivered,
      adminsDelivered: adminRes?.delivered || 0,
      groupSent,
      message: `Sent via WhatsApp (${adminRes?.delivered || 0} admin${adminRes?.delivered === 1 ? "" : "s"}${groupSent ? ` + ${groupSent} group` : ""})`,
    });
  } catch (err) {
    console.error("[WhatsAppSowPlan] send error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to send WhatsApp message" });
  }
}

/**
 * POST /api/v1/sowing/whatsapp-pending/parse-message
 * Lets Office Admin paste a WhatsApp sowing message directly in ERP.
 * Parses it (supports multi-date blocks), matches open SowingRequests,
 * and creates pending slip(s) for review & approval.
 */
export async function parseSowingMessageToPending(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) {
      return res.status(400).json({ success: false, message: "Please paste a sowing message" });
    }

    const shedName = String(process.env.WHATSAPP_SOWING_DEFAULT_SHED || "12 no").trim();
    const catalog = await PlantCms.find({ sowingAllowed: true })
      .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
      .lean();

    const slips = await parseSowingSlipBlocksWithCatalog(text, catalog);
    if (!slips.length) {
      return res.status(400).json({
        success: false,
        message: "Could not find any sowing lines (e.g. '1) टरबूज - 8820 गणराज (8.5 pkt)')",
      });
    }

    const created = [];
    for (const parsed of slips) {
      const sowDate = parsed.sowDate || new Date().toISOString().slice(0, 10);
      const items = [];
      for (const item of parsed.items) {
        let matchedRequestId = null;
        let matchedRequestNumber = "";
        let matchStatus = "unmatched";
        let matchNote = "";

        if (!item.plantId || !item.subtypeId) {
          matchNote = "Variety not found in PlantCms";
        } else {
          const openReq = await SowingRequest.findOne({
            plantId: item.plantId,
            subtypeId: item.subtypeId,
            status: "issued",
            sowingCompleted: { $ne: true },
          })
            .sort({ createdAt: 1 })
            .lean();

          if (openReq) {
            matchedRequestId = openReq._id;
            matchedRequestNumber = openReq.requestNumber || String(openReq._id).slice(-6);
            matchStatus = "matched";
            matchNote = `Matched ${matchedRequestNumber}`;
          } else {
            matchNote = "No open SowingRequest found";
          }
        }

        items.push({
          rawLine: item.rawLine || "",
          rawCrop: item.rawCrop || "",
          rawVariety: item.rawVariety || "",
          plantId: item.plantId || null,
          plantName: item.plantName || item.rawCrop || "",
          subtypeId: item.subtypeId || null,
          subtypeName: item.subtypeName || item.rawVariety || "",
          plantReadyDays: item.plantReadyDays || null,
          plantsSowed: item.plantsSowed || 0,
          packetsUsed: item.packetsUsed ?? 0,
          traySize: DEFAULT_TRAY_SIZE,
          shedName,
          matchedRequestId,
          matchedRequestNumber,
          matchStatus,
          matchNote,
        });
      }

      const doc = await WhatsAppSowingPending.create({
        status: "pending",
        groupJid: "erp-manual",
        senderPhone: req.user?.name || req.user?.email || "ERP",
        rawMessage: text,
        sowDate,
        shedName,
        laboursLadies: parsed.laboursLadies || 0,
        laboursGents: parsed.laboursGents || 0,
        machineStartTime: parsed.machineStartTime || "",
        machineEndTime: parsed.machineEndTime || "",
        reportedTotal: parsed.reportedTotal || 0,
        calculatedTotal: parsed.calculatedTotal || 0,
        items,
      });
      created.push(doc);
    }

    return res.status(200).json({
      success: true,
      count: created.length,
      pending: created,
      message: `Parsed ${created.length} sowing slip${created.length > 1 ? "s" : ""} for approval`,
    });
  } catch (err) {
    console.error("[WhatsAppPendingSowing] parse-message error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse message" });
  }
}

/**
 * POST /api/v1/sowing/whatsapp/pending-followup
 * Sends the day-wise pending sowing follow-up to the sowing group.
 */
export async function sendPendingSowingFollowupWhatsApp(req, res) {
  try {
    const result = await sendPendingSowingFollowup();
    return res.status(200).json({
      success: Boolean(result.sent) || result.reason === "nothing_pending",
      ...result,
    });
  } catch (err) {
    console.error("[PendingSowingFollowup] send error:", err);
    return res.status(500).json({
      success: false,
      message: err?.message || "Failed to send pending sowing follow-up",
    });
  }
}
