/**
 * Komb WhatsApp inbound.
 * Komb is always papaya. No packets, no mortality.
 * Ready in 30 days unless the message sends another number.
 *
 * Short line (English or Marathi), variety then quantity, or quantity then variety:
 *   komb w46 5000
 *   komb w-46 5000 5
 *   komb 5000 taiwan
 *   कोंब 15noor 2000
 *   komb pandurang 1270 30
 *
 * Office slip (one block per variety):
 *   दिनांक –11/12/26
 *   कोंब निघाली - 1,270 Papaya W-46
 *   तयार दिवस - 30
 */

const DEVANAGARI_DIGITS = "०१२३४५६७८९";
const DEFAULT_READY_DAYS = 30;
const MAX_READY_DAYS = 365;

const KOMB_START_RE = /^(?:komb\b|कोंब|कोम्ब)(?=\s|$)/i;
const OFFICE_SLIP_RE = /कोंब\s*निघाली\s*[-–:—]\s*\d/;
const DATE_RE = /(?:दिनांक|दिनाक|date)\s*[:\-–—]?\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/i;

const VARIETY_PATTERNS = [
  { key: "w46", re: /\bw[\s-]?46\b/i },
  { key: "15noor", re: /\b15\s*-?\s*noor\b|१५\s*नूर|15\s*नूर/i },
  { key: "taiwan", re: /\btai\s*-?\s*wan\b|तायवान|तैवान|ताईवान/i },
  { key: "pandurang", re: /\bpandurang(?:a)?\b|पांडुरंग|पाण्डुरंग/i },
];

export function asciiDigits(text) {
  return String(text || "").replace(/[०-९]/g, (ch) => {
    const n = DEVANAGARI_DIGITS.indexOf(ch);
    return n >= 0 ? String(n) : ch;
  });
}

export function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function isPapayaName(name) {
  const key = varietyKey(name);
  return key === "papaya" || key === "पपई" || key.includes("papaya") || key.includes("पपई");
}

