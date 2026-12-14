import WhatsAppOrderPending from "../models/whatsappOrderPending.model.js";
import {
  draftFromParsed,
  looksLikeBookingOrderMessage,
  orderParseConfidence,
  parseWhatsAppOrder,
} from "../services/bookingWhatsappOrderParser.service.js";
import { findDuplicateHints } from "../services/whatsappBookingOrderInbound.service.js";

function actorName(req) {
  return req.user?.name || req.user?.email || req.user?.role || "ERP";
}

/**
 * Refresh today-order flags so the tab stays accurate after ERP bookings.
 */
async function refreshTodayFlags(rows = []) {
  const out = [];
  for (const row of rows) {
    if (row?.status !== "pending" || !row?.parsed?.phone) {
      out.push(row);
      continue;
    }
    try {
      const dup = await findDuplicateHints(row.parsed, { excludePendingId: row._id });
      const alreadyOrderedToday = Boolean(dup.alreadyOrderedToday);
      const hints = dup.hints || [];
      const changed =
        Boolean(row.alreadyOrderedToday) !== alreadyOrderedToday ||
        JSON.stringify(row.duplicateHints || []) !== JSON.stringify(hints);
      if (changed) {
        await WhatsAppOrderPending.updateOne(
          { _id: row._id },
          { $set: { alreadyOrderedToday, duplicateHints: hints } }
        );
        out.push({ ...row, alreadyOrderedToday, duplicateHints: hints });
      } else {
        out.push(row);
      }
    } catch {
      out.push(row);
    }
  }
  return out;
}

/**
 * GET /api/v1/whatsapp-order-pending
 */
export async function listWhatsAppOrderPending(req, res) {
  try {
    const status = String(req.query?.status || "pending").trim();
    const filter = {};
    if (status && status !== "all") filter.status = status;

    const limit = Math.min(200, Math.max(1, Number(req.query?.limit) || 100));
    let pending = await WhatsAppOrderPending.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate("employeeId", "name phoneNumber jobTitle")
      .populate("salesId", "name phoneNumber jobTitle")
      .populate("dealerId", "name phoneNumber jobTitle")
      .lean();

    if (status === "pending" || status === "all" || !status) {
      pending = await refreshTodayFlags(pending);
    }

    const pendingCount = await WhatsAppOrderPending.countDocuments({ status: "pending" });

    return res.status(200).json({
      success: true,
      count: pending.length,
      pendingCount,
      pending,
    });
  } catch (err) {
    console.error("[WhatsAppOrderPending] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending orders" });
  }
}

/**
 * GET /api/v1/whatsapp-order-pending/:id
 */
export async function getWhatsAppOrderPending(req, res) {
  try {
    const doc = await WhatsAppOrderPending.findById(req.params.id)
      .populate("employeeId", "name phoneNumber jobTitle")
      .populate("salesId", "name phoneNumber jobTitle")
      .populate("dealerId", "name phoneNumber jobTitle")
      .lean();
    if (!doc) return res.status(404).json({ success: false, message: "Pending WhatsApp order not found" });
    return res.status(200).json({ success: true, pending: doc });
  } catch (err) {
    console.error("[WhatsAppOrderPending] get error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending order" });
  }
}

/**
 * POST /api/v1/whatsapp-order-pending/parse-message
 * Manual paste into the queue (ERP).
 */
export async function parseWhatsAppOrderMessageToPending(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) {
      return res.status(400).json({ success: false, message: "Please paste an order message" });
    }
    if (!looksLikeBookingOrderMessage(text)) {
      return res.status(400).json({
        success: false,
        message: "Could not detect an order in that message",
      });
    }
    const parsed = parseWhatsAppOrder(text);
    const draft = draftFromParsed(parsed);
    const confidence = orderParseConfidence(parsed);
    const doc = await WhatsAppOrderPending.create({
      status: "pending",
      groupJid: "erp-manual",
      groupSubject: "ERP manual paste",
      senderPhone: String(req.body?.senderPhone || "").replace(/\D/g, "").slice(-10),
      senderName: actorName(req),
      threadKey: `erp-manual::${Date.now()}`,
      rawMessage: text,
      rawMessages: [{ whatsappMessageId: "", body: text, quotedId: "", at: new Date() }],
      parsed: draft,
      confidence,
      salesId: req.body?.salesId || null,
      dealerId: req.body?.dealerId || null,
      attributionMode: req.body?.dealerId ? "dealer" : req.body?.salesId ? "sales" : "",
    });
    return res.status(200).json({
      success: true,
      pending: doc,
      message: "Parsed WhatsApp order for review",
    });
  } catch (err) {
    console.error("[WhatsAppOrderPending] parse-message error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse message" });
  }
}

/**
 * POST /api/v1/whatsapp-order-pending/:id/reject
 */
export async function rejectWhatsAppOrderPending(req, res) {
  try {
    const doc = await WhatsAppOrderPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending WhatsApp order not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Already ${doc.status}` });
    }
    doc.status = "rejected";
    doc.rejectedBy = actorName(req);
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "").trim();
    await doc.save();
    return res.status(200).json({ success: true, message: "Rejected", pending: doc });
  } catch (err) {
    console.error("[WhatsAppOrderPending] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to reject" });
  }
}

/**
 * POST /api/v1/whatsapp-order-pending/:id/placed
 * Called after AddOrderForm successfully creates the ERP order.
 */
export async function markWhatsAppOrderPendingPlaced(req, res) {
  try {
    const doc = await WhatsAppOrderPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending WhatsApp order not found" });
    if (doc.status === "placed") {
      return res.status(200).json({ success: true, message: "Already placed", pending: doc });
    }
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Cannot place — status is ${doc.status}` });
    }
    const orderId = req.body?.orderId || null;
    doc.status = "placed";
    doc.placedOrderId = orderId;
    doc.placedBy = actorName(req);
    doc.placedAt = new Date();
    await doc.save();
    return res.status(200).json({ success: true, message: "Marked placed", pending: doc });
  } catch (err) {
    console.error("[WhatsAppOrderPending] placed error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to mark placed" });
  }
}
