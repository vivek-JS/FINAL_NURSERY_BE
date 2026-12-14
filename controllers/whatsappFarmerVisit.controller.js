import WhatsAppFarmerVisit from "../models/whatsappFarmerVisit.model.js";
import User from "../models/user.model.js";
import {
  looksLikeFarmerVisitCaption,
  parseFarmerVisitCaptions,
} from "../services/farmerVisitWhatsappParser.service.js";
import {
  getFarmerVisitBoard,
  getTodayFarmerVisits,
  todayIstYmd,
} from "../services/farmerVisitSummary.service.js";
import {
  listConfiguredFarmerVisitGroupJids,
  recordFarmerVisitFromParsed,
} from "../services/whatsappFarmerVisitInbound.service.js";
import { syncFarmerVisitWhatsAppHistory } from "../services/farmerVisitHistorySync.service.js";

function phone10(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

export async function getTodayFarmerVisitSummary(req, res) {
  try {
    const visitDate = String(req.query.date || todayIstYmd()).trim();
    const employeePhone10 = phone10(req.query.phone || req.query.employeePhone);
    const data = await getTodayFarmerVisits({
      visitDate,
      employeePhone10: employeePhone10 || undefined,
    });
    const board = await getFarmerVisitBoard({ visitDate });
    return res.status(200).json({
      success: true,
      visitDate: data.visitDate,
      uniqueFarmers: data.uniqueFarmers,
      visitCount: data.visitCount,
      summaryText: data.text,
      byPlace: data.byPlace,
      visits: data.visits,
      board,
    });
  } catch (err) {
    console.error("[FarmerVisit] today summary error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load visits" });
  }
}

export async function getFarmerVisitBoardToday(req, res) {
  try {
    const visitDate = String(req.query.date || todayIstYmd()).trim();
    const board = await getFarmerVisitBoard({ visitDate });
    return res.status(200).json({ success: true, ...board });
  } catch (err) {
    console.error("[FarmerVisit] board error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load visit board" });
  }
}

/** Pull older WhatsApp group messages and backfill unique farmer visits. */
export async function syncFarmerVisitHistoryFromWhatsApp(req, res) {
  try {
    const groupJid = String(req.body?.groupJid || req.query?.groupJid || "").trim();
    const count = Math.min(120, Math.max(20, Number(req.body?.count || req.query?.count) || 80));
    const wait = String(req.body?.wait ?? req.query?.wait ?? "0") === "1";
    if (!wait) {
      void syncFarmerVisitWhatsAppHistory({ groupJid, count })
        .then((data) => console.log("[FarmerVisit] background sync done", data))
        .catch((err) => console.error("[FarmerVisit] background sync error:", err?.message || err));
      return res.status(202).json({
        success: true,
        started: true,
        message: "WhatsApp history sync started in background",
        groupJid: groupJid || "all configured visit groups",
        count,
      });
    }
    const data = await syncFarmerVisitWhatsAppHistory({ groupJid, count });
    const board = await getFarmerVisitBoard({ visitDate: todayIstYmd() });
    return res.status(200).json({ success: true, sync: data, today: board });
  } catch (err) {
    console.error("[FarmerVisit] whatsapp history sync error:", err);
    return res.status(500).json({ success: false, message: err?.message || "History sync failed" });
  }
}

/** Day-wise unique visit totals (past + today). */
export async function getFarmerVisitHistorySummary(req, res) {
  try {
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 14));
    const rows = await WhatsAppFarmerVisit.aggregate([
      {
        $group: {
          _id: {
            visitDate: "$visitDate",
            phone: "$employeePhone10",
            name: "$employeeName",
            farmer: "$farmerName",
            village: "$villageName",
          },
        },
      },
      {
        $group: {
          _id: { visitDate: "$_id.visitDate", phone: "$_id.phone", name: "$_id.name" },
          uniqueFarmers: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: "$_id.visitDate",
          uniqueFarmers: { $sum: "$uniqueFarmers" },
          employees: {
            $push: {
              phone10: "$_id.phone",
              name: "$_id.name",
              uniqueFarmers: "$uniqueFarmers",
            },
          },
        },
      },
      { $sort: { _id: -1 } },
      { $limit: days },
    ]);

    return res.status(200).json({
      success: true,
      groupsConfigured: listConfiguredFarmerVisitGroupJids().length,
      days: rows.map((row) => ({
        visitDate: row._id,
        uniqueFarmers: row.uniqueFarmers,
        employees: row.employees,
      })),
    });
  } catch (err) {
    console.error("[FarmerVisit] history summary error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load history" });
  }
}

export async function listFarmerVisits(req, res) {
  try {
    const visitDate = String(req.query.date || "").trim();
    const employeePhone10 = phone10(req.query.phone || req.query.employeePhone);
    const query = {};
    if (visitDate) query.visitDate = visitDate;
    if (employeePhone10) query.employeePhone10 = employeePhone10;
    const visits = await WhatsAppFarmerVisit.find(query).sort({ createdAt: -1 }).limit(200).lean();
    return res.status(200).json({ success: true, count: visits.length, visits });
  } catch (err) {
    console.error("[FarmerVisit] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to list visits" });
  }
}

/** Manual / ERP paste — same Padsthal-style or short caption. */
export async function createFarmerVisitManual(req, res) {
  try {
    const text = String(req.body?.message || req.body?.caption || "").trim();
    const phone = phone10(req.body?.phone || req.body?.employeePhone);
    if (!phone) {
      return res.status(400).json({ success: false, message: "Employee phone (10 digits) required" });
    }
    if (!text) {
      return res.status(400).json({ success: false, message: "Caption / visit text required" });
    }
    if (!looksLikeFarmerVisitCaption(text, { hasMedia: true })) {
      return res.status(400).json({
        success: false,
        message: "Not a farmer-visit caption. Example: संतोष कोळी तोरखेडा",
      });
    }

    const parsedList = parseFarmerVisitCaptions(text).filter((row) => row.ok && row.farmerName);
    if (!parsedList.length) {
      return res.status(400).json({ success: false, message: "Could not parse farmer name / village" });
    }

    const asNum = Number(phone);
    const employee = await User.findOne({
      $or: [{ phoneNumber: asNum }, { phoneNumber: phone }],
      isDisabled: { $ne: true },
    })
      .select("_id name phoneNumber")
      .lean();

    const visitDate = String(req.body?.date || todayIstYmd()).trim();
    const results = [];
    for (const parsed of parsedList) {
      results.push(
        await recordFarmerVisitFromParsed({
          parsed,
          visitDate,
          employeePhone10: phone,
          employeeUser: employee,
          hasPhoto: Boolean(req.body?.hasPhoto),
          source: "manual",
          rawMessage: text,
          groupJid: "erp-manual",
          groupSubject: String(req.body?.groupSubject || ""),
        })
      );
    }

    const today = await getTodayFarmerVisits({ visitDate, employeePhone10: phone });
    const created = results.filter((row) => row.created).length;
    return res.status(created ? 201 : 200).json({
      success: true,
      created: created > 0,
      createdCount: created,
      results,
      uniqueFarmers: today.uniqueFarmers,
      summaryText: today.text,
    });
  } catch (err) {
    console.error("[FarmerVisit] create error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to save visit" });
  }
}
