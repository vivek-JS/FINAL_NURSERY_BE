/**
 * Personal Folio ledgers for Vivek and Shruti.
 * Categories are shared. Expenses are stored in a separate collection per person.
 * 1:1 chats only. Other text from those numbers is left for the rest of the bot.
 */
import { folioExpensesFor } from "../models/folioExpense.model.js";
import FolioExpenseCategory from "../models/folioExpenseCategory.model.js";
import FolioExpenseChoice from "../models/folioExpenseChoice.model.js";
import { folioOwnerByPhone } from "./folioExpenseOwners.js";
import { sendWhatsAppMedia } from "./whatsapp/transport.js";
import {
  formatFolioReportMessage,
  loadFolioMonthReport,
  renderFolioReportPdf,
  resolveReportMonth,
} from "./folioExpenseReport.service.js";
import {
  categoryColorAt,
  defaultCodeFromName,
  matchCategories,
  parseAmountOnly,
  parseChoiceIndex,
  parseBareCategory,
  parseCreateCategory,
  parseExpenseLine,
  parseListCategories,
  parseReport,
  parseZeroExpense,
} from "./folioExpenseParser.service.js";

const CHOICE_TTL_MS = 30 * 60 * 1000;

const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function messageIdOf(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

function spentAtFrom(msg) {
  const raw = msg?.timestamp;
  const date = raw instanceof Date ? raw : new Date(raw || Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function inr(amount) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
}

function prettyName(name) {
  if (/[a-z]/.test(name) && /[A-Z]/.test(name)) return name;
  return name.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function formatIst(date) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

async function resolveOwner(msg) {
  const chat = String(msg?.chatJid || "");
  if (chat.endsWith("@g.us") || msg?.fromMe || msg?.isStatus) return null;
  const direct = folioOwnerByPhone(msg?.from);
  if (direct) return direct;
  const from = String(msg?.from || "");
  if (!from.includes("@lid")) return null;
  try {
    const contact = await msg.getContact?.();
    return folioOwnerByPhone(contact?.number);
  } catch {
    return null;
  }
}

async function reply(msg, text) {
  const sent = await msg.reply(text);
  return String(sent?.messageId || "").trim();
}

async function findQuotedExpense(quotedId, Expense) {
  const id = String(quotedId || "").trim();
  if (!id || !Expense) return null;
  return Expense.findOne({
    $or: [
      { whatsappMessageId: id },
      { confirmMessageId: id },
      { linkedMessageIds: id },
    ],
  });
}

function correctionFrom(text) {
  const line = parseExpenseLine(text);
  if (line) return { amount: line.amount, note: line.note };
  const amount = parseAmountOnly(text);
  if (amount != null) return { amount, note: "" };
  return null;
}

async function rememberConfirm(doc, confirmId) {
  if (!confirmId) return;
  const linked = [...new Set([...(doc.linkedMessageIds || []), confirmId])];
  doc.confirmMessageId = confirmId;
  doc.linkedMessageIds = linked;
  await doc.save();
}

async function saveExpense({ Expense, category, amount, note, spentAt, rawMessage, userMessageId, phone }) {
  return Expense.create({
    categoryId: category._id || category.categoryId,
    amount,
    note: note || "",
    spentAt,
    source: "whatsapp",
    whatsappMessageId: userMessageId || undefined,
    linkedMessageIds: userMessageId ? [userMessageId] : [],
    senderPhone: phone,
    rawMessage: rawMessage || "",
  });
}

export async function handleFolioExpenseInboundMessage(msg) {
  const owner = await resolveOwner(msg);
  if (!owner) return { handled: false, reason: "source_not_allowed" };
  const Expense = folioExpensesFor(owner.key);

  const text = String(msg?.body || "").trim();
  if (!text) return { handled: false, reason: "empty" };

  const msgId = messageIdOf(msg);
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId && (await Expense.exists({ whatsappMessageId: msgId }))) {
    markSeen(msgId);
    return { handled: true, reason: "duplicate_db" };
  }

  const phone = owner.phone;
  const quoted = await findQuotedExpense(msg?.quotedId, Expense);
  if (quoted) {
    const correction = correctionFrom(text);
    if (!correction) return { handled: false, reason: "quote_not_correction" };
    const previous = quoted.amount;
    quoted.amount = correction.amount;
    if (correction.note) quoted.note = correction.note;
    if (msgId) quoted.linkedMessageIds = [...new Set([...(quoted.linkedMessageIds || []), msgId])];
    await quoted.save();
    markSeen(msgId);
    const category = await FolioExpenseCategory.findById(quoted.categoryId).lean();
    const label = category?.name || "Expense";
    const confirmId = await reply(
      msg,
      `${owner.name} · ${label} updated ${inr(previous)} → ${inr(correction.amount)}`
    );
    await rememberConfirm(quoted, confirmId);
    return { handled: true, reason: "corrected", expenseId: quoted._id };
  }

  if (parseBareCategory(text)) {
    markSeen(msgId);
    await reply(msg, "Send cat Gadgets to create a category. Send all to see every category.");
    return { handled: true, reason: "category_help" };
  }

  const created = parseCreateCategory(text);
  if (created) {
    markSeen(msgId);
    created.name = prettyName(created.name);
    const nameKey = created.name.toLowerCase();
    const code = created.code || defaultCodeFromName(created.name);
    if (!/^[A-Z]{1,4}$/.test(code)) {
      await reply(msg, "Send a short code, for example create cat Petrol P");
      return { handled: true, reason: "code_required" };
    }
    const [nameTaken, codeTaken] = await Promise.all([
      FolioExpenseCategory.findOne({ nameKey }).lean(),
      FolioExpenseCategory.findOne({ code }).lean(),
    ]);
    if (nameTaken) {
      await reply(msg, `${nameTaken.name} already exists as ${nameTaken.code}`);
      return { handled: true, reason: "name_exists" };
    }
    if (codeTaken) {
      await reply(
        msg,
        `${code} is already ${codeTaken.name}. Send another code, for example create cat ${created.name} X`
      );
      return { handled: true, reason: "code_taken" };
    }
    await FolioExpenseCategory.create({
      name: created.name,
      nameKey,
      code,
      color: categoryColorAt(await FolioExpenseCategory.countDocuments()),
      active: true,
    });
    await reply(msg, `Created ${created.name} (${code}). Send ${code} 300 blinkit to log an expense.`);
    return { handled: true, reason: "category_created" };
  }

  if (parseListCategories(text)) {
    markSeen(msgId);
    const categories = await FolioExpenseCategory.find({ active: true }).sort({ code: 1 }).lean();
    if (!categories.length) {
      await reply(msg, "No categories yet. Send cat Vivek to create one.");
      return { handled: true, reason: "list_empty" };
    }
    const lines = categories.map((row) => `${row.code} ${row.name}`);
    await reply(msg, ["Categories", ...lines, "", "F 300 blinkit adds to Food."].join("\n"));
    return { handled: true, reason: "list" };
  }

  const reportAsk = parseReport(text);
  if (reportAsk) {
    markSeen(msgId);
    const month = resolveReportMonth(reportAsk, spentAtFrom(msg));
    const report = await loadFolioMonthReport(month, owner.key);
    if (!report) {
      await reply(msg, "Send report, or report december");
      return { handled: true, reason: "bad_report" };
    }
    if (!reportAsk.pdf) {
      await reply(msg, formatFolioReportMessage(report));
      return { handled: true, reason: "report" };
    }
    const pdf = await renderFolioReportPdf(report);
    const sent = await sendWhatsAppMedia(msg.chatJid || msg.from, {
      buffer: pdf,
      mimetype: "application/pdf",
      fileName: `Folio-${owner.name}-${report.month}.pdf`,
    });
    if (!sent?.ok) await reply(msg, "Could not send the PDF.");
    return { handled: true, reason: "report_pdf" };
  }

  const pending = await FolioExpenseChoice.findOne({ phone });
  const choice = parseChoiceIndex(text);
  if (pending && pending.expiresAt > new Date() && choice && choice <= pending.candidates.length) {
    const picked = pending.candidates[choice - 1];
    const category = await FolioExpenseCategory.findById(picked.categoryId);
    if (!category) {
      await pending.deleteOne();
      await reply(msg, "That category is gone. Send the expense again.");
      markSeen(msgId);
      return { handled: true, reason: "choice_missing" };
    }
    const doc = await saveExpense({
      Expense,
      category,
      amount: pending.amount,
      note: pending.note,
      spentAt: pending.spentAt,
      rawMessage: pending.rawMessage,
      userMessageId: pending.userMessageId || msgId,
      phone,
    });
    await pending.deleteOne();
    markSeen(msgId);
    const confirmId = await reply(
      msg,
      `${owner.name} · ${category.name} ${inr(pending.amount)}${pending.note ? ` · ${pending.note}` : ""} · ${formatIst(pending.spentAt)}`
    );
    await rememberConfirm(doc, confirmId);
    return { handled: true, reason: "choice_saved", expenseId: doc._id };
  }

  const zero = parseZeroExpense(text);
  if (zero) {
    const categories = await FolioExpenseCategory.find({ active: true }).lean();
    const matches = matchCategories(zero.token, categories);
    if (!matches.length) return { handled: false, reason: "no_category" };
    markSeen(msgId);
    const code = matches[0].code;
    const sample = zero.note ? `${code} 300 ${zero.note}` : `${code} 300`;
    await reply(msg, `Amount must be more than 0. Send ${sample}.`);
    return { handled: true, reason: "zero_amount" };
  }

  const line = parseExpenseLine(text);
  if (!line) return { handled: false, reason: "not_expense" };

  const categories = await FolioExpenseCategory.find({ active: true }).lean();
  const matches = matchCategories(line.token, categories);
  if (!matches.length) return { handled: false, reason: "no_category" };

  if (pending) await pending.deleteOne();
  markSeen(msgId);

  if (matches.length > 1) {
    const spentAt = spentAtFrom(msg);
    await FolioExpenseChoice.findOneAndUpdate(
      { phone },
      {
        phone,
        amount: line.amount,
        note: line.note,
        spentAt,
        rawMessage: text,
        userMessageId: msgId,
        candidates: matches.map((row) => ({
          categoryId: row._id,
          name: row.name,
          code: row.code,
        })),
        expiresAt: new Date(Date.now() + CHOICE_TTL_MS),
      },
      { upsert: true, new: true }
    );
    const options = matches.map((row, index) => `${index + 1}) ${row.name} (${row.code})`).join("\n");
    await reply(msg, `Which category for ${inr(line.amount)}?\n${options}\nReply with the number`);
    return { handled: true, reason: "disambiguate" };
  }

  const category = matches[0];
  const spentAt = spentAtFrom(msg);
  const doc = await saveExpense({
    Expense,
    category,
    amount: line.amount,
    note: line.note,
    spentAt,
    rawMessage: text,
    userMessageId: msgId,
    phone,
  });
  const confirmId = await reply(
    msg,
    `${owner.name} · ${category.name} ${inr(line.amount)}${line.note ? ` · ${line.note}` : ""} · ${formatIst(spentAt)}`
  );
  await rememberConfirm(doc, confirmId);
  return { handled: true, reason: "saved", expenseId: doc._id };
}
