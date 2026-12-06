/**
 * WhatsApp text for the Folio expense ledger.
 * `create cat Petrol P` opens a category. `P 400 note` logs an expense.
 */

const CATEGORY_COLORS = ["#94341A", "#2D6953", "#005D69", "#D97736", "#B44B2F", "#8A7870"];
const CREATE_RE = /^(?:create\s+)?cat(?:egory)?\s+(.+)$/i;
const BARE_CAT_RE = /^(?:create\s+)?cat(?:egory)?$/i;
const ZERO_EXPENSE_RE = /^([A-Za-z]{1,12})\s+0(?:[.,]0{1,2})?(?:\s+(.+))?$/;
const LIST_RE = /^(?:all|cats|list(?:\s+cat(?:egories|egory|s)?)?)$/i;
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const EXPENSE_RE = /^([A-Za-z]{1,12})\s+(\d{1,9}(?:[.,]\d{1,2})?)(?:\s+(.+))?$/;
const AMOUNT_RE = /^(\d{1,9}(?:[.,]\d{1,2})?)$/;
const CHOICE_RE = /^(\d{1,2})$/;

function parseAmountToken(raw) {
  const amount = Number(String(raw || "").replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount * 100) / 100;
}

export function parseListCategories(text) {
  return LIST_RE.test(String(text || "").trim());
}

export function parseReport(text) {
  const match = String(text || "").trim().match(/^(report|pdf)(?:\s+(.*))?$/i);
  if (!match) return null;
  let pdf = /^pdf$/i.test(match[1]);
  let rest = String(match[2] || "").trim();
  if (/^pdf(?:\s+|$)/i.test(rest)) {
    pdf = true;
    rest = rest.replace(/^pdf\s*/i, "").trim();
  }
  if (!rest) return { pdf, month: "" };
  if (/^\d{4}-\d{2}$/.test(rest)) return { pdf, month: rest };
  const index = MONTHS.findIndex((name) => name.startsWith(rest.toLowerCase()));
  if (index >= 0) return { pdf, monthIndex: index };
  return { pdf, month: "" };
}

export function parseBareCategory(text) {
  return BARE_CAT_RE.test(String(text || "").trim());
}

export function parseZeroExpense(text) {
  const match = String(text || "").trim().match(ZERO_EXPENSE_RE);
  if (!match) return null;
  return { token: match[1], note: String(match[2] || "").trim() };
}

export function parseCreateCategory(text) {
  const match = String(text || "").trim().match(CREATE_RE);
  if (!match) return null;
  const rest = match[1].trim().replace(/\s+/g, " ");
  if (!rest) return null;
  const parts = rest.split(" ");
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (/^[A-Za-z]{1,4}$/.test(last)) {
      const name = parts.slice(0, -1).join(" ").trim();
      if (name) return { name, code: last.toUpperCase() };
    }
  }
  return { name: rest, code: "" };
}

export function categoryColorAt(index) {
  const n = Number(index) || 0;
  return CATEGORY_COLORS[Math.abs(n) % CATEGORY_COLORS.length];
}

export function defaultCodeFromName(name) {
  const letter = String(name || "").match(/[A-Za-z]/);
  return letter ? letter[0].toUpperCase() : "";
}

export function parseExpenseLine(text) {
  const match = String(text || "").trim().match(EXPENSE_RE);
  if (!match) return null;
  const amount = parseAmountToken(match[2]);
  if (amount == null) return null;
  return { token: match[1], amount, note: String(match[3] || "").trim() };
}

export function parseAmountOnly(text) {
  const match = String(text || "").trim().match(AMOUNT_RE);
  if (!match) return null;
  return parseAmountToken(match[1]);
}

export function parseChoiceIndex(text) {
  const match = String(text || "").trim().match(CHOICE_RE);
  if (!match) return null;
  const index = Number(match[1]);
  return index >= 1 ? index : null;
}

/** Exact short code wins. Otherwise code or name prefix. */
export function matchCategories(token, categories) {
  const needle = String(token || "").trim().toUpperCase();
  if (!needle) return [];
  const list = Array.isArray(categories) ? categories : [];
  const exact = list.filter((row) => String(row.code || "").toUpperCase() === needle);
  if (exact.length) return exact;
  return list.filter((row) => {
    const code = String(row.code || "").toUpperCase();
    const name = String(row.name || "").toUpperCase();
    return code.startsWith(needle) || name.startsWith(needle);
  });
}
