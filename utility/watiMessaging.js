import fetch from "node-fetch";
import { getWatiBaseUrl, getWatiToken } from "../config/wati.config.js";
import {
  watiPlantAndSubtypeParams,
  WATI_MERGED_SUBTYPE_PLACEHOLDER,
  isBananaPlantName,
  deliveryFinalSecondPlantSubtypeParams,
} from "./watiPlantText.js";
import {
  formatWatiDateDdMmYyyy,
  formatDeliveryFinalSecondDate,
} from "./watiIstDateFormat.js";

export { formatDeliveryFinalSecondDate } from "./watiIstDateFormat.js";

export { isBananaPlantName };

/** Normalize to 10-digit Indian mobile for logs; API uses 91 prefix. */
export function normalizeWatiMobile10(mobileNumber) {
  const clean = String(mobileNumber ?? "").replace(/\D/g, "");
  if (clean.length === 12 && clean.startsWith("91")) return clean.slice(2);
  if (clean.length > 10) return clean.slice(-10);
  return clean;
}

/** Farmer uses mobileNumber; salesperson/dealer copy may use phoneNumber. */
export function resolveWatiSendMobile(recipient) {
  if (!recipient) return null;
  const raw = recipient.mobileNumber ?? recipient.phoneNumber;
  const ten = normalizeWatiMobile10(raw);
  return ten.length === 10 ? ten : null;
}

export function buildWatiSendRecipient(recipient, extra = {}) {
  const mobile = resolveWatiSendMobile(recipient);
  if (!mobile) return null;
  const base =
    typeof recipient.toObject === "function" ? recipient.toObject() : { ...recipient };
  return { ...base, ...extra, mobileNumber: mobile };
}

/**
 * WATI often returns HTTP 200 with result:false or invalid WhatsApp number.
 * @returns {{ ok: boolean, error?: string|object, localMessageId?: string }}
 */
function watiErrorMessage(data, fallback) {
  if (data == null) return fallback;
  if (typeof data === "string" && data.trim()) return data.trim();
  if (typeof data !== "object") return fallback;
  const nested =
    data.info || data.message || data.error || data.errorMessage || data.detail;
  if (typeof nested === "string" && nested.trim()) return nested.trim();
  if (nested && typeof nested === "object" && typeof nested.message === "string") {
    return nested.message.trim() || fallback;
  }
  // Empty `{}` from WATI (common on 401) — don't return the object itself
  if (Object.keys(data).length === 0) return fallback;
  return fallback;
}

export function interpretWatiTemplateResponse(data, httpOk, httpStatus) {
  if (!httpOk) {
    const statusBit = httpStatus ? `HTTP ${httpStatus}` : "HTTP error";
    const msg = watiErrorMessage(
      data,
      httpStatus === 401
        ? "WATI unauthorized (401) — API token invalid or revoked; update WATI_TOKEN"
        : statusBit
    );
    return { ok: false, error: { message: msg, httpStatus: httpStatus || null } };
  }

  if (!data || typeof data !== "object") {
    return { ok: false, error: { message: "Empty or invalid WATI response body" } };
  }

  if (data.result === false) {
    return {
      ok: false,
      error: {
        message: watiErrorMessage(data, "WATI result:false"),
      },
    };
  }

  const receivers = Array.isArray(data.receivers) ? data.receivers : [];
  if (receivers.length > 0) {
    const bad = receivers.filter(
      (r) => r.isValidWhatsAppNumber === false || (r.errors && r.errors.length > 0)
    );
    if (bad.length > 0) {
      const detail = bad
        .map((r) => ({
          waId: r.waId,
          errors: r.errors,
          isValidWhatsAppNumber: r.isValidWhatsAppNumber,
        }));
      return {
        ok: false,
        error: { message: "Invalid WhatsApp number or template rejected", receivers: detail },
        localMessageId: receivers[0]?.localMessageId || null,
      };
    }
  }

  // WATI can return result:true and still set validWhatsAppNumber:false.
  // That flag is not reliable: accepted templates have delivered with it set.
  if (data.validWhatsAppNumber === false && data.result !== true) {
    return {
      ok: false,
      error: {
        message: watiErrorMessage(data, "WATI did not accept this template send"),
      },
    };
  }

  const localMessageId =
    data.localMessageId ||
    data.local_message_id ||
    receivers[0]?.localMessageId ||
    null;

  return { ok: true, localMessageId };
}

