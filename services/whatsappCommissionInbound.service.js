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
  formatCommissionDealerListChunks,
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

function sessionKeys(msg, phone) {
  return [...new Set([phone, phoneKey(msg?.from), phoneKey(msg?.chatJid), String(msg?.chatJid || "").trim()].filter(Boolean))];
}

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

function readSession(keys) {
  for (const key of keys) {
    const session = sessions.get(key);
    if (!session) continue;
    if (Date.now() - session.at > SESSION_TTL_MS) {
      sessions.delete(key);
      continue;
    }
    return session;
  }
  return null;
}

function writeSession(keys, session) {
  const stored = { ...session, at: Date.now() };
  keys.forEach((key) => sessions.set(key, stored));
}

function clearSession(keys) {
  keys.forEach((key) => sessions.delete(key));
}

function sessionWantsReply(session, text) {
  if (!session) return false;
  if (session.step === "pick") {
    if (parseCommissionListPick(text)) return true;
    return Boolean(matchDealerName(text, session.dealers).dealer || matchDealerName(text, session.dealers).needsChoice);
  }
  return parseCommissionChoice(text) != null;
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

async function sendSummary(msg, keys, dealer, period) {
  const sheet = await loadSheet(dealer.id, dealer.name, period);
  writeSession(keys, { step: "detail", dealer, period, sheet });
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

async function sendDetail(msg, keys, session) {
  const sheet = session.sheet || (await loadSheet(session.dealer.id, session.dealer.name, session.period));
  writeSession(keys, { ...session, step: "pdf", sheet });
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

async function resolveNamedDealer(msg, keys, name, period, dealers) {
  const match = matchDealerName(name, dealers);
  if (match.dealer) {
    await sendSummary(msg, keys, match.dealer, period);
    return;
  }
  if (match.needsChoice) {
    writeSession(keys, { step: "pick", dealers: match.choices, period });
    await reply(msg, formatDealerChoices(match.choices));
    return;
  }
  await reply(msg, formatNoDealerMatch(name, match.closest));
}

async function startCommand(msg, keys, command) {
  const period = commissionPeriod();
  if (!command.name) {
    const dealers = await listDealerCommissionSummaries(period);
    if (!dealers.length) {
      clearSession(keys);
      await reply(msg, `No dealer commission from ${formatCommissionRange(period.startDate, period.endDate)}.`);
      return;
    }
    writeSession(keys, { step: "pick", dealers, period });
    for (const chunk of formatCommissionDealerListChunks({ ...period, dealers })) {
      await reply(msg, chunk);
    }
    return;
  }
  const dealers = await loadDealers();
  await resolveNamedDealer(msg, keys, command.name, period, dealers);
}

async function handleSession(msg, keys, session, text) {
  if (session.step === "pick") {
    const index = parseCommissionListPick(text);
    if (index) {
      const dealer = session.dealers[index - 1];
      if (!dealer) {
        await reply(msg, "Reply with a number from the list.");
        return true;
      }
      await sendSummary(msg, keys, dealer, session.period);
      return true;
    }
    await resolveNamedDealer(msg, keys, text, session.period, session.dealers);
    return true;
  }

  const choice = parseCommissionChoice(text);
  if (session.step === "detail") {
    if (choice === 1) {
      await sendDetail(msg, keys, session);
      return true;
    }
    if (choice === 2) {
      clearSession(keys);
      await reply(msg, "OK.");
      return true;
    }
    return false;
  }

  if (session.step === "pdf") {
    if (choice === 1) {
      clearSession(keys);
      await sendPdf(msg, session);
      return true;
    }
    if (choice === 2) {
      clearSession(keys);
      await reply(msg, "OK.");
      return true;
    }
    return false;
  }

  return false;
}

export async function handleCommissionWhatsappInboundMessage(msg) {
  if (!(await isAdminDm(msg))) return { handled: false };

  const text = String(msg?.body || "").trim();
  if (!text) return { handled: false };

  const phone = await senderPhone(msg);
  const keys = sessionKeys(msg, phone);
  const command = parseCommissionCommand(text);
  if (command) {
    clearSession(keys);
    await startCommand(msg, keys, command);
    return { handled: true, reason: command.name ? "dealer" : "list" };
  }

  const session = readSession(keys);
  if (!session || !sessionWantsReply(session, text)) return { handled: false };

  const handled = await handleSession(msg, keys, session, text);
  return { handled, reason: handled ? session.step : "ignored" };
}
