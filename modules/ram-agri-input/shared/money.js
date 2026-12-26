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

/** @param {import("mongoose").Types.Decimal128|string|number} a @param {import("mongoose").Types.Decimal128|string|number} b */
export function decAdd(a, b) {
  const x = parseFloat(toDecimalString(a));
  const y = parseFloat(toDecimalString(b));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return toDecimal128("0");
  return toDecimal128(String(Math.round((x + y) * 100) / 100));
}

/** @param {import("mongoose").Types.Decimal128|string|number} a @param {import("mongoose").Types.Decimal128|string|number} b */
export function decMul(a, b) {
  const x = parseFloat(toDecimalString(a));
  const y = parseFloat(toDecimalString(b));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return toDecimal128("0");
  return toDecimal128(String(Math.round(x * y * 100) / 100));
}

/** @param {import("mongoose").Types.Decimal128|string|number} v */
export function decToNumber(v) {
  const n = parseFloat(toDecimalString(v));
  return Number.isFinite(n) ? n : 0;
}

/** Format INR for replies (no float math on stored values). */
export function formatInr(v) {
  const n = decToNumber(v);
  return n.toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
}