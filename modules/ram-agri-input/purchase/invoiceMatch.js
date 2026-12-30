/**
 * Close-match OCR names against Ram Agri catalog / parties.
 * Pure scoring — never writes stock or purchase orders.
 */
import { devanagariToAsciiDigits } from "../../../utility/devanagariNumerals.js";

const AUTO_SCORE = 0.86;
const CLOSE_SCORE = 0.68;
const UNIQUE_GAP = 0.08;

export function foldInvoiceText(value) {
  return String(devanagariToAsciiDigits(value) || "")
    .toLowerCase()
    .replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .replace(/[^a-z0-9\u0900-\u097f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(text) {
  return foldInvoiceText(text)
    .split(" ")
    .filter((w) => w.length > 1);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

export function invoiceNameScore(query, candidate) {
  const left = foldInvoiceText(query);
  const right = foldInvoiceText(candidate);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (right.includes(left) || left.includes(right)) {
    const shorter = Math.min(left.length, right.length);
    const longer = Math.max(left.length, right.length);
    return Math.max(0.86, shorter / longer);
  }
  const qWords = tokens(left);
  const cWords = new Set(tokens(right));
  let overlap = 0;
  if (qWords.length && cWords.size) {
    overlap = qWords.filter((w) => cWords.has(w)).length / qWords.length;
  }
  const dist = levenshtein(left, right);
  const lev = 1 - dist / Math.max(left.length, right.length);
  return Math.max(overlap * 0.92, lev);
}

/**
 * @param {string} query
 * @param {object[]} rows
 * @param {((row: object) => string)[]} labels
 * @param {{ limit?: number }} [opts]
 */
export function rankCatalogMatches(query, rows, labels, { limit = 5 } = {}) {
  const ranked = [];
  for (const row of rows || []) {
    let best = 0;
    let hit = "";
    for (const label of labels) {
      const text = String(typeof label === "function" ? label(row) : label || "");
      const score = invoiceNameScore(query, text);
      if (score > best) {
        best = score;
        hit = text;
      }
    }
    if (best > 0) ranked.push({ row, score: Math.round(best * 1000) / 1000, hit });
  }
  ranked.sort((a, b) => b.score - a.score || String(a.hit).localeCompare(String(b.hit)));
  return ranked.slice(0, limit);
}

export function rankRowsByTexts(query, rows, textsForRow, { limit = 5 } = {}) {
  return rankCatalogMatches(
    query,
    rows,
    [
      (row) => {
        const texts = textsForRow(row) || [];
        let best = "";
        let score = -1;
        for (const text of texts) {
          const s = invoiceNameScore(query, text);
          if (s > score) {
            score = s;
            best = text;
          }
        }
        return best;
      },
    ],
    { limit }
  );
}

/**
 * @param {{ row: object, score: number, hit: string }[]} ranked
 */
export function pickCloseMatch(ranked) {
  const best = ranked?.[0];
  if (!best) return { kind: "none", match: null, suggestions: [] };
  const second = ranked[1];
  const unique = !second || best.score - second.score >= UNIQUE_GAP;
  if (best.score >= AUTO_SCORE && unique) {
    return {
      kind: best.score >= 0.97 ? "exact" : "close",
      match: best,
      suggestions: ranked.slice(0, 5),
    };
  }
  if (best.score >= CLOSE_SCORE) {
    return {
      kind: unique ? "close" : "ambiguous",
      match: unique ? best : null,
      suggestions: ranked.slice(0, 5),
    };
  }
  return { kind: "none", match: null, suggestions: ranked.filter((r) => r.score >= 0.4).slice(0, 5) };
}

export function isoDateFromInvoice(value) {
  const text = String(devanagariToAsciiDigits(value) || "").trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!dmy) return "";
  let year = Number(dmy[3]);
  if (year < 100) year += 2000;
  return `${year}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
}

export function labelsForItem(row) {
  return [row?.name, row?.code, ...(Array.isArray(row?.aliases) ? row.aliases : [])].filter(Boolean);
}

export function labelsForParty(row) {
  return [row?.name, row?.firm, row?.code, ...(Array.isArray(row?.partyAliases) ? row.partyAliases : [])].filter(Boolean);
}
