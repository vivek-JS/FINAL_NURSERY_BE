import FolioExpense from "../models/folioExpense.model.js";
import FolioExpenseCategory from "../models/folioExpenseCategory.model.js";

const CATEGORIES = [
  { importKey: "monefy-house", name: "House", code: "H", color: "#94341A" },
  { importKey: "monefy-food", name: "Food", code: "F", color: "#2D6953" },
  { importKey: "monefy-bills", name: "Bills", code: "B", color: "#005D69" },
  { importKey: "monefy-communications", name: "Communications", code: "CM", color: "#D97736" },
  { importKey: "monefy-cab", name: "Cab", code: "C", color: "#B44B2F" },
  { importKey: "monefy-petrol", name: "Petrol", code: "P", color: "#8A7870" },
];

/** December 2026 Monefy rows. Blinkit is ₹750 so Food totals ₹1,620 and the month is ₹39,520. */
const EXPENSES = [
  { importKey: "monefy-rent", code: "H", amount: 34000, note: "Rent", day: "2026-12-01" },
  { importKey: "monefy-blinkit", code: "F", amount: 750, note: "Blinkit ghee and all", day: "2026-12-04" },
  { importKey: "monefy-dmart", code: "F", amount: 400, note: "Dmart", day: "2026-12-03" },
  { importKey: "monefy-zepto", code: "F", amount: 350, note: "Chaitu zepto", day: "2026-12-02" },
  { importKey: "monefy-paneer", code: "F", amount: 120, note: "Paneer", day: "2026-12-01" },
  { importKey: "monefy-bills", code: "B", amount: 1250, note: "", day: "2026-12-01" },
  { importKey: "monefy-airtel", code: "CM", amount: 1200, note: "Airtel", day: "2026-12-01" },
  { importKey: "monefy-cab", code: "C", amount: 1200, note: "Travelling operation", day: "2026-12-03" },
  { importKey: "monefy-petrol", code: "P", amount: 250, note: "Shrutinpetrol", day: "2026-12-01" },
];

let pending = null;

function noonIst(day) {
  return new Date(`${day}T12:00:00+05:30`);
}

async function runSeed() {
  const byCode = new Map();
  for (const row of CATEGORIES) {
    const nameKey = row.name.toLowerCase();
    let doc = await FolioExpenseCategory.findOne({
      $or: [{ importKey: row.importKey }, { nameKey }, { code: row.code }],
    });
    if (!doc) {
      doc = await FolioExpenseCategory.create({
        name: row.name,
        nameKey,
        code: row.code,
        color: row.color,
        importKey: row.importKey,
        active: true,
      });
    }
    byCode.set(row.code, doc);
  }

  for (const row of EXPENSES) {
    const exists = await FolioExpense.exists({ importKey: row.importKey });
    if (exists) continue;
    const category = byCode.get(row.code);
    if (!category) continue;
    await FolioExpense.create({
      categoryId: category._id,
      amount: row.amount,
      note: row.note,
      spentAt: noonIst(row.day),
      source: "import",
      importKey: row.importKey,
    });
  }
}

export function ensureFolioExpenseSeed() {
  if (!pending) {
    pending = runSeed().catch((err) => {
      pending = null;
      throw err;
    });
  }
  return pending;
}
