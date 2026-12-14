/**
 * WhatsApp inbound: booking-group farmer order messages → WhatsAppOrderPending queue.
 * Staff places via AddOrderForm; no silent auto-create.
 */
import User from "../models/user.model.js";
import Farmer from "../models/farmer.model.js";
import Order from "../models/order.model.js";
import WhatsAppOrderPending from "../models/whatsappOrderPending.model.js";
import { todayIstYmd } from "./farmerVisitSummary.service.js";
import {
  draftFromParsed,
  isBookingOrderGroupSubject,
  isSystemGeneratedWhatsAppMessage,
  looksLikeBookingOrderMessage,
  mergeOrderFollowUp,
  orderParseConfidence,
  parseWhatsAppOrder,
} from "./bookingWhatsappOrderParser.service.js";

const seenMessageIds = new Set();
const THREAD_TTL_MS = 45 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** IST calendar day start/end as UTC Dates (for Mongo createdAt / orderBookingDate). */
function istDayBounds(ymd = todayIstYmd()) {
  const day = String(ymd || todayIstYmd()).trim();
  const start = new Date(`${day}T00:00:00+05:30`);
  const end = new Date(`${day}T23:59:59.999+05:30`);
  return { start, end, day };
}

function plantLabelFromOrder(order) {
  const plant = order?.plantName || order?.plant?.name || "";
  const subtype = order?.plantSubtype || order?.subtypeName || order?.plantSubtypeId?.name || "";
  return [plant, subtype].filter(Boolean).join(" / ");
}

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 800) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function phone10FromJid(from) {
  const digits = String(from || "").replace(/\D/g, "");
  if (digits.length < 10) return "";
  return digits.slice(-10);
}

function threadKeyFor(groupJid, senderPhone) {
  return `${String(groupJid || "").trim()}::${String(senderPhone || "").trim()}`;
}

async function resolveEmployee(phone10) {
  if (!phone10) return null;
  const asNum = Number(phone10);
  return User.findOne({
    $or: [{ phoneNumber: asNum }, { phoneNumber: phone10 }, { phoneNumber: `91${phone10}` }],
    isDisabled: { $ne: true },
  })
    .select("_id name phoneNumber role jobTitle")
    .lean();
}

function attributionFromEmployee(employee) {
  if (!employee?._id) {
    return { salesId: null, dealerId: null, attributionMode: "", employeeJobTitle: "" };
  }
  const title = String(employee.jobTitle || employee.role || "").toUpperCase();
  if (title === "DEALER" || title === "AGRI_INPUT_DEALER") {
    return {
      salesId: null,
      dealerId: employee._id,
      attributionMode: "dealer",
      employeeJobTitle: title,
    };
  }
  if (
    title === "SALES" ||
    title === "DISPATCH_MANAGER" ||
    title === "DISPATCH" ||
    title.includes("SALES")
  ) {
    return {
      salesId: employee._id,
      dealerId: null,
      attributionMode: "sales",
      employeeJobTitle: title,
    };
  }
  return {
    salesId: null,
    dealerId: null,
    attributionMode: "",
    employeeJobTitle: title,
  };
}

/**
 * Smart duplicate / already-booked checks.
 * Priority: same farmer mobile with an active order placed **today (IST)**.
 */
