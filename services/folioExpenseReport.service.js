import PDFDocument from "pdfkit";
import { folioExpensesFor } from "../models/folioExpense.model.js";
import FolioExpenseCategory from "../models/folioExpenseCategory.model.js";
import { folioOwnerByKey } from "./folioExpenseOwners.js";

const INK = "#241916";
const MUTED = "#574842";
const LINE = "#D8CEC0";
const CREAM = "#FAF7F2";
const PRIMARY = "#94341A";

function istYearMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${year}-${month}`;
}

function shiftMonth(ym, delta) {
  const [year, month] = ym.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthBounds(ym) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(ym || ""));
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return {
    ym: match[0],
    start: new Date(`${match[0]}-01T00:00:00+05:30`),
    end: new Date(`${shiftMonth(match[0], 1)}-01T00:00:00+05:30`),
  };
}

function monthLabel(ym) {
  const [year, month] = ym.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function rupees(value) {
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
  return `Rs ${formatted}`;
}

function whenLabel(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(value));
}

function chatMoney(amount) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
}

function dayLabel(value) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  }).format(new Date(value));
}

export function formatFolioReportMessage(report) {
  const categories = (report.categories || []).map(
    (row) => `*${row.name}* (${row.code})\n${chatMoney(row.total)} · *${row.share}%*`
  );
  const expenses = [...(report.expenses || [])].reverse().slice(0, 15).map((row) => {
    const note = row.note || row.categoryName || "Expense";
    return `${dayLabel(row.spentAt)} · ${note} · *${chatMoney(row.amount)}*`;
  });
  return [
    `*Folio · ${report.ownerName || "Vivek"}*`,
    `*${report.monthLabel}*`,
    "",
    `*${chatMoney(report.total)}*`,
    `${report.count} expenses`,
    "",
    "*Categories*",
    categories.join("\n") || "None",
    "",
    "*Expenses*",
    expenses.join("\n") || "None",
  ].join("\n");
}

export function resolveReportMonth(parsed, now = new Date()) {
  if (!parsed) return istYearMonth(now);
  if (/^\d{4}-\d{2}$/.test(parsed.month || "")) return parsed.month;
  const current = istYearMonth(now);
  if (parsed.monthIndex == null) return current;
  const [year, month] = current.split("-").map(Number);
  const target = parsed.monthIndex + 1;
  const useYear = target > month ? year - 1 : year;
  return `${useYear}-${String(target).padStart(2, "0")}`;
}

export async function loadFolioMonthReport(ym, ownerKey = "vivek") {
  const bounds = monthBounds(ym);
  if (!bounds) return null;
  const owner = folioOwnerByKey(ownerKey);
  const Expense = folioExpensesFor(owner.key);
  const [categories, expenses] = await Promise.all([
    FolioExpenseCategory.find({ active: true }).lean(),
    Expense.find({ spentAt: { $gte: bounds.start, $lt: bounds.end } })
      .sort({ spentAt: 1, createdAt: 1 })
      .lean(),
  ]);
  const totals = new Map();
  for (const expense of expenses) {
    const key = String(expense.categoryId);
    const prev = totals.get(key) || { total: 0, count: 0 };
    prev.total += Number(expense.amount || 0);
    prev.count += 1;
    totals.set(key, prev);
  }
  const grand = expenses.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const rows = categories
    .map((category) => {
      const bucket = totals.get(String(category._id)) || { total: 0, count: 0 };
      const total = Math.round(bucket.total * 100) / 100;
      return {
        name: category.name,
        code: category.code,
        color: category.color || PRIMARY,
        total,
        count: bucket.count,
        share: grand > 0 ? Math.round((total / grand) * 1000) / 10 : 0,
      };
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total);

  const byId = new Map(categories.map((row) => [String(row._id), row]));
  return {
    month: bounds.ym,
    monthLabel: monthLabel(bounds.ym),
    owner: owner.key,
    ownerName: owner.name,
    total: Math.round(grand * 100) / 100,
    count: expenses.length,
    categories: rows,
    expenses: expenses.map((expense) => {
      const category = byId.get(String(expense.categoryId));
      return {
        note: expense.note || category?.name || "",
        categoryName: category?.name || "",
        amount: expense.amount,
        spentAt: expense.spentAt,
      };
    }),
  };
}

function ensureRoom(doc, y, needed) {
  if (y + needed < doc.page.height - 48) return y;
  doc.addPage();
  return 48;
}

export function renderFolioReportPdf(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 36,
      info: { Title: `Folio ${report.ownerName || ""} ${report.monthLabel}`, Author: "Folio" },
    });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const width = doc.page.width;
    doc.rect(0, 0, width, 108).fill(PRIMARY);
    doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(32).text("Folio", 36, 22);
    doc.font("Helvetica-Bold").fontSize(22).text(report.ownerName || "", 280, 28, {
      width: width - 316,
      align: "right",
    });
    doc.font("Helvetica").fontSize(12).text("Personal ledger", 36, 64);
    doc.font("Helvetica-Bold").fontSize(12).text(report.monthLabel, 280, 60, {
      width: width - 316,
      align: "right",
    });
    doc.font("Helvetica").fontSize(11).fillColor("#FFEAE5").text(`${report.count} expenses`, 280, 78, {
      width: width - 316,
      align: "right",
    });

    let y = 128;
    doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(10).text("TOTAL SPEND", 36, y);
    y += 16;
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(28).text(rupees(report.total), 36, y);
    y += 48;

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(14).text("Category breakdown", 36, y);
    y += 24;
    const barMax = 250;
    const largest = report.categories[0]?.total || 1;
    if (!report.categories.length) {
      doc.fillColor(MUTED).font("Helvetica").fontSize(11).text("No expenses this month.", 36, y);
      y += 24;
    }
    for (const row of report.categories) {
      y = ensureRoom(doc, y, 36);
      doc.fillColor(INK).font("Helvetica-Bold").fontSize(11).text(row.name, 36, y, { continued: false });
      doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(row.code, 160, y);
      doc.font("Helvetica-Bold").fillColor(INK).text(rupees(row.total), 360, y, { width: 120, align: "right" });
      doc.font("Helvetica").fillColor(MUTED).text(`${row.share}%`, 490, y, { width: 60, align: "right" });
      y += 16;
      doc.roundedRect(36, y, barMax, 10, 3).fill("#EDE6DC");
      const bar = Math.max(4, (row.total / largest) * barMax);
      doc.roundedRect(36, y, bar, 10, 3).fill(row.color || PRIMARY);
      y += 22;
    }

    y = ensureRoom(doc, y + 8, 40);
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(14).text("Expenses", 36, y);
    y += 22;
    const drawHeader = () => {
      doc.rect(36, y, width - 72, 22).fill(CREAM);
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(9);
      doc.text("DATE", 44, y + 6, { width: 130 });
      doc.text("NOTE", 180, y + 6, { width: 160 });
      doc.text("CATEGORY", 340, y + 6, { width: 100 });
      doc.text("AMOUNT", 450, y + 6, { width: 90, align: "right" });
      y += 26;
    };
    drawHeader();

    report.expenses.forEach((expense, index) => {
      if (y > doc.page.height - 56) {
        doc.addPage();
        y = 48;
        drawHeader();
      }
      if (index % 2 === 0) doc.rect(36, y - 4, width - 72, 20).fill("#FFFCF8");
      doc.fillColor(INK).font("Helvetica").fontSize(10);
      doc.text(whenLabel(expense.spentAt), 44, y, { width: 130 });
      doc.text(expense.note || "—", 180, y, { width: 155, ellipsis: true });
      doc.text(expense.categoryName, 340, y, { width: 100, ellipsis: true });
      doc.font("Helvetica-Bold").text(rupees(expense.amount), 450, y, { width: 90, align: "right" });
      y += 20;
      doc.moveTo(36, y - 4).lineTo(width - 36, y - 4).strokeColor(LINE).lineWidth(0.4).stroke();
    });

    doc.end();
  });
}
