import GadVillageAttendance from "../models/gadVillageAttendance.model.js";
import Shade from "../models/shadeSchema.model.js";
import {
  filterAttendanceVillages,
  isJunkVillageAttendanceRecord,
  parseVillageAttendanceMessage,
} from "../services/villageAttendanceParser.service.js";

/**
 * GET /api/v1/gad-village-attendance/pending
 */
export async function getPendingVillageAttendance(_req, res) {
  try {
    const [pending, shades] = await Promise.all([
      GadVillageAttendance.find({ status: "pending" }).sort({ createdAt: 1 }).lean(),
      Shade.find({ isActive: { $ne: false } }).select("_id name").sort({ name: 1 }).lean(),
    ]);
    return res.status(200).json({ success: true, count: pending.length, pending, shades });
  } catch (err) {
    console.error("[GadVillageAttendance] pending error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending attendance" });
  }
}

/**
 * POST /api/v1/gad-village-attendance/parse-message
 */
export async function parseVillageAttendanceToPending(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) return res.status(400).json({ success: false, message: "Please paste an attendance message" });
    const parsed = parseVillageAttendanceMessage(text);
    if (!parsed.villages.length) {
      return res.status(400).json({
        success: false,
        message: "Could not find any village attendance lines (e.g. 'नशिराबाद - 04')",
      });
    }
    const date = parsed.date || new Date().toISOString().slice(0, 10);
    const doc = await GadVillageAttendance.create({
      status: "pending",
      date,
      section: req.body?.section || parsed.section || "secondary",
      category: parsed.category || "",
      gadName: String(req.body?.gadName || parsed.gadName || "").trim(),
      villages: parsed.villages,
      totalLadies: parsed.totalLadies,
      totalGents: parsed.totalGents,
      totalMule: parsed.totalMule || 0,
      machineLadies: parsed.machineLadies || 0,
      totalWorkers: parsed.totalWorkers,
      groupJid: "erp-manual",
      senderPhone: req.user?.name || req.user?.email || "ERP",
      rawMessage: text,
    });
    return res.status(200).json({
      success: true,
      pending: doc,
      message: `Parsed ${parsed.villages.length} villages (${parsed.totalWorkers} workers) for approval`,
    });
  } catch (err) {
    console.error("[GadVillageAttendance] parse-message error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse message" });
  }
}

/**
 * POST /api/v1/gad-village-attendance/:id/approve
 */
export async function approveVillageAttendance(req, res) {
  try {
    const doc = await GadVillageAttendance.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Attendance record not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Record is already ${doc.status}` });
    }
    const {
      date,
      section,
      category,
      gadName,
      villages,
      totalLadies,
      totalGents,
      totalMule,
      machineLadies,
    } = req.body || {};
    const cleanVillages = filterAttendanceVillages(Array.isArray(villages) ? villages : doc.villages);
    if (!cleanVillages.length) {
      return res.status(400).json({
        success: false,
        message: "This slip has no village attendance counts to approve",
      });
    }

    const villageSum = cleanVillages.reduce((s, v) => s + v.count, 0);
    const allowedCategories = new Set(["", "gad", "mothi_mule_machine"]);
    const nextCategory = allowedCategories.has(category)
      ? category
      : allowedCategories.has(doc.category)
        ? doc.category
        : "";
    const mule = Math.max(
      0,
      Math.floor(Number(totalMule ?? totalGents ?? doc.totalMule ?? doc.totalGents) || 0)
    );
    const machLadies = Math.max(
      0,
      Math.floor(Number(machineLadies ?? doc.machineLadies) || 0)
    );
    const ladies =
      nextCategory === "mothi_mule_machine"
        ? machLadies
        : Math.max(0, Math.floor(Number(totalLadies ?? villageSum) || 0));
    const gents =
      nextCategory === "mothi_mule_machine"
        ? mule
        : Math.max(0, Math.floor(Number(totalGents ?? doc.totalGents) || 0));

    const nextGadName = String(gadName ?? doc.gadName ?? "").trim();
    // गड / मोठी मुले व मशीन — Gad/Shed optional (not required).

    doc.date = String(date || doc.date || new Date().toISOString().slice(0, 10)).trim();
    if (section === "primary" || section === "secondary" || section === "machine") {
      doc.section = section;
    }
    if (nextCategory === "mothi_mule_machine") doc.section = "machine";
    doc.category = nextCategory || "";
    doc.gadName = nextGadName;
    doc.villages = cleanVillages;
    doc.totalLadies = ladies;
    doc.totalGents = gents;
    doc.totalMule =
      nextCategory === "mothi_mule_machine" || nextCategory === "gad"
        ? mule
        : Math.max(0, Number(doc.totalMule) || 0);
    doc.machineLadies =
      nextCategory === "mothi_mule_machine" ? machLadies : Math.max(0, Number(doc.machineLadies) || 0);
    doc.totalWorkers = ladies + gents;
    doc.status = "approved";
    doc.approvedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.approvedAt = new Date();
    await doc.save();

    return res.status(200).json({ success: true, message: "Village attendance approved", record: doc });
  } catch (err) {
    console.error("[GadVillageAttendance] approve error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Approve failed" });
  }
}

/**
 * POST /api/v1/gad-village-attendance/:id/reject
 */
export async function rejectVillageAttendance(req, res) {
  try {
    const doc = await GadVillageAttendance.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Attendance record not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Record is already ${doc.status}` });
    }
    doc.status = "rejected";
    doc.rejectedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "Rejected by Office Admin").trim();
    await doc.save();
    return res.status(200).json({ success: true, message: "Attendance record rejected", record: doc });
  } catch (err) {
    console.error("[GadVillageAttendance] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Reject failed" });
  }
}

/**
 * GET /api/v1/gad-village-attendance/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&gadName=...
 */
export async function getVillageAttendanceSummary(req, res) {
  try {
    const match = { status: "approved" };
    if (req.query.from || req.query.to) {
      match.date = {};
      if (req.query.from) match.date.$gte = String(req.query.from).trim();
      if (req.query.to) match.date.$lte = String(req.query.to).trim();
    }
    if (req.query.gadName) match.gadName = String(req.query.gadName).trim();
    if (
      req.query.section === "primary" ||
      req.query.section === "secondary" ||
      req.query.section === "machine"
    ) {
      match.section = req.query.section;
    }

    const records = (await GadVillageAttendance.find(match).sort({ date: -1, createdAt: -1 }).limit(200).lean())
      .filter((r) => !isJunkVillageAttendanceRecord(r))
      .map((r) => ({ ...r, villages: filterAttendanceVillages(r.villages) }));
    const byVillageMap = new Map();
    let totalLadies = 0;
    let totalGents = 0;
    for (const r of records) {
      totalLadies += Number(r.totalLadies) || 0;
      totalGents += Number(r.totalGents) || 0;
      for (const v of r.villages || []) {
        const key = String(v.villageName || "").trim();
        if (!key) continue;
        byVillageMap.set(key, (byVillageMap.get(key) || 0) + (Number(v.count) || 0));
      }
    }
    const villageTotals = Array.from(byVillageMap.entries())
      .map(([villageName, count]) => ({ villageName, count }))
      .sort((a, b) => b.count - a.count);

    return res.status(200).json({
      success: true,
      count: records.length,
      totalLadies,
      totalGents,
      totalWorkers: totalLadies + totalGents,
      villageTotals,
      records,
    });
  } catch (err) {
    console.error("[GadVillageAttendance] summary error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load summary" });
  }
}