export async function findDuplicateHints(parsed, { excludePendingId = null } = {}) {
  const hints = [];
  const phone = String(parsed?.phone || "").replace(/\D/g, "").slice(-10);
  if (!phone) return { hints, alreadyOrderedToday: false };

  const qty = Number(parsed?.quantity) || 0;
  const { start: todayStart, end: todayEnd, day } = istDayBounds();
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS);

  const pendingBase = {
    "parsed.phone": phone,
    createdAt: { $gte: since },
  };
  if (excludePendingId) pendingBase._id = { $ne: excludePendingId };

  const twinPending = await WhatsAppOrderPending.find({
    ...pendingBase,
    status: "pending",
    ...(qty ? { "parsed.quantity": String(qty) } : {}),
  })
    .select("_id parsed.quantity status createdAt")
    .limit(5)
    .lean();
  for (const row of twinPending) {
    hints.push({
      kind: "pending_queue",
      pendingId: row._id,
      reason: qty
        ? "Same farmer mobile + quantity already in WhatsApp Order queue"
        : "Same farmer mobile already in WhatsApp Order queue",
      quantity: Number(row?.parsed?.quantity) || qty || null,
      farmerMobile: phone,
      placedToday: false,
    });
  }

  const placedTodayPending = await WhatsAppOrderPending.find({
    ...pendingBase,
    status: "placed",
    placedAt: { $gte: todayStart, $lte: todayEnd },
  })
    .select("_id parsed.quantity placedOrderId placedAt")
    .limit(5)
    .lean();
  for (const row of placedTodayPending) {
    hints.push({
      kind: "placed_pending",
      pendingId: row._id,
      orderId: row.placedOrderId || null,
      reason: `Already placed from WhatsApp Order tab today (${day})`,
      quantity: Number(row?.parsed?.quantity) || null,
      farmerMobile: phone,
      placedToday: true,
    });
  }

  const farmer = await Farmer.findOne({
    $or: [{ mobileNumber: Number(phone) }, { mobileNumber: phone }],
  })
    .select("_id name")
    .lean();

  let alreadyOrderedToday = placedTodayPending.length > 0;

  if (farmer?._id) {
    const todayOrders = await Order.find({
      farmer: farmer._id,
      orderStatus: { $nin: ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"] },
      $or: [
        { createdAt: { $gte: todayStart, $lte: todayEnd } },
        { orderBookingDate: { $gte: todayStart, $lte: todayEnd } },
      ],
    })
      .select("_id orderId publicOrderCode numberOfPlants orderStatus createdAt orderBookingDate plantName plantSubtype")
      .sort({ createdAt: -1 })
      .limit(8)
      .lean();

    for (const order of todayOrders) {
      alreadyOrderedToday = true;
      const code = order.publicOrderCode || order.orderId || String(order._id).slice(-6);
      const sameQty = qty > 0 && Number(order.numberOfPlants) === qty;
      hints.push({
        kind: "today_order",
        orderId: order._id,
        orderCode: String(code),
        reason: sameQty
          ? `Already ordered today · #${code} · same qty ${order.numberOfPlants}`
          : `Already ordered today · #${code} · qty ${order.numberOfPlants || "—"} (${order.orderStatus || "ACTIVE"})`,
        quantity: order.numberOfPlants,
        farmerMobile: phone,
        plantLabel: plantLabelFromOrder(order),
        placedToday: true,
      });
    }

    if (qty > 0) {
      const twins = await Order.find({
        farmer: farmer._id,
        numberOfPlants: qty,
        createdAt: { $gte: since, $lt: todayStart },
        orderStatus: { $nin: ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"] },
      })
        .select("_id orderId publicOrderCode numberOfPlants orderStatus createdAt")
        .limit(3)
        .lean();
      for (const order of twins) {
        const code = order.publicOrderCode || order.orderId || String(order._id).slice(-6);
        hints.push({
          kind: "same_qty",
          orderId: order._id,
          orderCode: String(code),
          reason: `Similar order in last 48h · #${code} (${order.orderStatus || "ACTIVE"})`,
          quantity: order.numberOfPlants,
          farmerMobile: phone,
          placedToday: false,
        });
      }
    }
  }

  // Dedupe by orderId / pendingId
  const seen = new Set();
  const unique = [];
  for (const hint of hints) {
    const key = hint.orderId
      ? `o:${hint.orderId}`
      : hint.pendingId
        ? `p:${hint.pendingId}:${hint.kind}`
        : `r:${hint.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hint);
  }

  return { hints: unique, alreadyOrderedToday };
}

async function maybeAiHint(parsed, confidence, rawMessage) {
  if (confidence !== "low") return "";
  if (process.env.WHATSAPP_ORDER_AI_HINT === "false") return "";
  const apiKey = String(process.env.OPENROUTER_API_KEY || "").trim();
  if (!apiKey) return "";
  try {
    const model = String(process.env.OPENROUTER_MODEL || "openrouter/free").trim() || "openrouter/free";
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://nursery-erp.local",
        "X-Title": "WhatsApp booking order hint",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 220,
        messages: [
          {
            role: "system",
            content:
              "You hint missing fields for a nursery plant order WhatsApp message. Reply in one short English sentence: what is missing (farmer mobile, plant/variety, qty, delivery date, rate) and a best guess if obvious. Do not invent a full order.",
          },
          {
            role: "user",
            content: `Message:\n${String(rawMessage || "").slice(0, 1200)}\n\nParsed so far: ${JSON.stringify(
              draftFromParsed(parsed)
            )}`,
          },
        ],
      }),
    });
    if (!response.ok) return "";
    const data = await response.json();
    return String(data?.choices?.[0]?.message?.content || "").trim().slice(0, 500);
  } catch (err) {
    console.warn("[WhatsAppOrderPending] AI hint failed:", err?.message || err);
    return "";
  }
}

async function openThreadPending(threadKey) {
  if (!threadKey) return null;
  const since = new Date(Date.now() - THREAD_TTL_MS);
  return WhatsAppOrderPending.findOne({
    threadKey,
    status: "pending",
    updatedAt: { $gte: since },
  }).sort({ updatedAt: -1 });
}

async function pendingByQuotedId(quotedId) {
  if (!quotedId) return null;
  return WhatsAppOrderPending.findOne({
    status: "pending",
    $or: [{ whatsappMessageId: quotedId }, { messageIds: quotedId }],
  });
}

function appendRaw(doc, { msgId, body, quotedId }) {
  const rows = Array.isArray(doc.rawMessages) ? [...doc.rawMessages] : [];
  rows.push({
    whatsappMessageId: msgId || "",
    body: body || "",
    quotedId: quotedId || "",
    at: new Date(),
  });
  doc.rawMessages = rows.slice(-40);
  const ids = new Set(Array.isArray(doc.messageIds) ? doc.messageIds : []);
  if (msgId) ids.add(msgId);
  doc.messageIds = [...ids];
  const bodies = rows.map((r) => r.body).filter(Boolean);
  doc.rawMessage = bodies.join("\n---\n");
}

/**
 * Handle booking-group order (or follow-up) message.
 */
export async function handleBookingOrderInboundMessage(msg) {
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (process.env.WHATSAPP_BOOKING_ORDER_ENABLED === "false") {
    return { handled: false, reason: "disabled" };
  }

  const chatJid = String(msg.chatJid || msg.from || "").trim();
  if (!chatJid.endsWith("@g.us")) return { handled: false, reason: "not_group" };

  let groupSubject = "";
  try {
    const chat = await msg.getChat?.();
    groupSubject = String(chat?.subject || chat?.name || "").trim();
  } catch {
    /* ignore */
  }
  if (!isBookingOrderGroupSubject(groupSubject)) {
    return { handled: false, reason: "not_booking_group" };
  }

  const body = String(msg.body || "").trim();
  if (!body) return { handled: false, reason: "empty" };
  // Ignore ERP/bot confirmations & slips that people forward into booking groups.
  if (isSystemGeneratedWhatsAppMessage(body)) {
    return { handled: true, reason: "system_generated_ignored" };
  }

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate_memory" };
  if (msgId) {
    const existing = await WhatsAppOrderPending.findOne({
      $or: [{ whatsappMessageId: msgId }, { messageIds: msgId }],
    })
      .select("_id status")
      .lean();
    if (existing) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db", pendingId: existing._id };
    }
  }

  const phone10 = phone10FromJid(msg.from);
  if (!phone10) return { handled: false, reason: "no_sender_phone" };

  const threadKey = threadKeyFor(chatJid, phone10);
  const quotedId = String(msg.quotedId || "").trim();
  let target = quotedId ? await pendingByQuotedId(quotedId) : null;
  if (!target) target = await openThreadPending(threadKey);

  const hasOpenThread = Boolean(target);
  const isReply = Boolean(quotedId);
  if (!looksLikeBookingOrderMessage(body, { hasOpenThread, isReply })) {
    return { handled: false, reason: "not_order_like" };
  }

  // Pure visit captions (photo + short name/village) stay with farmer-visit handler.
  if (
    !hasOpenThread &&
    !isReply &&
    msg.hasMedia &&
    body.split(/\n/).length <= 2 &&
    !/\d{2,}/.test(body) &&
    !/(?:ऑर्डर|order|रोप|plants?|भाव|rate|डिलिव्हरी)/i.test(body)
  ) {
    return { handled: false, reason: "likely_visit_caption" };
  }

  const employee = await resolveEmployee(phone10);
  const attr = attributionFromEmployee(employee);
  const senderName =
    String(msg._data?.notifyName || msg._data?.pushname || "").trim() || employee?.name || "";

  try {
    if (target) {
      const mergedParsed = mergeOrderFollowUp(
        {
          ...target.parsed,
          deliveryDate: target.parsed?.deliveryDate ? new Date(target.parsed.deliveryDate) : null,
        },
        body
      );
      const draft = draftFromParsed(mergedParsed);
      const confidence = orderParseConfidence(mergedParsed);
      appendRaw(target, { msgId, body, quotedId });
      target.parsed = draft;
      target.confidence = confidence;
      target.senderName = senderName || target.senderName;
      if (employee?._id) {
        target.employeeId = employee._id;
        target.employeeName = employee.name || "";
        target.employeeJobTitle = attr.employeeJobTitle;
        target.salesId = attr.salesId;
        target.dealerId = attr.dealerId;
        target.attributionMode = attr.attributionMode;
      }
      const dup = await findDuplicateHints(draft, { excludePendingId: target._id });
      target.duplicateHints = dup.hints;
      target.alreadyOrderedToday = Boolean(dup.alreadyOrderedToday);
      if (confidence === "low") {
        target.aiHint = (await maybeAiHint(mergedParsed, confidence, target.rawMessage)) || target.aiHint;
      }
      await target.save();
      markSeen(msgId);
      return { handled: true, reason: "merged", pendingId: target._id };
    }

    const parsed = parseWhatsAppOrder(body);
    const draft = draftFromParsed(parsed);
    const confidence = orderParseConfidence(parsed);
    const dup = await findDuplicateHints(draft);
    const aiHint = await maybeAiHint(parsed, confidence, body);

    const doc = await WhatsAppOrderPending.create({
      status: "pending",
      whatsappMessageId: msgId || undefined,
      messageIds: msgId ? [msgId] : [],
      groupJid: chatJid,
      groupSubject,
      senderPhone: phone10,
      senderName,
      threadKey,
      rawMessage: body,
      rawMessages: [{ whatsappMessageId: msgId, body, quotedId, at: new Date() }],
      parsed: draft,
      confidence,
      aiHint,
      employeeId: employee?._id || null,
      employeeName: employee?.name || "",
      employeeJobTitle: attr.employeeJobTitle,
      salesId: attr.salesId,
      dealerId: attr.dealerId,
      attributionMode: attr.attributionMode,
      duplicateHints: dup.hints,
      alreadyOrderedToday: Boolean(dup.alreadyOrderedToday),
    });

    markSeen(msgId);
    return { handled: true, reason: "created", pendingId: doc._id };
  } catch (err) {
    if (err?.code === 11000) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_unique" };
    }
    console.error("[WhatsAppOrderPending] inbound error:", err?.message || err);
    return { handled: false, reason: "error", error: err?.message || String(err) };
  }
}

export function listConfiguredBookingOrderSubjectsHint() {
  return "Booking* / Mission 100% Booking For season (Hardening & Sowing excluded)";
}