/**
 * Send WhatsApp template message via WATI API
 * @param {string} mobileNumber - Farmer's mobile number (10 digits)
 * @param {string} templateName - WATI template name
 * @param {Array} parameters - Template parameters
 * @returns {Promise<Object>} WATI API response
 */
export async function sendWatiTemplateMessage(mobileNumber, templateName, parameters = []) {
  try {
    const WATI_URL =
      process.env.SEND_TEMPLATE_MESSAGE_URL ||
      `${getWatiBaseUrl()}/api/v1/sendTemplateMessage`;
    const WATI_TOKEN = getWatiToken();

    if (!WATI_TOKEN) {
      console.warn("⚠️ WATI_TOKEN not configured in environment variables");
      return { success: false, error: "WATI not configured" };
    }

    const phoneNumber = normalizeWatiMobile10(mobileNumber);
    if (!phoneNumber || phoneNumber.length !== 10) {
      return { success: false, error: `Invalid mobile: ${mobileNumber}` };
    }

    const channelNumber = process.env.WATI_CHANNEL_NUMBER || "17111452809";
    const body = {
      template_name: templateName,
      broadcast_name: `Order_${Date.now()}`,
      parameters: watiTemplateParameters(parameters),
      channel_number: channelNumber,
      language: process.env.WATI_TEMPLATE_LANGUAGE || "mr",
    };

    const waQuery = `91${phoneNumber}`;
    console.log(
      `📤 Sending WATI template "${templateName}" to ${phoneNumber} (API: ${waQuery}), channel: ${channelNumber}`
    );

    const authHeader = WATI_TOKEN.startsWith("Bearer ")
      ? WATI_TOKEN
      : `Bearer ${WATI_TOKEN}`;

    const response = await fetch(`${WATI_URL}?whatsappNumber=${waQuery}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader,
      },
      timeout: 25000,
    });

    let data;
    const rawText = await response.text();
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { raw: rawText };
    }

    const verdict = interpretWatiTemplateResponse(data, response.ok, response.status);

    if (verdict.ok) {
      console.log(
        `✅ WATI template accepted for ${phoneNumber} (${templateName})` +
          (verdict.localMessageId ? ` id=${verdict.localMessageId}` : "")
      );
      return {
        success: true,
        data: { ...data, localMessageId: verdict.localMessageId },
      };
    }

    console.error(
      `❌ WATI template NOT delivered to ${phoneNumber} (${templateName}) HTTP ${response.status}:`,
      verdict.error
    );
    console.error(`   WATI raw response:`, JSON.stringify(data).slice(0, 800));
    return { success: false, error: verdict.error, data };
  } catch (error) {
    console.error(`❌ Error sending WATI message:`, error.message);
    return { success: false, error: error.message };
  }
}

/** Coerce WATI template parameter values to strings (Date objects would serialize as ISO). */
function watiTemplateParameters(params) {
  return params.map((p) => ({
    name: p.name,
    value: String(p.value ?? "").trim() || "—",
  }));
}

/** Farmer-facing order id — business orderId first (matches ERP), then publicOrderCode. */
export function watiDisplayOrderId({ orderId, publicOrderCode } = {}) {
  if (orderId != null && orderId !== "") return String(orderId);
  if (publicOrderCode != null && publicOrderCode !== "") return String(publicOrderCode);
  return "N/A";
}

/**
 * "Pimpalgaon Bk, Niphad, Nashik" — village, taluka and district in one string.
 *
 * The WATI template body renders only {{village}}, so the full address has to travel in that
 * one parameter. Blank parts are dropped and duplicates collapsed.
 */
export function buildWatiLocationLabel(source = {}) {
  const parts = [
    source.village,
    source.talukaName || source.taluka,
    source.districtName || source.district,
  ];
  const seen = new Set();
  const cleaned = [];
  for (const part of parts) {
    const value = String(part ?? "").trim();
    if (!value || value === "N/A") continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(value);
  }
  return cleaned.join(", ") || "N/A";
}

/**
 * Village / taluka / district for a WATI recipient, falling back to the order when the
 * farmer document was fetched without those fields.
 */
export function buildWatiRecipientLocation(farmer, orderDetails = {}) {
  const pick = (...candidates) => {
    for (const c of candidates) {
      const v = String(c ?? "").trim();
      if (v && v !== "N/A") return v;
    }
    return "N/A";
  };
  return {
    village: pick(farmer?.village, orderDetails?.village),
    taluka: pick(farmer?.talukaName, farmer?.taluka, orderDetails?.taluka),
    district: pick(farmer?.districtName, farmer?.district, orderDetails?.district),
  };
}

/**
 * Shared params for order_accpeted_revamped / order_placed_revamped (IST dates).
 */
export function buildOrderConfirmationTemplateParameters(sendTo, orderDetails) {
  const {
    orderId,
    plantName,
    numberOfPlants,
    deliveryDate,
    orderBookingDate,
    createdAt,
    rate,
    totalAmount,
  } = orderDetails;

  const { plantParam, subtypeParam } = watiPlantAndSubtypeParams(
    plantName,
    orderDetails.plantSubtype
  );
  const isPapayaAccept = /papaya/i.test(
    `${plantName || ""} ${orderDetails.plantSubtype || ""}`
  );
  const acceptPlant = isPapayaAccept ? "Papaya" : plantParam;
  const acceptSubtype = isPapayaAccept ? WATI_MERGED_SUBTYPE_PLACEHOLDER : subtypeParam;

  const templateOrderId = watiDisplayOrderId(orderDetails);

  const formattedDelivery =
    formatWatiDateDdMmYyyy(deliveryDate) || "To be confirmed";
  const formattedBooking =
    formatWatiDateDdMmYyyy(orderBookingDate || createdAt) || "—";

  return watiTemplateParameters([
    { name: "name", value: sendTo.name || "Farmer" },
    { name: "id", value: templateOrderId },
    { name: "village", value: buildWatiLocationLabel(sendTo) },
    { name: "taluka", value: sendTo.talukaName || sendTo.taluka || "N/A" },
    { name: "district", value: sendTo.districtName || sendTo.district || "N/A" },
    { name: "number", value: sendTo.mobileNumber?.toString() || "N/A" },
    { name: "plant", value: acceptPlant },
    { name: "subtype", value: acceptSubtype },
    { name: "total_booked", value: numberOfPlants?.toString() || "0" },
    { name: "rate", value: rate?.toString() || "0" },
    { name: "total", value: totalAmount?.toString() || "0" },
    { name: "advacne", value: orderDetails.advanceAmount?.toString() || "0" },
    { name: "remaiing", value: orderDetails.remainingAmount?.toString() || "0" },
    { name: "booking", value: formattedBooking },
    { name: "booking_date", value: formattedBooking },
    { name: "delivery", value: formattedDelivery },
    { name: "deliveryDate", value: formattedDelivery },
  ]);
}

/**
 * Send order accepted WhatsApp message to farmer
 * @param {Object} farmer - Farmer details
 * @param {Object} orderDetails - Order details
 * @returns {Promise<Object>} Send result
 */
export async function sendOrderAcceptedWhatsApp(farmer, orderDetails) {
  try {
    const sendTo = buildWatiSendRecipient(
      farmer,
      buildWatiRecipientLocation(farmer, orderDetails)
    );
    if (!sendTo) {
      console.warn("⚠️ No farmer mobile number provided");
      return { success: false, error: "No mobile number" };
    }

    const templateName =
      process.env.WATI_ORDER_ACCEPTED_TEMPLATE || "order_accpeted_revamped";
    const parameters = buildOrderConfirmationTemplateParameters(sendTo, orderDetails);

    return await sendWatiTemplateMessage(
      sendTo.mobileNumber,
      templateName,
      parameters
    );
  } catch (error) {
    console.error("❌ Error in sendOrderAcceptedWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Order placed confirmation (WATI order_placed_revamped or same params as accepted).
 */
export async function sendOrderPlacedWhatsApp(farmer, orderDetails) {
  try {
    const sendTo = buildWatiSendRecipient(
      farmer,
      buildWatiRecipientLocation(farmer, orderDetails)
    );
    if (!sendTo) {
      console.warn("⚠️ No farmer mobile number provided");
      return { success: false, error: "No mobile number" };
    }

    const templateName =
      process.env.WATI_ORDER_PLACED_TEMPLATE || "order_placed_revamped";
    const parameters = buildOrderConfirmationTemplateParameters(sendTo, orderDetails);

    return await sendWatiTemplateMessage(
      sendTo.mobileNumber,
      templateName,
      parameters
    );
  } catch (error) {
    console.error("❌ Error in sendOrderPlacedWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

function watiParamValue(value, fallback = "N/A") {
  const s = String(value ?? "").trim();
  if (!s || s === "—" || s === "-") return fallback;
  return s;
}

/**
 * Dispatch notification — WATI template delivery_final_revamp (regular plant orders)
 * Placeholders: name, id, village, plant, subtype, total_dispatched, driver_name, vehicle_number, dispatch_date
 */
export async function sendOrderDispatchedWhatsAppDelivery1(farmer, details) {
  try {
    if (!farmer || !farmer.mobileNumber) {
      console.warn("⚠️ No farmer mobile number provided");
      return { success: false, error: "No mobile number" };
    }

    const formatIn = (d) => formatWatiDateDdMmYyyy(d) || "N/A";

    const { plantParam, subtypeParam } = watiPlantAndSubtypeParams(
      details.plantName,
      details.plantSubtype
    );
    const isPapayaDispatch = /papaya/i.test(
      `${details.plantName || ""} ${details.plantSubtype || ""} ${plantParam || ""} ${subtypeParam || ""}`
    );

    if (isPapayaDispatch) {
      // Papaya dispatch uses the driver-number template on the current WABA.
      const papayaTemplate =
        process.env.WATI_PAPAYA_DISPATCH_TEMPLATE || "driver_final_v2";
      const papayaParams = [
        { name: "driver_number", value: watiParamValue(details.driverNumber, "N/A") },
      ];
      return await sendWatiTemplateMessage(farmer.mobileNumber, papayaTemplate, papayaParams);
    }

    const parameters = [
      { name: "name", value: watiParamValue(farmer.name, "Customer") },
      { name: "id", value: watiParamValue(watiDisplayOrderId(details), "N/A") },
      { name: "village", value: watiParamValue(farmer.village, "N/A") },
      { name: "plant", value: watiParamValue(plantParam, "Plants") },
      { name: "subtype", value: watiParamValue(subtypeParam, "N/A") },
      { name: "total_dispatched", value: watiParamValue(details.totalDispatched ?? "0", "0") },
      { name: "driver_name", value: watiParamValue(details.driverName, "N/A") },
      { name: "vehicle_number", value: watiParamValue(details.vehicleNumber, "N/A") },
      { name: "dispatch_date", value: watiParamValue(formatIn(details.dispatchDate), "N/A") },
    ];

    if (farmer.sendToName) {
      console.log(
        `   📲 WATI dispatch → dealer ${farmer.sendToName} (${farmer.mobileNumber}); customer in template: ${parameters[0].value} / ${parameters[2].value}`
      );
    }

    const dispatchTemplate =
      process.env.WATI_DISPATCH_TEMPLATE || "delivery_final_revamp_v2";
    return await sendWatiTemplateMessage(farmer.mobileNumber, dispatchTemplate, parameters);
  } catch (error) {
    console.error("❌ Error in sendOrderDispatchedWhatsAppDelivery1:", error);
    return { success: false, error: error.message };
  }
}

export function buildDeliveryFinalSecondParameters(farmer, orderDetails) {
  const {
    publicOrderCode,
    orderId,
    plantName,
    plantSubtype,
    deliveryDate,
  } = orderDetails;

  // Approved WATI delivery_final_second body:
  // {{2}} plant type, {{3}} subtype — "तुमचं शेत {{2}} - {{3}} रोप..."
  // {{4}} delivery date, {{5}} order id — "डिलिव्हरी {{4}}", "ऑर्डर आयडी {{5}}"
  const displayOrderId = watiDisplayOrderId({ orderId, publicOrderCode });
  const { plant, subtype } = deliveryFinalSecondPlantSubtypeParams(plantName, plantSubtype);

  return [
    { name: "1", value: farmer?.name || "Farmer" },
    { name: "2", value: plant },
    { name: "3", value: subtype },
    { name: "4", value: formatDeliveryFinalSecondDate(deliveryDate) },
    { name: "5", value: displayOrderId },
  ];
}

export async function sendDeliveryFinalSecondWhatsApp(farmer, orderDetails) {
  try {
    const sendTo = buildWatiSendRecipient(farmer);
    if (!sendTo) {
      return { success: false, error: "No mobile number" };
    }

    const templateName =
      process.env.WATI_DELIVERY_FINAL_SECOND_TEMPLATE || "delivery_final_second";
    const parameters = buildDeliveryFinalSecondParameters(sendTo, orderDetails);

    return await sendWatiTemplateMessage(
      sendTo.mobileNumber,
      templateName,
      parameters
    );
  } catch (error) {
    console.error("❌ Error in sendDeliveryFinalSecondWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Send farm-ready / delivery confirmation template (defaults to delivery_final_second).
 */
export async function sendOrderReadyWhatsApp(farmer, orderDetails) {
  return sendDeliveryFinalSecondWhatsApp(farmer, orderDetails);
}

/**
 * WATI cancelled-order template — {{1}} name, {{2}} plant, {{3}} qty,
 * {{4}} order id, {{5}} booking date, {{6}} quantity, {{7}} delivery slot.
 */
export function buildOrderCancelledTemplateSummary() {
  return "[Template: order cancelled — रद्द करा / ऑर्डर कन्फर्म आहे]";
}

export function buildOrderCancelledParameters(farmer, orderDetails) {
  const {
    publicOrderCode,
    orderId,
    plantName,
    numberOfPlants,
    orderBookingDate,
    deliverySlotLabel,
  } = orderDetails;

  const displayOrderId = watiDisplayOrderId({ orderId, publicOrderCode });
  const qty = String(numberOfPlants ?? 0);
  const bookingDate =
    formatWatiDateDdMmYyyy(orderBookingDate) || "—";

  return [
    { name: "1", value: farmer?.name || "Farmer" },
    { name: "2", value: plantName || "Plants" },
    { name: "3", value: qty },
    { name: "4", value: displayOrderId },
    { name: "5", value: bookingDate },
    { name: "6", value: qty },
    { name: "7", value: deliverySlotLabel || "—" },
  ];
}

export async function sendOrderCancelledWhatsApp(farmer, orderDetails) {
  try {
    const sendTo = buildWatiSendRecipient(farmer);
    if (!sendTo) {
      return { success: false, error: "No mobile number" };
    }

    const templateName =
      process.env.WATI_ORDER_CANCELLED_TEMPLATE || "order_cancelled_revamped";
    const parameters = buildOrderCancelledParameters(sendTo, orderDetails);

    return await sendWatiTemplateMessage(
      sendTo.mobileNumber,
      templateName,
      parameters
    );
  } catch (error) {
    console.error("❌ Error in sendOrderCancelledWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Send payment reminder WhatsApp message to farmer
 * @param {Object} farmer - Farmer details
 * @param {Object} paymentDetails - Payment details
 * @returns {Promise<Object>} Send result
 */
export async function sendPaymentReminderWhatsApp(farmer, paymentDetails) {
  try {
    if (!farmer || !farmer.mobileNumber) {
      console.warn("⚠️ No farmer mobile number provided");
      return { success: false, error: "No mobile number" };
    }

    const { orderId, remainingAmount, dueDate } = paymentDetails;

    const formattedDate = formatWatiDateDdMmYyyy(dueDate) || "Soon";

    const parameters = [
      {
        name: "name",
        value: farmer.name || "Farmer",
      },
      {
        name: "orderNumber",
        value: orderId?.toString() || "N/A",
      },
      {
        name: "amount",
        value: remainingAmount ? `₹${remainingAmount}` : "₹0",
      },
      {
        name: "dueDate",
        value: formattedDate,
      },
    ];

    const templateName = "payment_reminder"; // Update this with your actual template name

    return await sendWatiTemplateMessage(
      farmer.mobileNumber,
      templateName,
      parameters
    );
  } catch (error) {
    console.error("❌ Error in sendPaymentReminderWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Send custom WhatsApp message to farmer
 * @param {string} mobileNumber - Mobile number
 * @param {string} templateName - Template name
 * @param {Object} customParams - Custom parameters
 * @returns {Promise<Object>} Send result
 */
export async function sendCustomWhatsApp(mobileNumber, templateName, customParams = {}) {
  try {
    const parameters = Object.entries(customParams).map(([key, value]) => ({
      name: key,
      value: value?.toString() || "",
    }));

    return await sendWatiTemplateMessage(mobileNumber, templateName, parameters);
  } catch (error) {
    console.error("❌ Error in sendCustomWhatsApp:", error);
    return { success: false, error: error.message };
  }
}

