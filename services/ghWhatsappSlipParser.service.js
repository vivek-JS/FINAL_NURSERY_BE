/** Short GH unload lines: place, variety token, plants, optional mortality. */

const DEVANAGARI_DIGITS = "०१२३४५६७८९";

const SHEDS = [
  { keys: ["vishalgad", "vishal", "विशालगड", "विशाळगड"], name: "Vishalgad" },
  { keys: ["panhalgad", "panhal", "पन्हाळगड", "पन्हालगड"], name: "Panhalgad" },
  { keys: ["kondhana", "kondh", "कोंढाणा", "कोंढाना"], name: "Kondhana" },
  { keys: ["salher", "साळहेर", "सलहेर"], name: "Salher" },
];

export function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

export function asciiDigits(text) {
  return String(text || "").replace(/[०-९]/g, (ch) => {
    const n = DEVANAGARI_DIGITS.indexOf(ch);
    return n >= 0 ? String(n) : ch;
  });
}

function shedKey(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s._-]+/g, "");
}

/** English shed name used on sowing entries. Unknown text is kept as typed. */
export function canonicalShedName(raw) {
  const text = String(raw || "").trim();
  const key = shedKey(text);
  if (!key) return "";
  for (const shed of SHEDS) {
    if (shed.keys.some((item) => shedKey(item) === key)) return shed.name;
  }
  return text;
}

function cleanLine(line) {
  return asciiDigits(line)
    .replace(/[।.]+\s*$/g, "")
    .trim();
}

/** One sowing line, or an error object when the line is not empty and does not parse. */
export function parseGhLine(line) {
  const raw = String(line || "").trim();
  const clean = cleanLine(raw);
  if (!clean) return null;
  const match = clean.match(/^(.+?)\s+(\S+)\s+(\d+)(?:-(\d+))?\s*$/);
  if (!match) return { raw, error: "line" };
  const plants = Number(match[3]);
  const mortality = match[4] ? Number(match[4]) : 0;
  if (!Number.isFinite(plants) || plants < 1 || mortality > plants || plants - mortality < 1) {
    return { raw, error: "qty", plants, mortality };
  }
  return {
    raw,
    shed: match[1].trim(),
    shedName: canonicalShedName(match[1]),
    varietyToken: match[2],
    varietyKey: varietyKey(match[2]),
    plants,
    mortality,
    sellable: plants - mortality,
  };
}

function parsePick(text) {
  const clean = asciiDigits(text).trim();
  if (!/^\d+(?:\s*[, ]\s*\d+)*$/.test(clean)) return null;
  const numbers = clean
    .split(/[\s,]+/)
    .map((part) => Number(part))
    .filter((n) => Number.isInteger(n) && n > 0);
  return numbers.length ? numbers : null;
}

/**
 * `gh`, `gh ready`, `gh pending`, or a bare number pick.
 * Returns null when the message is not a GH slip.
 */
export function parseGhWhatsappMessage(text) {
  const body = String(text || "")
    .replace(/\u00a0/g, " ")
    .trim();
  if (!body) return null;
  if (/^gh$/i.test(body)) return { kind: "list", lines: [] };

  const ready = body.match(/^gh\s+ready\b/i);
  const pending = body.match(/^gh\s+pending\b/i);
  if (ready || pending) {
    const rest = body.slice((ready || pending)[0].length);
    const lines = rest
      .split(/\r?\n/)
      .map((line) => parseGhLine(line))
      .filter(Boolean);
    return { kind: ready ? "ready" : "pending", lines };
  }

  const numbers = parsePick(body);
  if (numbers) return { kind: "pick", numbers };
  return null;
}

function phoneDigits(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

/** Group allowlist, or a direct chat from an admin number. */
export function ghCommandAllowed({ chatJid, from, groupJids = [], adminPhones = [] }) {
  const ids = [chatJid, from].map((value) => String(value || "").trim()).filter(Boolean);
  const groups = groupJids.map((value) => String(value || "").trim()).filter(Boolean);
  if (ids.some((id) => groups.includes(id))) return true;
  if (String(chatJid || "").endsWith("@g.us")) return false;
  const allowed = new Set(adminPhones.map(phoneDigits).filter(Boolean));
  return ids.some((id) => {
    if (id.endsWith("@g.us")) return false;
    const phone = phoneDigits(id.split("@")[0]);
    return phone && allowed.has(phone);
  });
}
