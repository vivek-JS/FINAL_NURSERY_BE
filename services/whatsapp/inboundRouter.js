/**
 * Routes incoming WhatsApp messages + delivery receipts to the existing ERP handlers.
 * Handlers are imported lazily: they import whatsappAlertService, which imports this module's facade.
 */
import { getActiveSocket, waEvents } from "./connection.js";
import { extractEditedText, toInboundMessage } from "./messageAdapter.js";
import { sendWhatsAppText } from "./transport.js";

/** Baileys status (ERROR 0 … PLAYED 5) → campaign ack scale (-1 failed … 4 played). */
const toCampaignAck = (status) => status - 1;

const logError = (scope) => (err) =>
  console.error(`[WhatsApp] ${scope} handler error:`, err?.message || err);

async function routeInbound(raw) {
  const msg = await toInboundMessage(raw, { socket: getActiveSocket(), sendText: sendWhatsAppText });
  if (String(msg.chatJid || "").endsWith("@g.us")) {
    console.log(`[WhatsApp inbound] group=${msg.chatJid} from=${msg.from} fromMe=${msg.fromMe} type=${msg.type} len=${String(msg.body || "").length}`);
  }
  if (msg.fromMe || msg.isStatus) return;

  // stock WM / stock P from any number, before the load handlers.
  const { handleExcessStockInboundMessage } = await import("../whatsappExcessStockInbound.service.js");
  const excessStock = await handleExcessStockInboundMessage(msg).catch(logError("Excess stock inbound"));
  if (excessStock?.handled) return;

  // Komb sowing (papaya, no packets). Kept off the vehicle load handlers.
  const { handleKombWhatsappInboundMessage } = await import("../whatsappKombInbound.service.js");
  const komb = await handleKombWhatsappInboundMessage(msg).catch(logError("Komb inbound"));
  if (komb?.handled) return;

  // Group chats: GH unload → rope-return → primary ledger → secondary lagwad → work diary → attendance → sowing.
  if (String(msg.chatJid || "").endsWith("@g.us")) {
    const { handleGhWhatsappInboundMessage } = await import("../whatsappGhInbound.service.js");
    const gh = await handleGhWhatsappInboundMessage(msg).catch(logError("GH inbound"));
    if (gh?.handled) return;

    try {
      const { handleHardeningDailyStatsInboundMessage } = await import(
        "../whatsappHardeningDailyStatsInbound.service.js"
      );
      const dailyStats = await handleHardeningDailyStatsInboundMessage(msg).catch(
        logError("Hardening daily stats inbound")
      );
      if (dailyStats?.handled) return;
    } catch (err) {
      if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
        logError("Hardening daily stats inbound")(err);
      }
    }

    const [
      { handleHardeningLoadInboundMessage },
      { handlePrimaryWhatsappInboundMessage },
      { handleLagwadSlipInboundMessage },
      { handleWorkOfInboundMessage },
      { handleVillageAttendanceInboundMessage },
      { handleSowingSlipInboundMessage },
      { handleBookingOrderInboundMessage },
      { handleFarmerVisitInboundMessage },
    ] = await Promise.all([
      import("../whatsappHardeningLoadInbound.service.js"),
      import("../whatsappPrimaryInbound.service.js"),
      import("../whatsappLagwadInbound.service.js"),
      import("../whatsappWorkOfInbound.service.js"),
      import("../whatsappVillageAttendanceInbound.service.js"),
      import("../whatsappSowingInbound.service.js"),
      import("../whatsappBookingOrderInbound.service.js"),
      import("../whatsappFarmerVisitInbound.service.js"),
    ]);
    const primary = await handlePrimaryWhatsappInboundMessage(msg).catch(logError("Primary slip inbound"));
    if (primary?.handled) return;
    const hardening = await handleHardeningLoadInboundMessage(msg).catch(
      logError("Hardening load/return inbound")
    );
    if (hardening?.handled) return;
    const lagwad = await handleLagwadSlipInboundMessage(msg).catch(logError("Lagwad slip inbound"));
    if (lagwad?.handled) return;
    const workOf = await handleWorkOfInboundMessage(msg).catch(logError("Work-of inbound"));
    if (workOf?.handled) return;
    const att = await handleVillageAttendanceInboundMessage(msg).catch(logError("Village attendance inbound"));
    if (att?.handled) return;
    try {
      const { handleInventoryWhatsappInboundMessage } = await import("../whatsappInventoryInbound.service.js");
      const inventory = await handleInventoryWhatsappInboundMessage(msg).catch(
        logError("Inventory slip inbound")
      );
      if (inventory?.handled) return;
    } catch (err) {
      // Optional module — skip when not deployed yet.
      if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
        logError("Inventory slip inbound")(err);
      }
    }
    // Booking-group farmer orders before visit captions (photo + name/village).
    const bookingOrder = await handleBookingOrderInboundMessage(msg).catch(
      logError("Booking order inbound")
    );
    if (bookingOrder?.handled) return;
    const farmerVisit = await handleFarmerVisitInboundMessage(msg).catch(logError("Farmer visit inbound"));
    if (farmerVisit?.handled) return;
    try {
      const { handleSowingExcessRequestInboundMessage } = await import(
        "../whatsappSowingExcessRequestInbound.service.js"
      );
      const excessRequest = await handleSowingExcessRequestInboundMessage(msg).catch(
        logError("Sowing excess request inbound")
      );
      if (excessRequest?.handled) return;
    } catch (err) {
      if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
        logError("Sowing excess request inbound")(err);
      }
    }
    await handleSowingSlipInboundMessage(msg).catch(logError("Sowing slip inbound"));
    return;
  }

  const [
    { handleCampaignInboundMessage },
    { handleSowingSlipInboundMessage },
    { handleAgriLoadInboundMessage },
    { handleHardeningLoadInboundMessage },
    { handleWebJsInboundMessage },
    { handleFolioExpenseInboundMessage },
  ] = await Promise.all([
    import("../whatsappCampaignBridge.service.js"),
    import("../whatsappSowingInbound.service.js"),
    import("../whatsappAgriLoadInbound.service.js"),
    import("../whatsappHardeningLoadInbound.service.js"),
    import("../whatsappOrderWebInbound.js"),
    import("../folioExpenseInbound.service.js"),
  ]);

  if (/^gh\b/i.test(String(msg.body || "").trim())) {
    console.log(`[WhatsApp inbound] dm gh len=${String(msg.body || "").trim().length}`);
  }
  const { handleGhWhatsappInboundMessage } = await import("../whatsappGhInbound.service.js");
  const ghDm = await handleGhWhatsappInboundMessage(msg).catch(logError("GH inbound"));
  if (ghDm?.handled) return;

  await handleCampaignInboundMessage(msg).catch(logError("Campaign inbound"));
  try {
    const { handleSowingExcessRequestInboundMessage } = await import(
      "../whatsappSowingExcessRequestInbound.service.js"
    );
    const excessRequest = await handleSowingExcessRequestInboundMessage(msg).catch(
      logError("Sowing excess request inbound")
    );
    if (excessRequest?.handled) return;
  } catch (err) {
    if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
      logError("Sowing excess request inbound")(err);
    }
  }
  const sowing = await handleSowingSlipInboundMessage(msg).catch(logError("Sowing slip inbound"));
  if (sowing?.handled) return;
  const agri = await handleAgriLoadInboundMessage(msg);
  if (agri?.handled) return;
  try {
    const { handleHardeningDailyStatsInboundMessage } = await import(
      "../whatsappHardeningDailyStatsInbound.service.js"
    );
    const dailyStatsDm = await handleHardeningDailyStatsInboundMessage(msg).catch(
      logError("Hardening daily stats inbound")
    );
    if (dailyStatsDm?.handled) return;
  } catch (err) {
    if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
      logError("Hardening daily stats inbound")(err);
    }
  }
  const { handlePrimaryWhatsappInboundMessage } = await import("../whatsappPrimaryInbound.service.js");
  const primaryDm = await handlePrimaryWhatsappInboundMessage(msg).catch(logError("Primary slip inbound"));
  if (primaryDm?.handled) return;
  const hardening = await handleHardeningLoadInboundMessage(msg).catch(
    logError("Hardening load/return inbound")
  );
  if (hardening?.handled) return;
  const folio = await handleFolioExpenseInboundMessage(msg).catch(logError("Folio expense inbound"));
  if (folio?.handled) return;
  await handleWebJsInboundMessage(msg);
}

