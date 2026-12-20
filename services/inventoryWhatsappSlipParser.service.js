/**
 * Short inventory slips: seed order, purchase, sell, both returns, and stock.
 * A product line is "crop variety quantity", as in "tomato hybrid 1200".
 * Purchase and sell can add the rate: "tomato hybrid 100 450".
 */
import { devanagariToAsciiDigits } from "../utility/devanagariNumerals.js";
import { looseKey } from "./bookingWhatsappOrderParser.service.js";

const KIND_WORDS = [
  ["sell_return", ["विक्रीपरत", "sellreturn", "salesreturn"]],
  ["purchase_return", ["खरेदीपरत", "purchasereturn"]],
  ["seed", ["कृषीऑर्डर", "seedorder", "agriorder", "ramagri"]],
  ["purchase", ["खरेदी", "purchase"]],
  ["sell", ["विक्री", "sell"]],
  ["stock", ["स्टॉक", "stock", "stocks"]],
];

function clean(value) {
  return devanagariToAsciiDigits(String(value || ""))
    .replace(/\*/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function compact(value) {
  return clean(value)
    .toLowerCase()
    .replace(/[\s.:\-–=/]+/g, "");
}

export function inventorySlipKind(line) {
  const key = compact(line);
  if (!key) return "";
  for (const [kind, words] of KIND_WORDS) {
    if (words.includes(key)) return kind;
  }
  return "";
}

/** One trailing number is the quantity. Two trailing numbers are quantity, then rate. */
export function parseProductLine(line) {
  const text = clean(line).replace(/,/g, "");
  if (!text) return null;
  const priced = text.match(/^(.*\S)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
  const match = priced || text.match(/^(.*\S)\s+(\d+(?:\.\d+)?)$/);
  const words = (match ? match[1] : text).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const crop = words[0];
  const variety = words.slice(1).join(" ");
  const qty = match ? Number(match[2]) : null;
  const rate = priced ? Number(priced[3]) : null;
  return {
    crop,
    variety,
    qty: Number.isFinite(qty) ? qty : null,
    rate: Number.isFinite(rate) ? rate : null,
  };
}

function linesOf(raw) {
  return String(raw || "")
    .split(/\r?\n/)
    .map(clean)
    .filter(Boolean);
}

function isPhone(line) {
  const digits = clean(line).replace(/\D/g, "");
  return digits.length === 10 ? digits : "";
}

function splitPlace(line) {
  const words = clean(line).split(/\s+/).filter(Boolean);
  return {
    district: words[0] || "",
    taluka: words[1] || "",
    village: words.slice(2).join(" "),
  };
}

function productLines(rows) {
  const lines = [];
  const other = [];
  for (const row of rows) {
    const parsed = parseProductLine(row);
    if (parsed?.qty > 0 && parsed.crop) lines.push(parsed);
    else other.push(row);
  }
  return { lines, other };
}

/**
 * @returns {{
 *   ok: boolean,
 *   kind: string,
 *   mobile: string,
 *   name: string,
 *   district: string,
 *   taluka: string,
 *   village: string,
 *   party: string,
 *   lines: { crop: string, variety: string, qty: number | null }[],
 *   error: string,
 * }}
 */
export function parseInventorySlip(raw) {
  const empty = {
    ok: false,
    kind: "",
    mobile: "",
    name: "",
    district: "",
    taluka: "",
    village: "",
    party: "",
    lines: [],
    error: "",
  };
  const rows = linesOf(raw);
  if (!rows.length) return empty;
  let kind = inventorySlipKind(rows[0]);
  let body = rows.slice(1);
  if (kind === "stock") {
    const extra = clean(rows[0])
      .replace(/^(?:स्टॉक|stocks?)(?:\s*[:.\-]\s*|\s+)?/i, "")
      .trim();
    if (extra) body = [extra, ...body];
  }
  if (!kind) return empty;

  if (kind === "stock") {
    const query = parseProductLine(body[0] || "");
    if (!query?.crop) return { ...empty, kind, error: "crop" };
    return { ...empty, ok: true, kind, lines: [{ ...query, qty: null }] };
  }

  if (kind === "seed") {
    let mobile = "";
    const rest = [];
    for (const row of body) {
      const phone = isPhone(row);
      if (phone && !mobile) mobile = phone;
      else rest.push(row);
    }
    const { lines, other } = productLines(rest);
    const name = other[0] || "";
    const place = splitPlace(other[1] || "");
    let error = "";
    if (!mobile) error = "mobile";
    else if (!name) error = "name";
    else if (!place.district || !place.taluka || !place.village) error = "place";
    else if (!lines.length) error = "product";
    return {
      ...empty,
      ok: !error,
      kind,
      mobile,
      name,
      ...place,
      lines,
      error,
    };
  }

  const { lines, other } = productLines(body);
  const party = other[0] || "";
  let error = "";
  if (!party) error = "party";
  else if (!lines.length) error = "product";
  return { ...empty, ok: !error, kind, party, lines, error };
}

function stem(value) {
  return looseKey(value).replace(/[aeiou]/g, "");
}

/** Papya matches Papaya. A short fragment does not match a longer name. */
export function nameMatches(query, candidate) {
  const a = looseKey(query);
  const b = looseKey(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  const sa = stem(query);
  const sb = stem(candidate);
  if (sa && sa === sb) return true;
  if (sa.length >= 4 && sb.length >= 4 && (sa.includes(sb) || sb.includes(sa))) return true;
  return false;
}
