import mongoose from "mongoose";

const { Decimal128 } = mongoose.Types;

/** @param {string|number|null|undefined} v */
export function toDecimalString(v) {
  if (v == null || v === "") return "0";
  if (v && typeof v === "object" && v._bsontype === "Decimal128") return v.toString();
  const s = String(v).replace(/,/g, "").trim();
  if (!s || s === "-") return "0";
  return s;
}

/** @param {string|number} v */
export function toDecimal128(v) {
  return Decimal128.fromString(toDecimalString(v));
}

function toPaise(v) {
  let s = toDecimalString(v).trim();
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const [whole = "0", fracRaw = ""] = s.split(".");
  const frac = `${fracRaw}00`.slice(0, 2);
  const paise = BigInt(whole) * 100n + BigInt(frac);
  return neg ? -paise : paise;
}

function paiseToDecimal128(paise) {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const whole = abs / 100n;
  const frac = abs % 100n;
  return Decimal128.fromString(`${neg ? "-" : ""}${whole}.${String(frac).padStart(2, "0")}`);
}

export function decAdd(a, b) {
  return paiseToDecimal128(toPaise(a) + toPaise(b));
}

export function decMul(a, b) {
  return paiseToDecimal128((toPaise(a) * toPaise(b)) / 100n);
}

export function decToNumber(v) {
  return Number(toPaise(v)) / 100;
}

export function formatInr(v) {
  const n = decToNumber(v);
  return n.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
}

export function decCmp(a, b) {
  const pa = toPaise(a);
  const pb = toPaise(b);
  if (pa < pb) return -1;
  if (pa > pb) return 1;
  return 0;
}