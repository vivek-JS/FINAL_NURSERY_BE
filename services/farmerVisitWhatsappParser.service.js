/**
 * Parse WhatsApp farmer-visit captions.
 *
 * Simple:
 *   "संतोष कोळी तोरखेडा" → farmer + village
 *   "Santosh Koli, Torkheda"
 *   "संतोष कोळी & जितेंद्र कोळी तोरखेडा" → two farmers, one village
 *
 * Place + people:
 *   "Padsthal, ( Indapur)\nMahesh Kolekar & Dealer Prakash Madakar"
 */

/** Slip / booking-bot lines — not a farmer meet caption. */
const HARD_ORDERISH =
  /\b(order|ऑर्डर|crate|क्रेट|tid\b|dispatch|सोईंग|sowing|RB_?\d|CB_?\d|SB_?\d|लेडीज|gents|ladies)\b/i;

/** Boss pep-talk / morning sheet / planning chatter — not a farmer meet. */
const CHAT_NOISE =
  /commitment\s*sheet|good\s*morning|welcome[\s,.]|planning|personal\s*(ला|la)?\s*message|message\s*टाका|पूर्ण\s*ताकद|बुकिंग\s*चालू|अव्वल\s*अस|हीच\s*वेळ|गजाननजी|शिल्लक|रिफंड|order\s*id|best\s*plot|kunacha|कोणाचा|कोणाची/i;

/** Short group acks — never a farmer visit. */
const ACK_ONLY =
  /^(ओ\s*के|ok|okay|सरजी|sirji|sir)([\s,.]*(ओ\s*के|ok|okay|सरजी|sirji|sir))*$/i;

/** Real field-meet cue in caption (photo optional). Avoid \\b — weak on Devanagari. */
const VISIT_CUE = /(?:^|[\s,.-])(भेट|bhet|vijit|visit|meet|plot)(?:$|[\s,.-])/i;

export function normalizeVisitToken(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N}\s.&()'/-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeUniquePart(value) {
  return normalizeVisitToken(value).toLowerCase().replace(/\s+/g, " ");
}

export function isChatNoiseFarmerCaption(text = "") {
  const raw = String(text || "").trim();
  if (!raw) return true;
  const flat = raw.replace(/\s+/g, " ").trim();
  if (CHAT_NOISE.test(raw) || CHAT_NOISE.test(flat)) return true;
  if (ACK_ONLY.test(flat)) return true;
  // Long motivational / multi-sentence chat.
  if (raw.length > 120 && !VISIT_CUE.test(raw)) return true;
  if ((raw.match(/[.!?।]/g) || []).length >= 2 && !VISIT_CUE.test(raw)) return true;
  return false;
}

/**
 * Countable field visit for dashboard / inbound.
 * Almost always a photo caption; plain text only if short name/village or “… भेट”.
 */
