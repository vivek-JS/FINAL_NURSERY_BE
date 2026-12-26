import WhatsAppHardeningLoadPending from "../models/whatsappHardeningLoadPending.model.js";
import { parseHardeningWhatsappMessage } from "../services/secondaryHardeningDispatch/parser.js";
import {
  applyLoadLinePicks,
  processHardeningParsed,
} from "../services/secondaryHardeningDispatch/logic.js";
import { findDispatchActiveByIdOrTransport } from "../services/secondaryVehicleLoad.service.js";
import { returnPlantsFromVehicle } from "../services/secondaryVehicleReturn.service.js";
import { recordAppliedReturnNotices } from "../services/secondaryHardeningDispatch/returnNotice.js";

/**
 * GET /api/v1/laboutward/whatsapp-hardening-pending
 */
export async function getWhatsAppHardeningPending(req, res) {
  try {
    const kind = String(req.query?.kind || "").trim();
    const filter = { status: "pending" };
    if (kind === "load" || kind === "return") filter.kind = kind;
    const pending = await WhatsAppHardeningLoadPending.find(filter).sort({ createdAt: 1 }).lean();
    return res.status(200).json({ success: true, count: pending.length, pending });
  } catch (err) {
    console.error("[WhatsAppHardeningPending] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-hardening-pending/parse-message
 */
export async function parseHardeningMessageToPending(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) {
      return res.status(400).json({ success: false, message: "Please paste a LOAD/RETURN message" });
    }
    const parsed = parseHardeningWhatsappMessage(text);
    if (!parsed?.transportId) {
      return res.status(400).json({ success: false, message: "Missing TID / चलन (transport id)" });
    }
    if (!parsed.lines.length) {
      return res.status(400).json({ success: false, message: "No plant lines found" });
    }

    const result = await processHardeningParsed({
      parsed,
      chatJid: "erp-manual",
      senderPhone: req.user?.name || req.user?.email || "ERP",
      whatsappMessageId: undefined,
      savePendingOnAsk: true,
    });

    // If auto-applied fully, still return success without pending
    if (result.anyApplied && !result.pendingId && !result.sessions?.length) {
      return res.status(200).json({
        success: true,
        autoApplied: true,
        message: result.reply,
        result,
      });
    }

    const pending = result.pendingId
      ? await WhatsAppHardeningLoadPending.findById(result.pendingId).lean()
      : null;

    // Force-create pending when ask sessions (ERP can approve picks)
    if (!pending && result.sessions?.length) {
      const doc = await WhatsAppHardeningLoadPending.create({
        kind: parsed.kind,
        status: "pending",
        transportId: parsed.transportId,
        dispatchId: result.dispatchId || null,
        chatJid: "erp-manual",
        senderPhone: req.user?.name || "ERP",
        rawMessage: text,
        lines: result.sessions.map((s) => ({
          ...s.line,
          status: "pending",
          resolveNote: "Awaiting sowing pick",
          plantRowIndex: s.plantRowIndex,
          candidates: s.candidates,
        })),
      });
      return res.status(200).json({
        success: true,
        pending: doc,
        message: "Saved for approval (sowing pick needed)",
        ask: result.sessions.map((s) => s.askText),
      });
    }

    return res.status(200).json({
      success: true,
      pending,
      message: pending ? "Saved pending hardening message" : result.reply,
      result,
    });
  } catch (err) {
    console.error("[WhatsAppHardeningPending] parse-message error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-hardening-pending/:id/approve
 * Body may include per-line overrides:
 *   lines: [{ _id, picks: [{ batchId, orderId, plants, secondaryOutwardId? }] }]
 */
export async function approveWhatsAppHardeningPending(req, res) {
  try {
    const doc = await WhatsAppHardeningLoadPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Already ${doc.status}` });
    }

    const dispatchDoc = await findDispatchActiveByIdOrTransport(
      doc.dispatchId || doc.transportId
    );
    if (!dispatchDoc) {
      return res.status(404).json({ success: false, message: `Transport ${doc.transportId} not found` });
    }

    const bodyLines = Array.isArray(req.body?.lines) ? req.body.lines : [];
    const errors = [];
    const appliedSummary = [];
    const appliedReturns = [];

    for (const line of doc.lines) {
      if (line.status === "resolved") continue;
      const override = bodyLines.find((l) => String(l._id) === String(line._id));
      const picks = override?.picks || line.candidates?.slice(0, 1).map((c) => ({
        batchId: c.batchId,
        orderId: c.orderId || override?.orderId,
        plants: line.qty,
        secondaryOutwardId: c.secondaryOutwardId,
        label: c.label,
      }));

      try {
        if (doc.kind === "return") {
          const pick = (override?.picks || [])[0] || line.candidates?.[0];
          if (!pick?.batchId) {
            errors.push(`${line.plant}: missing batch for return`);
            continue;
          }
          const returned = await returnPlantsFromVehicle({
            dispatchId: dispatchDoc._id,
            batchId: pick.batchId,
            sourceOutwardId: pick.secondaryOutwardId,
            orderId: pick.orderId || undefined,
            pollyhouse: line.shed,
            quantity: line.qty,
            reason: "ERP approve WhatsApp return",
            source: "APP",
          });
          const toSowing = Boolean(returned?.sowBucket) || Boolean(returned?.slotRestore);
          line.status = "resolved";
          line.applied = [{ batchId: pick.batchId, plants: line.qty, label: pick.label || "" }];
          appliedSummary.push(`${line.shed} ${line.qty} वापस`);
          appliedReturns.push({
            qty: line.qty,
            plant: line.plant || "",
            variety: line.variety || "",
            orderId: pick.orderId || returned?.orderId || null,
            restoredTo: toSowing ? "sowing" : "shed",
          });
        } else {
          const sowPicks = (picks || []).filter((p) => p.batchId && p.plants > 0);
          if (!sowPicks.length) {
            errors.push(`${line.plant}: no sow picks`);
            continue;
          }
          const plantRowIndex =
            line.plantRowIndex ??
            line.candidates?.[0]?.plantRowIndex ??
            0;
          await applyLoadLinePicks({
            dispatchDoc,
            plantRowIndex,
            picks: sowPicks.map((p) => ({
              batchId: p.batchId,
              orderId: p.orderId,
              qty: p.plants,
              label: p.label || "",
            })),
            line,
            orderId: sowPicks[0].orderId,
          });
          line.status = "resolved";
          line.applied = sowPicks.map((p) => ({
            batchId: p.batchId,
            orderId: p.orderId,
            plants: p.plants,
            label: p.label || "",
          }));
          appliedSummary.push(`${line.plant} ${line.qty}`);
        }
      } catch (err) {
        line.status = "failed";
        line.resolveNote = err?.message || String(err);
        errors.push(`${line.plant}: ${line.resolveNote}`);
      }
    }

    doc.markModified("lines");
    if (errors.length) {
      await doc.save();
      return res.status(400).json({ success: false, message: errors.join("; "), pending: doc });
    }

    doc.status = "approved";
    doc.approvedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.approvedAt = new Date();
    doc.applyResult = { appliedSummary };
    await doc.save();
    if (doc.kind === "return") {
      await recordAppliedReturnNotices(appliedReturns, {
        transportId: doc.transportId || "",
        dispatchId: dispatchDoc._id,
        rawMessage: doc.rawMessage || "",
      });
    }

    return res.status(200).json({
      success: true,
      message: "WhatsApp hardening pending approved",
      pending: doc,
      appliedSummary,
    });
  } catch (err) {
    console.error("[WhatsAppHardeningPending] approve error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Approve failed" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-hardening-pending/:id/reject
 */
export async function rejectWhatsAppHardeningPending(req, res) {
  try {
    const doc = await WhatsAppHardeningLoadPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Already ${doc.status}` });
    }
    doc.status = "rejected";
    doc.rejectedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "Rejected").trim();
    await doc.save();
    return res.status(200).json({ success: true, message: "Rejected", pending: doc });
  } catch (err) {
    console.error("[WhatsAppHardeningPending] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Reject failed" });
  }
}
