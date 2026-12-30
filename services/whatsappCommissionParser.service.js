/**
 * Admin WhatsApp commission command.
 * `commission` lists dealers. `commission gurukrupa` opens one dealer.
 */
import { similarity } from "./bookingWhatsappOrderParser.service.js";

export const COMMISSION_MATCH_THRESHOLD = 0.8;
export const COMMISSION_SHEET_START = "2026-10-01";

const COMMAND_RE = /^(commission|commision|commisoin|commisson|commisionn)\b(?:\s+(.+))?$/i;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function parseCommissionCommand(text) {
  const match = String(text || "").trim().match(COMMAND_RE);
  if (!match) return null;
  return { name: String(match[2] || "").trim() };
}

export function parseCommissionChoice(text) {
  const value = String(text || "").trim().toLowerCase();
  if (value === "1" || value === "yes") return 1;
  if (value === "2" || value === "no") return 2;
  return null;
}

export function parseCommissionListPick(text) {
  const match = String(text || "").trim().match(/^(\d{1,2})$/);
  if (!match) return null;
  const index = Number(match[1]);
  return index >= 1 ? index : null;
}

function scorePerson(query, name) {
  const qTokens = String(query || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const nTokens = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!qTokens.length || !nTokens.length) return 0;
  const first = similarity(qTokens[0], nTokens[0]);
  if (qTokens.length === 1) return first;
  const last = similarity(qTokens[qTokens.length - 1], nTokens[nTokens.length - 1]);
  return first * 0.45 + last * 0.55;
}

/** Best of the booking-order name score, the full dealer name, and any name word. */
export function scoreDealerName(query, name) {
  const tokens = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const tokenScore = tokens.reduce((best, token) => Math.max(best, similarity(query, token)), 0);
  return Math.max(scorePerson(query, name), similarity(query, name), tokenScore);
}

export function matchDealerName(query, dealers) {
  const name = String(query || "").trim();
  if (!name) return { dealer: null, choices: [], closest: [], needsChoice: false };
  const ranked = (Array.isArray(dealers) ? dealers : [])
    .map((dealer) => ({
      id: String(dealer.id || dealer._id || ""),
      name: dealer.name || "",
      score: scoreDealerName(name, dealer.name),
    }))
    .filter((dealer) => dealer.id && dealer.name)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const hits = ranked.filter((dealer) => dealer.score >= COMMISSION_MATCH_THRESHOLD);
  if (hits.length === 1) {
    return { dealer: hits[0], choices: [], closest: [], needsChoice: false };
  }
  if (hits.length > 1) {
    return { dealer: null, choices: hits.slice(0, 6), closest: [], needsChoice: true };
  }
  return {
    dealer: null,
    choices: [],
    closest: ranked.filter((dealer) => dealer.score > 0).slice(0, 4),
    needsChoice: false,
  };
}

export function istTodayYmd(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function commissionPeriod(now = new Date()) {
  return { startDate: COMMISSION_SHEET_START, endDate: istTodayYmd(now) };
}

/** `2026-10-01` → `1-Oct-2026`, `2026-12-06` → `6-Dec-2026`. */
export function formatCommissionDay(ymd) {
  const match = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "";
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return "";
  return `${Number(match[3])}-${month}-${match[1]}`;
}

export function formatCommissionRange(startDate, endDate) {
  return `${formatCommissionDay(startDate)} to ${formatCommissionDay(endDate)}`;
}

export function formatInr(amount) {
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  const digits = Number.isInteger(value) ? 0 : 2;
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCommissionSummary({ dealerName, startDate, endDate, expected, actual }) {
  return [
    dealerName || "Dealer",
    formatCommissionRange(startDate, endDate),
    "----------",
    `Expected ${formatInr(expected)}`,
    `Actual ${formatInr(actual)}`,
    "----------",
    "Need detailed?",
    "1 Yes",
    "2 No",
  ].join("\n");
}

export function formatCommissionDetail({
  dealerName,
  startDate,
  endDate,
  expected,
  actual,
  orders,
  balance,
}) {
  return [
    `*${dealerName || "Dealer"}*`,
    formatCommissionRange(startDate, endDate),
    "----",
    `*Expected* ${formatInr(expected)}`,
    `*Actual* ${formatInr(actual)}`,
    `*Orders dispatched* ${Number(orders) || 0}`,
    `*Total balance* ${formatInr(balance)}`,
    "----",
    "Need PDF?",
    "1 Yes",
    "2 No",
  ].join("\n");
}

export function formatCommissionDealerList({ startDate, endDate, dealers }) {
  return formatCommissionDealerListChunks({ startDate, endDate, dealers }).join("\n");
}

/** Keep each WhatsApp message short enough that the numbered list is not cut off. */
export function formatCommissionDealerListChunks({ startDate, endDate, dealers, chunkSize = 8 }) {
  const list = Array.isArray(dealers) ? dealers : [];
  const size = Math.max(1, Number(chunkSize) || 8);
  const chunks = [];
  for (let start = 0; start < list.length; start += size) {
    const lines = [];
    if (start === 0) {
      lines.push(`Commission ${formatCommissionRange(startDate, endDate)}`, "----------");
    }
    list.slice(start, start + size).forEach((dealer, offset) => {
      lines.push(`${start + offset + 1}) ${dealer.name}`);
      lines.push(`   Expected ${formatInr(dealer.expectedCommission)}  Actual ${formatInr(dealer.actualCommission)}`);
    });
    if (start + size >= list.length) {
      lines.push("----------", "Reply with the number or name");
    }
    chunks.push(lines.join("\n"));
  }
  return chunks;
}

export function formatDealerChoices(dealers, prompt = "Which dealer?") {
  const lines = [prompt];
  (dealers || []).forEach((dealer, index) => {
    lines.push(`${index + 1}) ${dealer.name}`);
  });
  lines.push("Reply with the number");
  return lines.join("\n");
}

export function formatNoDealerMatch(query, closest) {
  if (!closest?.length) return `No dealer matched ${query}.`;
  return [`No dealer matched ${query}.`, "Closest names:", ...closest.map((dealer) => dealer.name)].join("\n");
}