/** Papaya plant only. Prefer an exact variety name over GH Taiwan and similar. */
export function matchPapayaSubtype(plants, key) {
  const wanted = varietyKey(key);
  if (!wanted) return null;
  const papaya = (plants || []).find((plant) => isPapayaName(plant?.name));
  if (!papaya) return null;
  const ranked = (papaya.subtypes || [])
    .map((subtype) => {
      const name = varietyKey(subtype?.name);
      let score = 0;
      if (name === wanted) score = 3;
      else if (name.includes(wanted) && !name.startsWith("gh")) score = 2;
      else if (name.includes(wanted)) score = 1;
      return { subtype, score, len: name.length };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.len - b.len);
  const subtype = ranked[0]?.subtype;
  if (!subtype) return null;
  return { plant: papaya, subtype };
}

function findVariety(text) {
  const hits = [];
  for (const row of VARIETY_PATTERNS) {
    const match = String(text || "").match(row.re);
    if (!match) continue;
    hits.push({
      key: row.key,
      token: match[0],
      index: match.index,
      length: match[0].length,
    });
  }
  if (!hits.length) return null;
  if (hits.length > 1) return { error: "many" };
  return hits[0];
}

function parseSowDate(text) {
  const match = String(text || "").match(DATE_RE);
  if (!match) return { sowDate: null, invalid: false };
  const dd = Number(match[1]);
  const mm = Number(match[2]);
  let yyyy = Number(match[3]);
  if (yyyy < 100) yyyy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yyyy < 2020 || yyyy > 2100) {
    return { sowDate: null, invalid: true };
  }
  return {
    sowDate: `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
    invalid: false,
  };
}

function lineResult(raw, extra) {
  return { raw, sowDate: null, ...extra };
}

function parseQuantityBody(raw, body) {
  const variety = findVariety(body);
  if (!variety) return lineResult(raw, { error: "variety" });
  if (variety.error) return lineResult(raw, { error: "line" });
  const without =
    `${body.slice(0, variety.index)} ${body.slice(variety.index + variety.length)}`;
  const cleaned = without.replace(/\b(?:days?|दिवस|दिवसांनी)\b/gi, " ");
  const nums = [...cleaned.matchAll(/\d[\d,]*/g)].map((match) =>
    Number(String(match[0]).replace(/,/g, ""))
  );
  if (!nums.length || nums.some((n) => !Number.isFinite(n))) {
    return lineResult(raw, { error: "qty", varietyKey: variety.key, varietyToken: variety.token });
  }
  if (nums.length > 2) return lineResult(raw, { error: "line", varietyKey: variety.key });
  const plants = nums[0];
  const givenDays = nums.length === 2 ? nums[1] : null;
  if (!Number.isFinite(plants) || plants < 1) {
    return lineResult(raw, { error: "qty", varietyKey: variety.key, varietyToken: variety.token });
  }
  if (givenDays != null && (givenDays < 0 || givenDays > MAX_READY_DAYS)) {
    return lineResult(raw, {
      error: "days",
      varietyKey: variety.key,
      varietyToken: variety.token,
      plants,
      readyDays: givenDays,
    });
  }
  return lineResult(raw, {
    varietyKey: variety.key,
    varietyToken: variety.token,
    plants,
    readyDays: givenDays == null ? DEFAULT_READY_DAYS : givenDays,
    readyDaysGiven: givenDays != null,
  });
}

function parseShortLines(text) {
  const lines = asciiDigits(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const parsed = [];
  for (const line of lines) {
    const rest = line.replace(/^(?:komb\b|कोंब|कोम्ब)(?:\s+निघाली)?\s*[:\-–—]?\s*/i, "").trim();
    if (!rest) continue;
    parsed.push(parseQuantityBody(line, rest));
  }
  return parsed;
}

function parseOneSlip(block) {
  const raw = String(block || "").trim();
  if (!raw) return null;
  const date = parseSowDate(raw);
  const item = raw.match(/कोंब\s*निघाली\s*[-–:—]?\s*([\d,]+)\s*(.*)$/im);
  if (!item) return lineResult(raw, { error: "line" });
  const plants = Number(String(item[1]).replace(/,/g, ""));
  const tail = item[2] || "";
  const variety = findVariety(tail);
  const daysMatch = raw.match(/तयार\s*दिवस\s*[-–:—]?\s*(\d+)/i);
  const givenDays = daysMatch ? Number(daysMatch[1]) : null;
  if (date.invalid) return lineResult(raw, { error: "date" });
  if (!variety || variety.error) {
    return lineResult(raw, { error: variety?.error === "many" ? "line" : "variety", plants, sowDate: date.sowDate });
  }
  if (!Number.isFinite(plants) || plants < 1) {
    return lineResult(raw, { error: "qty", varietyKey: variety.key, sowDate: date.sowDate });
  }
  if (givenDays != null && (givenDays < 0 || givenDays > MAX_READY_DAYS)) {
    return lineResult(raw, { error: "days", varietyKey: variety.key, plants, readyDays: givenDays, sowDate: date.sowDate });
  }
  return {
    raw,
    sowDate: date.sowDate,
    varietyKey: variety.key,
    varietyToken: variety.token,
    plants,
    readyDays: givenDays == null ? DEFAULT_READY_DAYS : givenDays,
    readyDaysGiven: givenDays != null,
  };
}

function parseSlipBlocks(text) {
  const ascii = asciiDigits(text);
  const chunks = ascii.split(/\n\s*\n/);
  const blocks = [];
  for (const chunk of chunks) {
    const parts = chunk.split(/(?=दिनांक|दिनाक)/).map((part) => part.trim()).filter(Boolean);
    for (const part of parts) blocks.push(parseOneSlip(part));
  }
  return blocks.filter(Boolean);
}

export function looksLikeKombMessage(text) {
  const body = String(text || "").replace(/\u00a0/g, " ").trim();
  if (!body) return false;
  if (OFFICE_SLIP_RE.test(body)) return true;
  const first = body.split(/\r?\n/).find((line) => line.trim());
  return KOMB_START_RE.test(String(first || "").trim());
}

/**
 * @returns {null | { kind: "short" | "slip", lines: Array }}
 */
export function parseKombWhatsappMessage(text) {
  const body = String(text || "").replace(/\u00a0/g, " ").trim();
  if (!looksLikeKombMessage(body)) return null;
  if (OFFICE_SLIP_RE.test(body)) return { kind: "slip", lines: parseSlipBlocks(body) };
  return { kind: "short", lines: parseShortLines(body) };
}

/** Same office slip the komb form copies. Date is d/m/yy. */
export function formatKombOfficeSlip({ sowDate, plantName, subtypeName, plants, readyDays }) {
  const crop = [plantName, subtypeName].filter(Boolean).join(" ");
  const match = String(sowDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const date = match ? `${Number(match[3])}/${Number(match[2])}/${match[1].slice(-2)}` : "";
  const count = Math.max(0, Math.floor(Number(plants) || 0)).toLocaleString("en-IN");
  const days = Math.max(0, Math.floor(Number(readyDays) || 0));
  const lines = [`दिनांक –${date}`, `कोंब निघाली - ${count}${crop ? ` ${crop}` : ""}`];
  if (days > 0) lines.push(`तयार दिवस - ${days}`);
  return lines.join("\n");
}