async function routeAck(messageId, status) {
  const { handleCampaignMessageAck } = await import("../whatsappCampaignBridge.service.js");
  await handleCampaignMessageAck(messageId, toCampaignAck(status));
}

async function routeMessageEdit({ key, editedMessage, messageTimestamp }) {
  const messageId = String(key?.id || "").trim();
  const chatJid = String(key?.remoteJid || "").trim();
  const newBody = extractEditedText(editedMessage);
  if (!messageId || !newBody) return;
  if (!chatJid.endsWith("@g.us")) return;
  if (key?.fromMe) return;

  const editedAt =
    messageTimestamp != null
      ? new Date(
          Number(messageTimestamp) > 1e12 ? Number(messageTimestamp) : Number(messageTimestamp) * 1000
        )
      : new Date();

  console.log(
    `[WhatsApp edit inbound] group=${chatJid} id=${messageId} len=${newBody.length}`
  );

  const { handleBookingOrderMessageEdit } = await import("../whatsappBookingOrderInbound.service.js");
  const orderEdit = await handleBookingOrderMessageEdit({
    messageId,
    chatJid,
    newBody,
    editedAt,
  }).catch(logError("Booking order edit"));
  if (orderEdit?.handled) return;

  const { handleFarmerVisitMessageEdit } = await import("../whatsappFarmerVisitInbound.service.js");
  const visitEdit = await handleFarmerVisitMessageEdit({
    messageId,
    chatJid,
    newBody,
    editedAt,
  }).catch(logError("Farmer visit edit"));
  if (visitEdit?.handled) return;

  try {
    const { handleHardeningDailyStatsMessageEdit } = await import(
      "../whatsappHardeningDailyStatsInbound.service.js"
    );
    await handleHardeningDailyStatsMessageEdit({
      messageId,
      chatJid,
      newBody,
      editedAt,
    }).catch(logError("Hardening daily stats edit"));
  } catch (err) {
    if (!/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(err?.message || err))) {
      logError("Hardening daily stats edit")(err);
    }
  }
}

async function flushQueuedAlerts() {
  const { flushPendingWhatsAppAlerts } = await import("../whatsappAlertService.js");
  await flushPendingWhatsAppAlerts();
}

let attached = false;

export function attachWhatsAppRouters() {
  if (attached) return;
  attached = true;
  waEvents.on("message", (raw) => void routeInbound(raw).catch(logError("Inbound")));
  waEvents.on("messageEdit", (payload) => void routeMessageEdit(payload).catch(logError("Message edit")));
  waEvents.on("ack", (id, status) => void routeAck(id, status).catch(logError("Ack")));
  waEvents.on("ready", () => void flushQueuedAlerts().catch(logError("Alert flush")));
}
