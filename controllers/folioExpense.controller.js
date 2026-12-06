import { folioExpensesFor } from "../models/folioExpense.model.js";
import FolioExpenseCategory from "../models/folioExpenseCategory.model.js";
import { ensureFolioExpenseSeed } from "../services/folioExpenseSeed.service.js";
import { FOLIO_OWNERS, folioOwnerByKey } from "../services/folioExpenseOwners.js";
import { categoryColorAt, defaultCodeFromName } from "../services/folioExpenseParser.service.js";
import { loadFolioMonthReport, renderFolioReportPdf } from "../services/folioExpenseReport.service.js";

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
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function monthBounds(ym) {
  const match = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const start = new Date(`${ym}-01T00:00:00+05:30`);
  const end = new Date(`${shiftMonth(ym, 1)}-01T00:00:00+05:30`);
  const daysInMonth = new Date(year, month, 0).getDate();
  return { start, end, daysInMonth, year, month };
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

async function monthTotal(Expense, start, end) {
  const [row] = await Expense.aggregate([
    { $match: { spentAt: { $gte: start, $lt: end } } },
    { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
  ]);
  return { total: roundMoney(row?.total || 0), count: row?.count || 0 };
}

export async function downloadFolioReport(req, res) {
  try {
    await ensureFolioExpenseSeed();
    const owner = folioOwnerByKey(req.query.owner);
    const report = await loadFolioMonthReport(String(req.query.month || istYearMonth()), owner.key);
    if (!report) return res.status(400).json({ success: false, message: "Month must be YYYY-MM" });
    const pdf = await renderFolioReportPdf(report);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Folio-${report.ownerName}-${report.month}.pdf"`
    );
    return res.send(pdf);
  } catch (err) {
    console.error("[FolioExpense] report error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to build report" });
  }
}

export async function listFolioExpenses(req, res) {
  try {
    await ensureFolioExpenseSeed();
    const month = monthBounds(String(req.query.month || istYearMonth()));
    if (!month) return res.status(400).json({ success: false, message: "Month must be YYYY-MM" });
    const owner = folioOwnerByKey(req.query.owner);
    const Expense = folioExpensesFor(owner.key);
    const previousStart = new Date(
      `${shiftMonth(`${month.year}-${String(month.month).padStart(2, "0")}`, -1)}-01T00:00:00+05:30`
    );

    const [categories, expenses, current, previous] = await Promise.all([
      FolioExpenseCategory.find({ active: true }).sort({ name: 1 }).lean(),
      Expense.find({ spentAt: { $gte: month.start, $lt: month.end } })
        .sort({ spentAt: -1, createdAt: -1 })
        .lean(),
      monthTotal(Expense, month.start, month.end),
      monthTotal(Expense, previousStart, month.start),
    ]);

    const totals = new Map();
    for (const expense of expenses) {
      const key = String(expense.categoryId);
      const prev = totals.get(key) || { total: 0, count: 0 };
      prev.total += Number(expense.amount || 0);
      prev.count += 1;
      totals.set(key, prev);
    }

    const categoryRows = categories.map((category) => {
      const bucket = totals.get(String(category._id)) || { total: 0, count: 0 };
      const total = roundMoney(bucket.total);
      return {
        ...category,
        total,
        count: bucket.count,
        share: current.total > 0 ? Math.round((total / current.total) * 1000) / 10 : 0,
      };
    });
    categoryRows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

    const byId = new Map(categoryRows.map((row) => [String(row._id), row]));
    const expenseRows = expenses.map((expense) => {
      const category = byId.get(String(expense.categoryId));
      return {
        ...expense,
        categoryName: category?.name || "",
        categoryCode: category?.code || "",
        categoryColor: category?.color || "#94341A",
      };
    });

    const largest = categoryRows.reduce(
      (best, row) => (row.total > (best?.total || 0) ? row : best),
      null
    );
    const nowYm = istYearMonth();
    const selectedYm = `${month.year}-${String(month.month).padStart(2, "0")}`;
    let divisor = month.daysInMonth;
    if (selectedYm === nowYm) {
      const today = Number(
        new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric" }).format(new Date())
      );
      divisor = Math.max(1, Math.min(month.daysInMonth, today));
    }
    const changePct =
      previous.total > 0
        ? Math.round(((current.total - previous.total) / previous.total) * 1000) / 10
        : null;

    return res.status(200).json({
      success: true,
      owner: owner.key,
      ownerName: owner.name,
      owners: FOLIO_OWNERS.map(({ key, name }) => ({ key, name })),
      month: selectedYm,
      categories: categoryRows,
      expenses: expenseRows,
      summary: {
        total: current.total,
        count: current.count,
        previousTotal: previous.total,
        changePct,
        dailyAverage: roundMoney(current.total / divisor),
        largest: largest && largest.total > 0
          ? { name: largest.name, code: largest.code, total: largest.total, share: largest.share }
          : null,
      },
    });
  } catch (err) {
    console.error("[FolioExpense] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load expenses" });
  }
}

export async function createFolioCategory(req, res) {
  try {
    const name = String(req.body?.name || "").trim().replace(/\s+/g, " ");
    const requested = String(req.body?.code || "").trim();
    const code = (requested || defaultCodeFromName(name)).toUpperCase();
    if (!name) return res.status(400).json({ success: false, message: "Category name is required" });
    if (!/^[A-Z]{1,4}$/.test(code)) {
      return res.status(400).json({ success: false, message: "Short code must be 1 to 4 letters" });
    }
    const nameKey = name.toLowerCase();
    const [nameTaken, codeTaken] = await Promise.all([
      FolioExpenseCategory.findOne({ nameKey }),
      FolioExpenseCategory.findOne({ code }),
    ]);
    if (nameTaken) return res.status(409).json({ success: false, message: `${nameTaken.name} already exists` });
    if (codeTaken) {
      return res.status(409).json({ success: false, message: `${code} is already used by ${codeTaken.name}` });
    }
    const color = categoryColorAt(await FolioExpenseCategory.countDocuments());
    const category = await FolioExpenseCategory.create({ name, nameKey, code, color, active: true });
    return res.status(200).json({ success: true, category });
  } catch (err) {
    console.error("[FolioExpense] create category error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to create category" });
  }
}

export async function createFolioExpense(req, res) {
  try {
    const category = await FolioExpenseCategory.findById(req.body?.categoryId);
    if (!category || category.active === false) {
      return res.status(400).json({ success: false, message: "Pick a category" });
    }
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: "Amount must be greater than 0" });
    }
    const spentAt = req.body?.spentAt ? new Date(req.body.spentAt) : new Date();
    if (Number.isNaN(spentAt.getTime())) {
      return res.status(400).json({ success: false, message: "Date is not valid" });
    }
    const owner = folioOwnerByKey(req.body?.owner);
    const Expense = folioExpensesFor(owner.key);
    const expense = await Expense.create({
      categoryId: category._id,
      amount,
      note: String(req.body?.note || "").trim(),
      spentAt,
      source: "dashboard",
      senderPhone: owner.phone,
    });
    return res.status(200).json({ success: true, expense });
  } catch (err) {
    console.error("[FolioExpense] create expense error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to save expense" });
  }
}