export function isCountableFarmerVisit(visitOrText, { hasMedia = false } = {}) {
  const isObj = visitOrText && typeof visitOrText === "object";
  const text = String(
    isObj
      ? visitOrText.rawMessage ||
          visitOrText.caption ||
          [visitOrText.farmerName, visitOrText.villageName].filter(Boolean).join(" ")
      : visitOrText || ""
  ).trim();
  const photo = isObj ? Boolean(visitOrText.hasPhoto) : Boolean(hasMedia);
  if (!text) return false;
  if (/[?？]\s*$/.test(text)) return false;
  if (isChatNoiseFarmerCaption(text)) return false;
  if (HARD_ORDERISH.test(text) && !VISIT_CUE.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  if (photo) return text.length <= 280;
  if (VISIT_CUE.test(text)) return text.length <= 160 && words.length <= 16;
  // No photo and no “भेट” → only very short name / village captions.
  return text.length <= 70 && words.length <= 6;
}

export function looksLikeFarmerVisitCaption(text, { hasMedia = false } = {}) {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (raw.length < 3 || raw.length > 280) return false;
  if (HARD_ORDERISH.test(raw) && !VISIT_CUE.test(raw)) return false;
  if (isChatNoiseFarmerCaption(raw)) return false;
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  const digitRatio = (raw.replace(/\D/g, "").length || 0) / Math.max(raw.length, 1);
  if (digitRatio > 0.35) return false;
  return isCountableFarmerVisit(raw, { hasMedia });
}

function stripDealerPrefix(name) {
  return String(name || "")
    .replace(/^\s*dealer\s+/i, "")
    .replace(/^\s*डीलर\s+/i, "")
    .trim();
}

function parsePeopleLine(line) {
  const parts = String(line || "")
    .split(/\s*&\s*|\s+and\s+|\/|,(?=\s*[A-Za-z\u0900-\u097F])/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const farmers = [];
  let dealerName = "";
  for (const part of parts) {
    if (/^\s*dealer\b/i.test(part) || /^\s*डीलर\b/i.test(part)) {
      dealerName = stripDealerPrefix(part);
    } else {
      farmers.push(part);
    }
  }
  return { farmers, dealerName, farmerName: farmers[0] || "" };
}

function parsePlaceLine(line) {
  const text = String(line || "").trim();
  const m = text.match(/^(.+?)\s*,\s*\(\s*(.+?)\s*\)\s*$/);
  if (m) {
    return { villageName: m[1].trim(), talukaName: m[2].trim() };
  }
  return { villageName: text.replace(/,$/, "").trim(), talukaName: "" };
}

function stripVisitCueToken(text) {
  return String(text || "")
    .replace(/\s*[-–—,.]?\s*(भेट|bhet|vijit|visit|meet)\s*$/i, "")
    .replace(/^\s*(भेट|bhet|vijit|visit|meet)\s+/i, "")
    .trim();
}

function splitNameVillageTokens(text) {
  let cleaned = normalizeVisitToken(text).replace(/\n+/g, " ");
  const hadVisitCue = VISIT_CUE.test(cleaned);
  cleaned = stripVisitCueToken(cleaned);
  // "Name - Village" / "Name – Village"
  const dash = cleaned.match(/^(.+?)\s*[-–—]\s+(.+)$/);
  if (dash) {
    return { farmerName: dash[1].trim(), villageName: dash[2].trim() };
  }
  // "Name, Village"
  const comma = cleaned.match(/^(.+?)\s*,\s+(.+)$/);
  if (comma && !/\(/.test(cleaned)) {
    return { farmerName: comma[1].trim(), villageName: comma[2].trim() };
  }
  // "Name at Village" / "Name @ Village"
  const at = cleaned.match(/^(.+?)\s+(?:at|@|गाव)\s+(.+)$/i);
  if (at) {
    return { farmerName: at[1].trim(), villageName: at[2].trim() };
  }
  // "वावलडा येथे … भेट" place-first lines — keep whole as farmer/place caption.
  if (hadVisitCue && /\bयेथे\b|\byethe\b/i.test(cleaned)) {
    return { farmerName: cleaned, villageName: "" };
  }
  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length < 2) {
    return { farmerName: cleaned, villageName: "" };
  }
  // "Vivek Chaudhari भेट" → farmer only (cue already stripped).
  if (hadVisitCue && tokens.length <= 4) {
    return { farmerName: tokens.join(" "), villageName: "" };
  }
  return {
    farmerName: tokens.slice(0, -1).join(" "),
    villageName: tokens[tokens.length - 1],
  };
}

/**
 * "A & B Village" → two farmers, shared village (last token).
 */
function parseMultiNameVillage(text) {
  const cleaned = normalizeVisitToken(text).replace(/\n+/g, " ");
  if (!/&|\band\b/i.test(cleaned)) return null;
  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length < 3) return null;
  const villageName = tokens[tokens.length - 1];
  const peoplePart = tokens.slice(0, -1).join(" ");
  const { farmers, dealerName } = parsePeopleLine(peoplePart);
  if (!farmers.length) return null;
  return farmers.map((farmerName, index) => ({
    ok: true,
    farmerName,
    villageName,
    talukaName: "",
    dealerName: index === 0 ? dealerName : "",
    caption: text,
  }));
}

export function parseFarmerVisitCaption(text) {
  const entries = parseFarmerVisitCaptions(text);
  return entries[0] || { ok: false, farmerName: "", villageName: "", talukaName: "", dealerName: "", caption: String(text || "") };
}

/** One WhatsApp message can yield multiple unique farmer visits. */
export function parseFarmerVisitCaptions(text) {
  const raw = String(text || "").trim();
  const lines = raw
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  while (lines.length && /^today\s+farmer\s+visit/i.test(lines[0])) lines.shift();

  if (lines.length >= 2 && (/\(.*\)/.test(lines[0]) || /,/.test(lines[0])) && /&|dealer|and/i.test(lines.slice(1).join(" "))) {
    const place = parsePlaceLine(lines[0]);
    const people = parsePeopleLine(lines.slice(1).join(" "));
    const names = people.farmers.length ? people.farmers : people.dealerName ? [people.dealerName] : [];
    return names.map((farmerName, index) => ({
      ok: Boolean(farmerName),
      farmerName,
      villageName: place.villageName,
      talukaName: place.talukaName,
      dealerName: index === 0 ? people.dealerName : "",
      caption: raw,
    }));
  }

  if (lines.length === 1 && /&|dealer/i.test(lines[0]) && /,|\(/.test(lines[0])) {
    const m = lines[0].match(/^(.+?\)\s*)(.+)$/);
    if (m) {
      const place = parsePlaceLine(m[1].trim());
      const people = parsePeopleLine(m[2]);
      const names = people.farmers.length ? people.farmers : people.dealerName ? [people.dealerName] : [];
      return names.map((farmerName, index) => ({
        ok: Boolean(farmerName),
        farmerName,
        villageName: place.villageName,
        talukaName: place.talukaName,
        dealerName: index === 0 ? people.dealerName : "",
        caption: raw,
      }));
    }
  }

  const multi = parseMultiNameVillage(raw);
  if (multi?.length) return multi;

  const simple = splitNameVillageTokens(raw);
  return [
    {
      ok: Boolean(simple.farmerName),
      farmerName: simple.farmerName,
      villageName: simple.villageName || "",
      talukaName: "",
      dealerName: "",
      caption: raw,
    },
  ];
}

export function buildVisitUniqueKey({ visitDate, employeePhone10, farmerName, villageName }) {
  return [
    String(visitDate || "").trim(),
    String(employeePhone10 || "").replace(/\D/g, "").slice(-10),
    normalizeUniquePart(farmerName),
    normalizeUniquePart(villageName),
  ].join("|");
}
