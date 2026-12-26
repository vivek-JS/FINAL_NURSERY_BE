import crypto from "crypto";
import { getRamAgriFieldEncryptionKey } from "./config.js";

const ALGO = "aes-256-gcm";
const IV_LEN = 12;

function keyBytes() {
  const raw = getRamAgriFieldEncryptionKey();
  if (!raw) {
    return crypto.createHash("sha256").update("ram-agri-input-dev-only").digest();
  }
  if (raw.length === 64 && /^[0-9a-f]+$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

/** @param {string} plaintext */
export function encryptAccountNumber(plaintext) {
  const text = String(plaintext || "").replace(/\s/g, "");
  if (!text) return { enc: "", last4: "", hash: "" };
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, keyBytes(), iv);
  const enc = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const blob = Buffer.concat([iv, tag, enc]).toString("base64");
  const hash = crypto.createHash("sha256").update(text).digest("hex");
  return { enc: blob, last4: text.slice(-4), hash };
}

/** @param {string} blob */
export function decryptAccountNumber(blob) {
  if (!blob) return "";
  const buf = Buffer.from(blob, "base64");
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + 16);
  const data = buf.subarray(IV_LEN + 16);
  const decipher = crypto.createDecipheriv(ALGO, keyBytes(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}