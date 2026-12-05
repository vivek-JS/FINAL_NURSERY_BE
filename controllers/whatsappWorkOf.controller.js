import WhatsAppWorkOf from "../models/whatsappWorkOf.model.js";
import { looksLikeWorkOfMessage, parseWorkOfSlip } from "../services/workOfWhatsappSlipParser.service.js";

function todayIst() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export async function getWhatsAppWorkOf(_req, res) {
  try {
    const pending = await WhatsAppWorkOf.find({ status: "pending" }).sort({ createdAt: 1 }).lean();
    return res.status(200).json({ success: true, count: pending.length, pending });
  } catch (err) {
    console.error("[WhatsAppWorkOf] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load work-of slips" });
  }
}

export async function parseWorkOfMessage(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) return res.status(400).json({ success: false, message: "Please paste a work-of message" });
    if (!looksLikeWorkOfMessage(text)) {
      return res.status(400).json({
        success: false,
        message: "This is not a daily work-of slip. Lagwad and sowing messages stay on their own screens.",
      });
    }
    const parsed = parseWorkOfSlip(text);
    if (!parsed.tasks.length) {
      return res.status(400).json({ success: false, message: "No numbered work lines found" });
    }
    const doc = await WhatsAppWorkOf.create({
      status: "pending",
      workDate: todayIst(),
      tasks: parsed.tasks,
      laboursLadies: parsed.laboursLadies || 0,
      laboursGents: parsed.laboursGents || 0,
      groupJid: "erp-manual",
      senderPhone: req.user?.name || req.user?.email || "ERP",
      rawMessage: text,
    });
    return res.status(200).json({
      success: true,
      pending: doc,
      message: `Saved ${parsed.tasks.length} work lines (ladies ${parsed.laboursLadies}, मुले ${parsed.laboursGents})`,
    });
  } catch (err) {
    console.error("[WhatsAppWorkOf] parse error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse work-of message" });
  }
}

export async function acknowledgeWhatsAppWorkOf(req, res) {
  try {
    const doc = await WhatsAppWorkOf.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Work-of slip not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }
    doc.status = "logged";
    doc.loggedBy = req.user?.name || req.user?.email || "";
    doc.loggedAt = new Date();
    await doc.save();
    return res.status(200).json({ success: true, pending: doc });
  } catch (err) {
    console.error("[WhatsAppWorkOf] acknowledge error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to log work-of slip" });
  }
}

export async function rejectWhatsAppWorkOf(req, res) {
  try {
    const doc = await WhatsAppWorkOf.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Work-of slip not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }
    doc.status = "rejected";
    doc.rejectedBy = req.user?.name || req.user?.email || "";
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "").trim();
    await doc.save();
    return res.status(200).json({ success: true, pending: doc });
  } catch (err) {
    console.error("[WhatsAppWorkOf] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to reject work-of slip" });
  }
}
