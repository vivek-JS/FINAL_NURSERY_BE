/**
 * Parser for hardening daily WhatsApp stats:
 *   आज आलेले शेतकरी -5
 *   यूट्यूब सब्सक्रिप्शन-3
 *   फेसबुक-
 *   इंस्टा-1
 *
 * Also accepts the older "किती शेतकरी आज आले -7" wording.
 */

import { devanagariToAsciiDigits } from "../utility/devanagariNumerals.js";

const FARMER_RE =
  /(?:आज\s*)?आलेले\s*शेतकरी|किती\s*शेतकरी(?:\s*आज)?(?:\s*आले)?|शेतकरी\s*आज\s*आले|farmers?\s*(?:arrived|came|today)|aalele\s*shetkari/i;
const YOUTUBE_RE = /यूट्यूब|youtube|सब्सक्रिप्शन|subscription/i;
const FACEBOOK_RE = /फेसबुक|facebook|\bfb\b/i;
const INSTA_RE = /इंस्टाग्राम|instagram|इंस्टा|\binsta\b/i;

const KEYS = ["farmersArrived", "youtube", "facebook", "insta"];

function cleanLine(line) {
  return String(line || "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyLine(line) {
  const text = cleanLine(line);
  if (!text) return "";
  if (FARMER_RE.test(text)) return "farmersArrived";
  if (YOUTUBE_RE.test(text)) return "youtube";
  if (FACEBOOK_RE.test(text)) return "facebook";
  if (INSTA_RE.test(text)) return "insta";
  return "";
}

/** Number at the end of the line, or null when the label is present but blank. */
export function parseHardeningDailyStatsValue(line) {
  const ascii = String(devanagariToAsciiDigits(cleanLine(line)) || "");
  const match = ascii.match(/(\d+)\s*$/);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parseHardeningDailyStatsMessage(text) {
  const raw = String(text || "").trim();
  const values = {
    farmersArrived: null,
    youtube: null,
    facebook: null,
    insta: null,
  };
  const found = {
    farmersArrived: false,
    youtube: false,
    facebook: false,
    insta: false,
  };

  for (const line of raw.split(/\r?\n/)) {
    const key = classifyLine(line);
    if (!key) continue;
    found[key] = true;
    values[key] = parseHardeningDailyStatsValue(line);
  }

  // Same-line paste: "आज आलेले शेतकरी -5 यूट्यूब सब्सक्रिप्शन-3 फेसबुक- इंस्टा-1"
  if (KEYS.filter((key) => found[key]).length < 2) {
    const flat = cleanLine(raw.replace(/\r?\n/g, " "));
    const chunks = [
      ["farmersArrived", /((?:आज\s*)?आलेले\s*शेतकरी|किती\s*शेतकरी(?:\s*आज)?(?:\s*आले)?|शेतकरी\s*आज\s*आले)[^यफेइंa-z]*/i],
      ["youtube", /(यूट्यूब(?:\s*सब्सक्रिप्शन)?|youtube(?:\s*subscription)?)[^फेइंa-z]*/i],
      ["facebook", /(फेसबुक|facebook|\bfb\b)[^इंa-z]*/i],
      ["insta", /(इंस्टाग्राम|instagram|इंस्टा|\binsta\b).*$/i],
    ];
    for (const [key, re] of chunks) {
      const hit = flat.match(re);
      if (!hit) continue;
      found[key] = true;
      values[key] = parseHardeningDailyStatsValue(hit[0]);
    }
  }

  const labels = KEYS.filter((key) => found[key]);
  return {
    ...values,
    found,
    labels,
    matched: labels.length,
  };
}

export function looksLikeHardeningDailyStatsMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 12 || raw.length > 600) return false;
  const parsed = parseHardeningDailyStatsMessage(raw);
  if (parsed.matched < 2) return false;
  const social = parsed.found.youtube || parsed.found.facebook || parsed.found.insta;
  return Boolean(social);
}

/** Hardening campus WhatsApp groups (daily stats + load). */
export function isHardeningGroupSubject(subject = "") {
  return /hardening|हार्डनिंग/i.test(String(subject || ""));
}

export function emptyHardeningDailyStats(reportDate = "") {
  return {
    reportDate,
    farmersArrived: null,
    youtube: null,
    facebook: null,
    insta: null,
    rawMessage: "",
    posted: false,
    updatedAt: null,
  };
}
