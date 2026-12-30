/**
 * Admin DM: commission summary, detail message, then the sheet PDF.
 * Other numbers and group chats are left for the rest of the bot.
 */
import User from "../models/user.model.js";
import {
  fetchDealerCommissionSheet,
  listDealerCommissionSummaries,
} from "./dealerCommission.service.js";
import { commissionPdfFileName, renderCommissionSheetPdf } from "./commissionSheetPdf.service.js";
import { getAdminNumbersFromEnv } from "./whatsappAlertService.js";
import { sendWhatsAppMedia } from "./whatsapp/transport.js";
import {
  commissionPeriod,
  formatCommissionDealerList,
  formatCommissionDetail,
  formatCommissionRange,
  formatCommissionSummary,
  formatDealerChoices,
  formatNoDealerMatch,
  matchDealerName,
  parseCommissionChoice,
  parseCommissionCommand,
  parseCommissionListPick,
} from "./whatsappCommissionParser.service.js";

const SESSION_TTL_MS = 30 * 60 * 1000;
const sessions = new Map();

function phoneDigits(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function adminPhones() {
  return [process.env.ADMIN_PHONE, ...getAdminNumbersFromEnv()]
    .flatMap((value) => String(value || "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

function phoneKey(value) {
  const digits = phoneDigits(value);
  return digits ? digits.slice(-10) : "";
}

async function senderPhone(msg) {
  const direct = phoneKey(msg?.from) || phoneKey(msg?.chatJid);
  if (direct && !String(msg?.from || "").includes("@lid") && !String(msg?.chatJid || "").includes("@lid")) {
    return direct;
  }
  try {
    const contact = await msg.getContact?.();
    return phoneKey(contact?.number) || direct;
  } catch {
    return direct;
  }
}

async function isAdminDm(msg) {
  const chat = String(msg?.chatJid || "");
  if (chat.endsWith("@g.us") || msg?.fromMe || msg?.isStatus) return false;
  const allowed = new Set(adminPhones().map(phoneDigits).filter(Boolean));
  if (!allowed.size) return false;
  const ids = [msg?.from, msg?.chatJid].map((value) => phoneDigits(String(value || "").split("@")[0]));
  if (ids.some((phone) => phone && allowed.has(phone))) return true;
  const resolved = await senderPhone(msg);
  return Boolean(resolved && allowed.has(phoneDigits(resolved)));
}

function sessionKey(msg, phone) {
  return phone || phoneKey(msg?.from) || phoneKey(msg?.chatJid) || String(msg?.chatJid || "");
}

function readSession(key) {
  const session = sessions.get(key);
  if (!session) return null;
  if (Date.now() - session.at > SESSION_TTL_MS) {
    sessions.delete(key);
    return null;
  }
  return session;
}

function writeSession(key, session) {
  sessions.set(key, { ...session, at: Date.now() });
}

async function reply(msg, text) {
  await msg.reply(text);
}

async function loadDealers() {
  const dealers = await User.find({
    $or: [{ jobTitle: "DEALER" }, { role: "DEALER" }],
    isDisabled: { $ne: true },
  })
    .select("name")
    .lean();
  return dealers.map((dealer) => ({ id: String(dealer._id), name: dealer.name || "Dealer" }));
}

async function loadSheet(dealerId, dealerName, period) {
  const sheet = await fetchDealerCommissionSheet(dealerId, period);
  return { ...sheet, dealerName: dealerName || sheet.dealerName || "Dealer" };
}

async function sendSummary(msg, key, dealer, period) {
  const sheet = await loadSheet(dealer.id, dealer.name, period);
  writeSession(key, { step: "detail", dealer, period, sheet });
  await reply(
    msg,
    formatCommissionSummary({
      dealerName: dealer.name,
      startDate: period.startDate,
      endDate: period.endDate,
      expected: sheet.totals?.expectedCommission,
      actual: sheet.totals?.actualCommission,
    })
  );
}

async function sendDetail(msg, key, session) {
  const sheet = session.sheet || (await loadSheet(session.dealer.id, session.dealer.name, session.period));
  writeSession(key, { ...session, step: "pdf", sheet });
  await reply(
    msg,
    formatCommissionDetail({
      dealerName: session.dealer.name,
      startDate: session.period.startDate,
      endDate: session.period.endDate,
      expected: sheet.totals?.expectedCommission,
      actual: sheet.totals?.actualCommission,
      orders: sheet.totals?.orders,
      balance: sheet.totals?.balanceAmount,
    })
  );
}

async function sendPdf(msg, session) {
  const sheet = session.sheet || (await loadSheet(session.dealer.id, session.dealer.name, session.period));
  try {
    const buffer = await renderCommissionSheetPdf(sheet);
    const sent = await sendWhatsAppMedia(msg.chatJid || msg.from, {
      buffer,
      mimetype: "application/pdf",
      fileName: commissionPdfFileName(session.dealer.name, session.period.startDate, session.period.endDate),
    });
    if (!sent?.ok) await reply(msg, "Could not send the PDF.");
  } catch (err) {
    console.error("[WhatsApp commission] PDF error:", err?.message || err);
    await reply(msg, "Could not send the PDF.");
  }
}

async function resolveNamedDealer(msg, key, name, period, dealers) {
  const match = matchDealerName(name, dealers);
  if (match.dealer) {
    await sendSummary(msg, key, match.dealer, period);
    return;
  }
  if (match.needsChoice) {
    writeSession(key, { step: "pick", dealers: match.choices, period });
    await reply(msg, formatDealerChoices(match.choices));
    return;
  }
  await reply(msg, formatNoDealerMatch(name, match.closest));
}

async function startCommand(msg, key, command) {
  const period = commissionPeriod();
  if (!command.name) {
    const dealers = await listDealerCommissionSummaries(period);
    if (!dealers.length) {
      sessions.delete(key);
      await reply(msg, `No dealer commission from ${formatCommissionRange(period.startDate, period.endDate)}.`);
      return;
    }
    writeSession(key, { step: "pick", dealers, period });
    await reply(msg, formatCommissionDealerList({ ...period, dealers }));
    return;
  }
  const dealers = await loadDealers();
  await resolveNamedDealer(msg, key, command.name, period, dealers);
}

async function handleSession(msg, key, session, text) {
  if (session.step === "pick") {
    const index = parseCommissionListPick(text);
    if (index) {
      const dealer = session.dealers[index - 1];
      if (!dealer) {
        await reply(msg, "Reply with a number from the list.");
        return true;
      }
      await sendSummary(msg, key, dealer, session.period);
      return true;
    }
    await resolveNamedDealer(msg, key, text, session.period, session.dealers);
    return true;
  }

  const choice = parseCommissionChoice(text);
  if (session.step === "detail") {
    if (choice === 1) {
      await sendDetail(msg, key, session);
      return true;
    }
    if (choice === 2) {
      sessions.delete(key);
      await reply(msg, "OK.");
      return true;
    }
    await reply(msg, "Need detailed?\n1 Yes\n2 No");
    return true;
  }

  if (session.step === "pdf") {
    if (choice === 1) {
      sessions.delete(key);
      await sendPdf(msg, session);
      return true;
    }
    if (choice === 2) {
      sessions.delete(key);
      await reply(msg, "OK.");
      return true;
    }
    await reply(msg, "Need PDF?\n1 Yes\n2 No");
    return true;
  }

  return false;
}

export async function handleCommissionWhatsappInboundMessage(msg) {
  if (!(await isAdminDm(msg))) return { handled: false };

  const text = String(msg?.body || "").trim();
  if (!text) return { handled: false };

  const phone = await senderPhone(msg);
  const key = sessionKey(msg, phone);
  const command = parseCommissionCommand(text);
  if (command) {
    sessions.delete(key);
    await startCommand(msg, key, command);
    return { handled: true, reason: command.name ? "dealer" : "list" };
  }

  const session = readSession(key);
  if (!session) return { handled: false };

  const handled = await handleSession(msg, key, session, text);
  return { handled, reason: handled ? session.step : "ignored" };
}
