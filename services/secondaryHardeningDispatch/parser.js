/**
 * Parser for hardening campus WhatsApp LOAD + RETURN messages.
 *
 * LOAD:
 *   LOAD
 *   TID: 3695
 *   पन्हाळागड मधून 1000 रोपे टरबूज प्रचंड 26/11
 *
 * RETURN:
 *   RETURN
 *   TID: 3695   (also चलन: / CHALLAN: → transportId)
 *   विशालगड मध्ये 120 रोपे पपई RB15 मिनीजम्बो वापस
 */

import { devanagariToAsciiDigits } from "../../utility/devanagariNumerals.js";
import { looksLikePrimarySlip } from "../primaryWhatsappSlipParser.service.js";
import { looksLikeSowingSlipMessage } from "../sowingWhatsappSlipParser.service.js";
import { looksLikeSowingExcessRequestMessage } from "../sowingWhatsappExcessRequestParser.service.js";
import { looksLikeVillageAttendanceMessage } from "../villageAttendanceParser.service.js";

const TID_LINE_RE =
  /^\s*(?:tid|transport\s*id|चलन(?:\s*नंबर|\s*number)?|challan(?:\s*(?:no|number|#))?)\s*[-–:=]\s*(.+?)\s*$/i;

const LOAD_HEADER_RE = /^\s*(?:load|लोड)(?=\s|$|:)/im;
const RETURN_HEADER_RE = /^\s*(?:return|वापस|wapas|रिटर्न)(?=\s|$|:)/im;

const MADHUN_LINE_RE =
  /^(.+?)\s+मधून\s+([\d,]+)\s*(?:रोपे|रोपं|plants?)?\s+(.+?)(?:\s+(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?)?\s*$/i;

const MADHYE_LINE_RE =
  /^(.+?)\s+मध्ये\s+([\d,]+)\s*(?:रोपे|रोपं|plants?)?\s+(.+?)(?:\s+(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?)?\s*(?:वापस|return)?\s*$/i;

const PIPE_LINE_RE =
  /^(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*([\d,]+)(?:\s*\|\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?)?\s*$/;

const TRAILING_DATE_RE = /\s+(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\s*$/;
const FRESH_OLD_RE = /\b(fresh|जुने|जुना|old|june)\b/i;
/** "cup" / "कप" / "chhota cup" / "छोटा कप" → the छोटा कप sowing. */
const CUP_RE = /(?:^|\s)(chh?ota\s*cup|छोटा\s*कप|cup|कप)(?=\s|$)/i;
/** Banana / shed: Batch RB_1601, Batch Number- RB_1601, बैच RB_1601 */
const BATCH_INLINE_RE =
  /(?:\bbatch(?:\s*(?:number|no\.?|#))?|\bबैच)\s*[-–:=]?\s*([A-Za-z0-9_][A-Za-z0-9_\-/ ]*)/i;
/** Explicit batch codes only (RB_1601) — not variety codes like RB15. */
const BATCH_TOKEN_RE = /\b(RB[_\-]\d{3,6}|\d{3,5}\s*RB)\b/i;

const KAMI_RE = /(?:^|\s)(\d+)\s*(?:कमी(?:\s*करा)?|kami|minus|reduce)(?=\s|$)/i;
const WAJA_RE =
  /(?:^|\s)(\d+)\s*(?:वाजा(?:\s*करा)?|वाढवा(?:\s*करा)?|वाढ(?:\s*करा)?|wadhava|wadhva|plus|add)(?=\s|$)/i;
const CANCEL_RE = /^\s*(?:cancel|रद्द|unload\s*all)(?=\s|$)/i;
/** Leading gap word on a load line: "kami mix 120" / "कमी मिक्स 120" / "वाढवा mix 120". */
const GAP_MINUS_LEAD_RE = /^(?:kami|कमी(?:\s*करा)?|minus|reduce)\s+/i;
const GAP_ADD_LEAD_RE =
  /^(?:wadhava|wadhva|वाढवा(?:\s*करा)?|वाजा(?:\s*करा)?|वाढ(?:\s*करा)?|plus|add)\s+/i;

/** Pair list: "1 4000 2 3200" or "1:4000 2:3200" or single "2" */
const PICK_PAIR_RE = /(\d+)\s*[:=]?\s*(\d+)?/g;

function toInt(s) {
  const n = parseInt(String(s || "").replace(/,/g, ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** "12,000" and Indian "1,20,000" stay one plant count. Variety commas stay. */
function joinThousandCommas(text) {
  return String(text || "")
    .replace(/[，٬]/g, ",")
    .replace(/\d{1,3}(?:,\d{2,3})+(?!\d)/g, (chunk) => chunk.replace(/,/g, ""));
}

/** "1601.  1128" and "12. 1968" are batch then qty. Dates like 20.12.2026 stay. */
function stripBatchQtyPeriods(text) {
  return String(text || "").replace(/(\d)\.[ \t]+(?=\d)/g, "$1 ");
}

function clean(s) {
  return String(s || "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function inferIsoDate(dd, mm, yy) {
  const d = parseInt(dd, 10);
  const m = parseInt(mm, 10);
  let y = yy != null && yy !== "" ? parseInt(yy, 10) : NaN;
  if (!Number.isFinite(y)) {
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    y = ist.getUTCFullYear();
    // Dec/Jan wrap: if month is far ahead of current, assume previous year
    if (m - (ist.getUTCMonth() + 1) > 6) y -= 1;
    if ((ist.getUTCMonth() + 1) - m > 6) y += 1;
  } else if (y < 100) {
    y += 2000;
  }
  if (d < 1 || d > 31 || m < 1 || m > 12) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function stripFreshOld(raw) {
  const t = clean(raw);
  const m = t.match(FRESH_OLD_RE);
  if (m) {
    const hint = /fresh/i.test(m[1]) ? "fresh" : "old";
    return { text: clean(t.replace(FRESH_OLD_RE, " ")), hint };
  }
  const cup = t.match(CUP_RE);
  if (!cup) return { text: t, hint: "" };
  return { text: clean(t.replace(CUP_RE, " ")), hint: "cup" };
}

/** WhatsApp label for the छोटा कप sowing. */
export function isCupSowingName(name) {
  return CUP_RE.test(` ${String(name || "").trim()} `);
}

/**
 * Split trailing plant + variety from a blob like "टरबूज प्रचंड" or "पपई RB15 मिनीजम्बो".
 * First token = plant family; rest = variety.
 */
export function splitPlantVariety(blob) {
  const { text, hint } = stripFreshOld(blob);
  const parts = text.split(/\s+/).filter(Boolean);
  if (!parts.length) return { plant: "", variety: "", hint };
  if (parts.length === 1) return { plant: parts[0], variety: "", hint };
  return { plant: parts[0], variety: parts.slice(1).join(" "), hint };
}

/** Pull batch number out of a plant/variety blob; returns { rest, batchNumber }. */
export function extractBatchFromBlob(blob) {
  let rest = clean(blob);
  let batchNumber = "";
  const named = rest.match(BATCH_INLINE_RE);
  if (named) {
    batchNumber = clean(named[1]);
    rest = clean(rest.replace(named[0], " "));
  } else {
    const tok = rest.match(BATCH_TOKEN_RE);
    if (tok) {
      batchNumber = clean(tok[1]);
      rest = clean(rest.replace(tok[0], " "));
    }
  }
  return { rest, batchNumber };
}

export function isBananaPlantName(name) {
  return /banana|keli|केळी|केळ/i.test(String(name || ""));
}

function parseMadhunOrMadhye(line, kind) {
  const ascii = clean(devanagariToAsciiDigits(line));
  const re = kind === "return" ? MADHYE_LINE_RE : MADHUN_LINE_RE;
  let m = ascii.match(re);
  // RETURN lines sometimes use मधून too
  if (!m && kind === "return") m = ascii.match(MADHUN_LINE_RE);
  if (!m && kind === "load") {
    // also accept मध्ये on load
    m = ascii.match(MADHYE_LINE_RE);
  }
  if (!m) return null;

  const shed = clean(m[1]);
  const qty = toInt(m[2]);
  let rest = clean(m[3]).replace(/\bवापस\b/gi, "").trim();
  let dateIso = null;
  if (m[4] && m[5]) dateIso = inferIsoDate(m[4], m[5], m[6]);
  else {
    const dm = rest.match(TRAILING_DATE_RE);
    if (dm) {
      dateIso = inferIsoDate(dm[1], dm[2], dm[3]);
      rest = clean(rest.replace(TRAILING_DATE_RE, ""));
    }
  }
  const pulled = extractBatchFromBlob(rest);
  rest = pulled.rest;
  const { plant, variety, hint } = splitPlantVariety(rest);
  if (!shed || qty < 1 || !plant) return null;
  return {
    rawLine: ascii,
    shed,
    qty,
    plant,
    variety,
    dateIso,
    nameHint: hint,
    batchNumber: pulled.batchNumber || "",
  };
}

function parsePipeLine(line) {
  const ascii = clean(devanagariToAsciiDigits(line));
  const m = ascii.match(PIPE_LINE_RE);
  if (!m) return null;
  const shed = clean(m[1]);
  let plant = clean(m[2]);
  let variety = clean(m[3]);
  const qty = toInt(m[4]);
  let dateIso = m[5] && m[6] ? inferIsoDate(m[5], m[6], m[7]) : null;
  let batchNumber = "";
  // Optional 5th segment may be batch (RB_1601) instead of date
  if (m[5] && !dateIso) {
    const fifth = clean(`${m[5]}${m[6] ? `/${m[6]}` : ""}${m[7] ? `/${m[7]}` : ""}`);
    if (BATCH_TOKEN_RE.test(fifth) || /[A-Za-z]/.test(fifth)) batchNumber = fifth;
  }
  const fromVar = extractBatchFromBlob(`${plant} ${variety}`);
  if (fromVar.batchNumber) {
    batchNumber = batchNumber || fromVar.batchNumber;
    const split = splitPlantVariety(fromVar.rest);
    plant = split.plant || plant;
    variety = split.variety;
  }
  if (!shed || qty < 1 || !plant) return null;
  const { hint } = stripFreshOld(`${plant} ${variety}`);
  return {
    rawLine: ascii,
    shed,
    qty,
    plant,
    variety,
    dateIso,
    nameHint: hint,
    batchNumber,
  };
}

export function extractTransportId(text) {
  const ascii = String(devanagariToAsciiDigits(text) || "");
  for (const line of ascii.split(/\r?\n/)) {
    const m = clean(line).match(TID_LINE_RE);
    if (m) return clean(m[1]).replace(/^#/, "");
  }
  return "";
}

export function detectHardeningKind(text) {
  const raw = String(text || "");
  if (RETURN_HEADER_RE.test(raw) || /वापस/i.test(raw) || /wapas/i.test(raw)) return "return";
  if (LOAD_HEADER_RE.test(raw)) return "load";
  return null;
}

export function looksLikeHardeningLoadMessage(text) {
  const kind = detectHardeningKind(text);
  if (!kind) return false;
  return Boolean(extractTransportId(text));
}

export function looksLikeHardeningReturnMessage(text) {
  return detectHardeningKind(text) === "return" && Boolean(extractTransportId(text));
}

/**
 * Explicit unlinked / temp shed entry: "E पुरंदर 312 111" or "ई पुरंदर RB312 111".
 * Standalone E/ई token only — does not match words like "Edit".
 * @returns {string|null} body after the prefix, or null if no E prefix
 */
export function stripUnlinkedEntryPrefix(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const match = raw.match(/^(?:E|e|ई)(?:\s+|[\n:.\-]+)([\s\S]+)$/);
  if (!match) return null;
  const body = clean(devanagariToAsciiDigits(match[1]));
  return body || null;
}

/**
 * Short return in रोपे रिटर्न group:
 *   return 1479 प्रचंड 2000
 *   return 1479 टरबुज प्रचंड 2000
 *   वापस 1479 प्रचंड 2000
 * @returns {{ kind:'return', transportId:string, lines:Array } | null}
 */
export function parseShortReturnCommand(text) {
  const ascii = clean(devanagariToAsciiDigits(text));
  if (!ascii) return null;
  const m = ascii.match(
    /^(?:r|आर|return|वापस|रिटर्न|wapas)\s+(?:(?:tid|dc|चलन)\s*[:=]?\s*)?#?([A-Za-z0-9][A-Za-z0-9_\-./]*)\s+(.+?)\s+(\d{1,7})\s*$/i
  );
  if (!m) return null;
  const transportId = clean(m[1]);
  const qty = toInt(m[3]);
  let rest = clean(m[2]);
  if (!transportId || qty < 1 || !rest) return null;
  const split = splitPlantVariety(rest);
  const plantOnly = !split.variety && plantWordPattern().test(` ${rest} `);
  let plant = plantOnly ? rest : split.plant;
  let variety = plantOnly ? "" : split.variety;
  // Single non-plant token → variety only (प्रचंड), plant empty so match works across plants
  if (!variety && plant && !plantOnly) {
    variety = plant;
    plant = "";
  }
  return {
    kind: "return",
    transportId,
    lines: [
      {
        rawLine: ascii,
        shed: "",
        qty,
        plant,
        variety,
        dateIso: null,
        nameHint: "",
        batchNumber: "",
      },
    ],
    raw: ascii,
  };
}

/**
 * Driver-style return (no TID):
 *   आनंदा राठोड 2000 रोपे टरबुज प्रचंड
 * @returns {{ driverHint:string, qty:number, plant:string, variety:string, raw:string } | null}
 */
export function parseDriverReturnLine(text) {
  const ascii = clean(devanagariToAsciiDigits(text));
  if (!ascii) return null;
  if (/^(?:return|वापस|रिटर्न|load|लोड|d|e)\b/i.test(ascii)) return null;
  const m = ascii.match(
    /^(.+?)\s+(\d{2,7})\s*(?:रोपे|रोपं|plants?)?\s+(.+)$/i
  );
  if (!m) return null;
  const driverHint = clean(m[1]);
  const qty = toInt(m[2]);
  const crop = clean(m[3]);
  if (!driverHint || qty < 1 || !crop) return null;
  // Avoid mistaking shed+batch loads for driver returns
  if (/\b(?:RB|CB|SB|MB|VS)\b/i.test(crop) || /मिक्स|\bmix\b/i.test(crop)) return null;
  const split = splitPlantVariety(crop);
  let plant = split.plant;
  let variety = split.variety;
  if (!variety && plant) {
    variety = plant;
    plant = "";
  }
  return { driverHint, qty, plant, variety, raw: ascii };
}

const SPOKEN_SHEDS = new Set(
  [
    "देवगिरी",
    "तोरणागड",
    "तोरणगड",
    "पुरंदर",
    "पन्हाळगड",
    "पन्हालगड",
    "पन्हाळागड",
    "विशाळगड",
    "विशालगड",
    "कोंढाणा",
    "कोंढाना",
    "सलहेर",
    "राजगड",
    "रायगड",
    "devgiri",
    "tornagad",
    "purandar",
    "panhalgad",
    "panhala",
    "vishalgad",
    "vishal",
    "kondhana",
    "kondh",
    "salher",
    "rajgad",
    "raygad",
  ].map((name) => name.toLowerCase())
);

/** Longer phrases first so "mini jumbo" is not left as a person name. */
const SPOKEN_VARIETY_PHRASES = [
  ["mini", "jumbo"],
  ["मिनी", "जम्बो"],
  ["red", "lady"],
  ["रेड", "लेडी"],
  ["regular", "rb"],
  ["रेग्युलर", "rb"],
  ["sugar", "queen"],
  ["black", "magic"],
  ["तायवान"],
  ["तैवान"],
  ["ताईवान"],
  ["taiwan"],
  ["प्रचंड"],
  ["prachand"],
  ["prachandh"],
  ["पांडुरंग"],
  ["pandurang"],
  ["minijumbo"],
  ["मिनीजम्बो"],
  ["redlady"],
  ["rb15"],
  ["g9"],
  ["जी9"],
  ["honey"],
  ["हनी"],
  ["simba"],
  ["सिंबा"],
  ["kiran"],
  ["किरण"],
];

const SPOKEN_NOISE = new Set(
  [
    "वापस",
    "return",
    "wapas",
    "रिटर्न",
    "रोपे",
    "रोपं",
    "रोप",
    "plants",
    "plant",
    "गाडी",
    "नेहते",
    "ने",
    "होते",
    "होती",
    "म्हणून",
    "जास्त",
    "मागवली",
    "लहान",
    "मध्ये",
    "मधून",
  ].map((word) => word.toLowerCase())
);

const SPOKEN_ID_RE =
  /(?:^|\s)(?:चलन(?:\s*(?:नंबर|नम्बर|number|no))?|challan(?:\s*(?:no|number|#))?|(?:id|आयडी)(?:\s*no\.?)?|tid)\s*[-–:=.]?\s*((?:\d{3,7})(?:\s*[/,]\s*\d{3,7})*)/gi;

const SPOKEN_REASON_RE =
  /लहान\s+रोप[ेां]?\s+होते\s+म्हणून|रोप[ेां]?\s+जास्त\s+मागवली(?:\s+होती)?|जास्त\s+मागवली(?:\s+होती)?/gi;

function spokenPlantToken(word) {
  const n = clean(word).toLowerCase();
  if (!n) return "";
  for (const group of PLANT_WORDS) {
    if (group.some((w) => w.toLowerCase() === n)) return group[0];
  }
  return "";
}

function spokenVarietyAt(tokens, index) {
  const phrases = SPOKEN_VARIETY_PHRASES.slice().sort((a, b) => b.length - a.length);
  for (const phrase of phrases) {
    const slice = tokens.slice(index, index + phrase.length);
    if (slice.length !== phrase.length) continue;
    if (slice.every((token, i) => token.toLowerCase() === phrase[i].toLowerCase())) return slice;
  }
  return null;
}

function spokenQtyAnchor(token) {
  return /^(?:रोपे|रोपं|रोप|plants?)$/i.test(token) || Boolean(spokenPlantToken(token));
}

/**
 * Spoken return in the रोपे रिटर्न group. Word order varies.
 *   देवगिरी 180 केळी रोपे वापस तनय गाडी चलन नंबर -4020/4021
 *   चलन 3978. 120 रोपे पपई तैवान विनोद नेहते
 * @returns {{ kind:'return', transportIds:string[], person:string, reason:string, lines:Array, raw:string } | null}
 */
export function parseSpokenReturnMessage(text) {
  const raw = String(text || "").trim();
  if (!raw || parseShortReturnCommand(raw)) return null;
  if (/मध[ूु]न|मध्ये/.test(raw)) return null;

  const ascii = clean(devanagariToAsciiDigits(raw));
  if (!ascii) return null;
  const hasReturnWord = /वापस|return|wapas|रिटर्न/i.test(ascii);

  const transportIds = [];
  let body = ascii.replace(SPOKEN_ID_RE, (_full, nums) => {
    for (const n of String(nums).split(/\s*[/,]\s*/)) {
      if (/^\d{3,7}$/.test(n)) transportIds.push(n);
    }
    return " ";
  });
  const reasons = [];
  body = body.replace(SPOKEN_REASON_RE, (phrase) => {
    reasons.push(clean(phrase));
    return " ";
  });
  body = clean(body.replace(/[.,;:]+/g, " "));
  if (!body) return null;

  const tokens = body.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token));
  const numIdx = tokens
    .map((token, index) => (/^\d{1,7}$/.test(token) ? index : -1))
    .filter((index) => index >= 0);
  if (!numIdx.length) return null;
  let qtyAt = numIdx[0];
  if (numIdx.length > 1) {
    const ranked = numIdx
      .map((index) => {
        const prev = tokens[index - 1];
        const next = tokens[index + 1];
        const score = next && spokenQtyAnchor(next) ? 2 : prev && spokenQtyAnchor(prev) ? 1 : 0;
        return { index, score };
      })
      .sort((a, b) => b.score - a.score);
    if (ranked[0].score < 1 || ranked[1]?.score === ranked[0].score) return null;
    qtyAt = ranked[0].index;
  }
  const qty = toInt(tokens[qtyAt]);
  if (qty < 1) return null;
  tokens.splice(qtyAt, 1);

  const shedAt = tokens.findIndex((token) => SPOKEN_SHEDS.has(token.toLowerCase()));
  const shed = shedAt >= 0 ? tokens[shedAt] : "";
  if (shedAt >= 0) tokens.splice(shedAt, 1);

  const plantAt = tokens.findIndex((token) => spokenPlantToken(token));
  const plant = plantAt >= 0 ? spokenPlantToken(tokens[plantAt]) : "";
  if (plantAt >= 0) tokens.splice(plantAt, 1);

  const varietyTokens = [];
  const personTokens = [];
  for (let i = 0; i < tokens.length; ) {
    const phrase = spokenVarietyAt(tokens, i);
    if (phrase) {
      varietyTokens.push(...phrase);
      i += phrase.length;
      continue;
    }
    const token = tokens[i];
    i += 1;
    if (SPOKEN_NOISE.has(token.toLowerCase())) continue;
    personTokens.push(token);
  }

  let variety = varietyTokens.join(" ");
  let plantName = plant;
  if (!plantName && variety) {
    const implied = impliedPlantForVarietyWord(varietyTokens[0]);
    if (implied) plantName = implied.plant;
  }
  if (!plantName && !variety) return null;
  if (!hasReturnWord && !transportIds.length) return null;

  const reason = reasons.join(" ").trim();
  const person = personTokens.join(" ").trim();
  return {
    kind: "return",
    transportIds,
    person,
    reason,
    lines: [
      {
        rawLine: ascii,
        shed,
        qty,
        plant: plantName,
        variety,
        dateIso: null,
        nameHint: "",
        batchNumber: "",
        reason,
        person,
      },
    ],
    raw: ascii,
  };
}

/**
 * @returns {{ kind: 'load'|'return', transportId: string, lines: Array, raw: string } | null}
 */
export function parseHardeningWhatsappMessage(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const kind = detectHardeningKind(raw);
  if (!kind) return null;
  const transportId = extractTransportId(raw);
  if (!transportId) return { kind, transportId: "", lines: [], raw, error: "missing_tid" };

  const lines = [];
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = clean(joinThousandCommas(devanagariToAsciiDigits(line)));
    if (!cleaned) continue;
    if (TID_LINE_RE.test(cleaned)) continue;
    if (
      /^(?:load|लोड|return|वापस|wapas|रिटर्न)(?=\s|$|:)/i.test(cleaned) &&
      !/मध[ूु]न|मध्ये|\|/.test(cleaned)
    ) {
      continue;
    }
    const pipe = parsePipeLine(cleaned);
    if (pipe) {
      lines.push(pipe);
      continue;
    }
    const natural = parseMadhunOrMadhye(cleaned, kind);
    if (natural) lines.push(natural);
  }

  return { kind, transportId, lines, raw };
}

const BANANA_TAIL_RE =
  /^(.*?)(?:^|\s)((?:पुरंदर|पन्हाळगड|पन्हालगड|विशाळगड|विशालगड|कोंढाणा|कोंढाना|सलहेर|purandar|panhalgad|panhal|vishalgad|kondhana|salher)\s+\d{2,6}\s+\d{1,6})\s*$/i;

/**
 * "1 5 4 13" or "2-3000 4-500" fills numbered sowings.
 * A shed line under it, "पुरंदर 1233 11999", fills the banana on the same vehicle.
 */
export function splitSowingMenuReply(text, options = {}) {
  const rows = String(text || "")
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const pickParts = [];
  const loadLines = [];
  for (const row of rows) {
    const match = row.match(BANANA_TAIL_RE);
    const bananaText = match ? clean(match[2]) : "";
    const pickText = match ? clean(match[1]) : row;
    if (bananaText) {
      const parsed = parseCrateFollowMessage(bananaText);
      const lines = (parsed?.kind === "load" ? parsed.lines : []).filter(
        (line) => line.shed && line.batchNumber && Number(line.qty) > 0
      );
      if (lines.length) {
        loadLines.push(...lines);
        if (pickText) pickParts.push(pickText);
        continue;
      }
    }
    pickParts.push(row);
  }
  const pick = pickParts.length ? parseSowingPickReply(pickParts.join(" "), options) : null;
  return { pick, loadLines };
}

function sowingPickError(message) {
  return { mode: "error", message };
}

/** "3-100 4-80" and "2 3 4-5000" are sowing-list picks. "impact 26/11 2400" is not. */
export function isSowingListPickReply(text) {
  const ascii = clean(devanagariToAsciiDigits(text));
  if (!ascii) return false;
  const tokens = ascii.replace(/\s*[-–—:]\s*/g, "-").split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => /^\d+(?:-\d+)?$/.test(token));
}

/**
 * Parse sow-pick reply.
 * Space starts the next sowing: "1 5 4 13" or "2 3 4-5000".
 * A hyphen is the quantity: "2-3000 4-500".
 * Pass maxIndex so a bare number past the list is an error, not a quantity.
 */
export function parseSowingPickReply(text, options = {}) {
  const ascii = clean(joinThousandCommas(devanagariToAsciiDigits(text)));
  if (!ascii) return null;
  if (/^(?:सर्व|all|fifo)\b/i.test(ascii)) return { mode: "all" };
  const maxIndex = Math.floor(Number(options.maxIndex) || 0);

  if (maxIndex > 0) {
    const normalized = ascii.replace(/\s*[-–—:]\s*/g, "-");
    const tokens = normalized.split(/\s+/).filter(Boolean);
    if (!tokens.length) return null;
    const picks = [];
    const seen = new Set();
    for (const token of tokens) {
      const bare = token.match(/^(\d+)$/);
      const withQty = token.match(/^(\d+)-(\d+)$/);
      if (!bare && !withQty) {
        return sowingPickError("❌ चुकीचे उत्तर. असे लिहा — 1 5 4 13 किंवा 2-3000 4-500");
      }
      const index = parseInt((bare || withQty)[1], 10);
      const qty = withQty ? parseInt(withQty[2], 10) : null;
      if (index < 1 || index > maxIndex) {
        const prev = picks.length ? picks[picks.length - 1] : null;
        if (qty == null && prev && prev.qty == null && index > maxIndex) {
          return sowingPickError(`❌ ${index} यादीत नाही. प्रमाण असे लिहा — ${prev.index}-${index}`);
        }
        return sowingPickError(`❌ ${index} यादीत नाही`);
      }
      if (seen.has(index)) return sowingPickError(`❌ ${index} दोनदा आला`);
      if (qty != null && qty < 1) return sowingPickError(`❌ ${index} साठी प्रमाण 0 पेक्षा जास्त द्या`);
      seen.add(index);
      picks.push({ index, qty });
    }
    if (picks.length === 1 && picks[0].qty == null) return { mode: "single", index: picks[0].index };
    return { mode: "multi", picks };
  }

  const pairs = [];
  let m;
  const re = new RegExp(PICK_PAIR_RE.source, "g");
  while ((m = re.exec(ascii)) !== null) {
    const index = parseInt(m[1], 10);
    const qty = m[2] != null && m[2] !== "" ? toInt(m[2]) : null;
    if (Number.isFinite(index) && index >= 1) pairs.push({ index, qty });
  }
  if (!pairs.length) return null;
  // Single number alone = pick that index for full needed qty
  if (pairs.length === 1 && pairs[0].qty == null) {
    return { mode: "single", index: pairs[0].index };
  }
  return {
    mode: "multi",
    picks: pairs.map((p) => ({ index: p.index, qty: p.qty || 0 })).filter((p) => p.qty > 0),
  };
}

/**
 * "list stock प्रचंड" / "stock prachand" / "स्टॉक टरबूज प्रचंड"
 * @returns {{ plant: string, variety: string } | null}
 */
/** "TID 1485" on a quoted crate slip. */
export function transportIdFromCrateSlip(text) {
  const match = String(text || "").match(/(?:^|\n)\s*TID\s+#?([A-Za-z0-9][A-Za-z0-9_\-./]*)/i);
  return match ? match[1] : "";
}

/**
 * "D 1215" / "D:1215" / "dispatch 1215" — transport id lookup.
 * The whole message is the command. "D" is not a load.
 * @returns {{ transportId: string } | null}
 */
export function parseDispatchCratesQuery(text) {
  const raw = String(text || "");
  if (!raw.trim() || /\n/.test(raw)) return null;
  const ascii = clean(devanagariToAsciiDigits(raw));
  if (!ascii) return null;
  const spaced = ascii.match(
    /^(?:d|डी|dispatch)(?:\s*[-–:=]\s*|\s+)#?([A-Za-z0-9][A-Za-z0-9_\-./]*)\s*$/i
  );
  if (spaced) return { transportId: spaced[1] };
  const tight = ascii.match(/^(?:d|डी)(\d{2,})\s*$/i);
  if (tight) return { transportId: tight[1] };
  return null;
}

const MONTH_BY_WORD = new Map([
  ["jan", 1], ["january", 1], ["जानेवारी", 1],
  ["feb", 2], ["february", 2], ["फेब्रुवारी", 2],
  ["mar", 3], ["march", 3], ["मार्च", 3],
  ["apr", 4], ["april", 4], ["एप्रिल", 4],
  ["may", 5], ["मे", 5],
  ["jun", 6], ["june", 6], ["जून", 6],
  ["jul", 7], ["july", 7], ["जुलै", 7],
  ["aug", 8], ["august", 8], ["ऑगस्ट", 8],
  ["sep", 9], ["sept", 9], ["september", 9], ["सप्टेंबर", 9],
  ["oct", 10], ["october", 10], ["ऑक्टोबर", 10],
  ["nov", 11], ["november", 11], ["नोव्हेंबर", 11],
  ["dec", 12], ["december", 12], ["डिसेंबर", 12], ["दिसंबर", 12],
]);

function istTodayIso() {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function dayMonthToIso(day, monthWord, year = "") {
  const month = MONTH_BY_WORD.get(String(monthWord || "").toLowerCase());
  const d = Number(day);
  if (!month || !(d >= 1 && d <= 31)) return "";
  const y = year || istTodayIso().slice(0, 4);
  return `${y}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Rest of a "rem D …" line: "", "आज", "7/12", "7 december". */
function dayQueryFromText(rest) {
  const s = clean(rest);
  if (!s || /^(?:today|आज)$/i.test(s)) return { dayIso: istTodayIso(), label: "आज" };
  if (/^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?$/.test(s)) {
    const iso = parseLooseSowingDate(s);
    return { dayIso: iso, label: s };
  }
  const dm = s.match(/^(\d{1,2})\s+([A-Za-z\u0900-\u097F]+)(?:\s+(\d{4}))?$/);
  if (dm) return { dayIso: dayMonthToIso(dm[1], dm[2], dm[3] || ""), label: s };
  return { dayIso: "", label: s };
}

/**
 * "rem D" (today), "rem D 7/12", "बाकी डी 7/12",
 * "7 december remaining dispatch", "7 dec rem D" → day to list remaining dispatches for.
 * @returns {{ dayIso: string, label: string } | null}
 */
export function parseRemainingDispatchQuery(text) {
  const rawText = String(text || "").trim();
  if (!rawText || /\n/.test(rawText)) return null;
  const ascii = clean(devanagariToAsciiDigits(rawText));
  const words = ascii.split(/\s+/);
  if (words.length >= 2 && /^(?:rem|remaining|बाकी|रेम)$/i.test(words[0]) && /^(?:d|डी|dispatch|डिस्पॅच|गाड्या)$/i.test(words[1])) {
    return dayQueryFromText(words.slice(2).join(" "));
  }
  const dm = ascii.match(/^(\d{1,2})\s+([A-Za-z\u0900-\u097F]+)(?:\s+(\d{4}))?\s*(.*)$/);
  if (dm && MONTH_BY_WORD.has(dm[2].toLowerCase())) {
    const tail = clean(dm[4] || "");
    if (/\b(?:remaining|rem|बाकी|रेम|dispatch|dispatches|डिस्पॅच|गाड्या|d|डी)\b/i.test(tail)) {
      return { dayIso: dayMonthToIso(dm[1], dm[2], dm[3] || ""), label: `${dm[1]} ${dm[2]}` };
    }
  }
  return null;
}

/**
 * "D 1482" on the first line and the load under it.
 *   D 1482
 *   पुरंदर RB1601 4200
 * A plain "D 1482" stays a crate lookup.
 * @returns {{ transportId: string, kind: 'load', lines: Array } | { transportId: string, kind: 'sowing_list', plant: string, variety: string } | { transportId: string, kind: 'invalid' } | null}
 */
export function parseDirectDispatchLoad(text) {
  const raw = String(text || "").trim();
  if (!raw || !/\n/.test(raw)) return null;
  const rows = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (rows.length < 2) return null;
  const head = parseDispatchCratesQuery(rows[0]);
  if (!head) return null;
  const lines = [];
  for (const row of rows.slice(1)) {
    if (/^[-–—_=]{3,}$/.test(row)) continue;
    const parsed = parseCrateFollowMessage(row);
    if (parsed?.kind === "sowing_list" && !lines.length) {
      return {
        transportId: head.transportId,
        kind: "sowing_list",
        plant: parsed.plant,
        variety: parsed.variety,
      };
    }
    if (parsed?.kind !== "load" || !parsed.lines?.length) {
      return { transportId: head.transportId, kind: "invalid" };
    }
    lines.push(...parsed.lines);
  }
  if (!lines.length) return { transportId: head.transportId, kind: "invalid" };
  let shed = "";
  for (const line of lines) {
    const named = String(line?.shed || "").trim();
    if (named) shed = named;
    else if (shed && line?.batchNumber && !line?.plant) line.shed = shed;
  }
  return { transportId: head.transportId, kind: "load", lines };
}

function fmtCount(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

const CROP_ARROW_RE = /\s*(?:-+>|–>|—>|−>|→|=>)\s*/;

/** "Watermelon -> Prachand" → { plant, variety } */
export function splitDispatchPlantLabel(name) {
  const parts = String(name || "")
    .split(CROP_ARROW_RE)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length >= 2) return { plant: parts[0], variety: parts.slice(1).join(" ") };
  return { plant: "", variety: parts[0] || "" };
}

function pieceKey(piece) {
  const crates = Number(piece.crates) || 0;
  const plants = Number(piece.plants) || 0;
  const per = crates > 0 && plants > 0 ? Math.round(plants / crates) : 0;
  return `${piece.cavityName || ""}\0${per}\0${crates > 0 ? "c" : "p"}`;
}

export function mergeCratePieces(pieces) {
  const map = new Map();
  for (const piece of pieces || []) {
    const crates = Number(piece.crates) || 0;
    const plants = Number(piece.plants) || 0;
    if (crates < 1 && plants < 1) continue;
    const row = {
      cavityName: String(piece.cavityName || "").trim(),
      crates,
      plants,
    };
    const key = pieceKey(row);
    const cur = map.get(key);
    if (!cur) map.set(key, row);
    else {
      cur.crates += crates;
      cur.plants += plants;
    }
  }
  return [...map.values()];
}

/** Crate rows on one plant/variety. crateDetails win over the parent totals. */
export function piecesFromCrates(crates) {
  const out = [];
  for (const crate of crates || []) {
    const cavityName = String(crate?.cavityName || "").trim();
    const details = Array.isArray(crate?.crateDetails) ? crate.crateDetails : [];
    const usable = details.filter(
      (d) => (Number(d?.crateCount) || 0) > 0 || (Number(d?.plantCount) || 0) > 0
    );
    const source = usable.length
      ? usable.map((d) => ({
          crates: Number(d.crateCount) || 0,
          plants: Number(d.plantCount) || 0,
        }))
      : [{ crates: Number(crate?.crateCount) || 0, plants: Number(crate?.plantCount) || 0 }];
    for (const row of source) out.push({ cavityName, ...row });
  }
  return mergeCratePieces(out);
}

function crateWord(n) {
  return Number(n) === 1 ? "crate" : "crates";
}

function waBold(text) {
  const value = String(text || "").trim();
  return value ? `*${value}*` : "";
}

function plantsPerCrate(piece) {
  const crates = Number(piece.crates) || 0;
  const plants = Number(piece.plants) || 0;
  if (crates < 1 || plants < 1) return 0;
  return Math.round(plants / crates);
}

/**
 * Full crates are the packed lines. A shorter line on the same cavity is the loose plants,
 * and that incomplete crate still counts in the total.
 */
export function summarizeVarietyCrates(pieces) {
  const groups = new Map();
  for (const piece of mergeCratePieces(pieces)) {
    const key = piece.cavityName || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(piece);
  }
  let fullCrates = 0;
  let loosePlants = 0;
  let looseCrates = 0;
  let totalPlants = 0;
  for (const group of groups.values()) {
    const maxPer = Math.max(0, ...group.map(plantsPerCrate));
    for (const piece of group) {
      const crates = Number(piece.crates) || 0;
      const plants = Number(piece.plants) || 0;
      totalPlants += plants;
      const per = plantsPerCrate(piece);
      if (crates < 1 && plants > 0) {
        loosePlants += plants;
        continue;
      }
      if (maxPer > 0 && per > 0 && per < maxPer) {
        loosePlants += plants;
        looseCrates += crates;
      } else {
        fullCrates += crates;
      }
    }
  }
  return {
    fullCrates,
    loosePlants,
    totalPlants,
    totalCrates: fullCrates + looseCrates,
  };
}

function formatLinkedSowingsLines(sowings) {
  const list = Array.isArray(sowings) ? sowings.filter((s) => s && (s.label || s.plants > 0)) : [];
  if (!list.length) return [];
  const fmtItem = (s) => {
    const label = String(s.label || "Sowing").trim();
    const qty = Number(s.plants) || 0;
    return qty > 0 ? `${label} — ${fmtCount(qty)}` : label;
  };
  if (list.length === 1) return [`Sowing: ${fmtItem(list[0])}`];
  return ["Sowing:", ...list.map((s) => `• ${fmtItem(s)}`)];
}

/**
 * Variety-wise reply: full crates, loose plants, total crates, optional linked sowings.
 * rows: [{ plant, variety, pieces: [{ cavityName, crates, plants }], sowings?: [{ label, plants }] }]
 */
export function formatVarietyBlock(plant, variety, pieces, sowings = [], freeBonus = 0) {
  const summary = summarizeVarietyCrates(pieces);
  if (summary.totalCrates < 1 && summary.loosePlants < 1) return "";
  const label =
    [plant, variety]
      .flatMap((part) => String(part || "").split(CROP_ARROW_RE))
      .map((part) => part.trim())
      .filter(Boolean)
      .join(" · ") || "Variety";
  const gift = Math.max(0, Math.floor(Number(freeBonus) || Number(pieces?.freeBonus) || 0));
  return [
    waBold(label),
    waBold(`${fmtCount(summary.fullCrates)} ${crateWord(summary.fullCrates)}`),
    `${fmtCount(summary.loosePlants)} loose plants`,
    waBold(`Total ${fmtCount(summary.totalCrates)} ${crateWord(summary.totalCrates)}`),
    summary.totalPlants > 0 ? waBold(`${fmtCount(summary.totalPlants)} plants`) : "",
    gift > 0 ? `मोफत ${fmtCount(gift)}` : "",
    ...formatLinkedSowingsLines(sowings),
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatVarietyCratesReply(transportId, rows, { vehicleNumber = "", driverName = "" } = {}) {
  const lines = [`TID ${transportId}`];
  const vehicle = String(vehicleNumber || "").trim();
  const driver = String(driverName || "").trim();
  if (vehicle) lines.push(vehicle);
  if (driver) lines.push(driver);
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) {
    lines.push("No crates on this dispatch.");
    return lines.join("\n");
  }
  let grandCrates = 0;
  let grandPlants = 0;
  let shown = 0;
  for (const row of list) {
    const block = formatVarietyBlock(row.plant, row.variety, row.pieces, row.sowings, row.freeBonus || 0);
    if (!block) continue;
    if (shown) {
      lines.push("");
      lines.push("------");
    }
    shown += 1;
    lines.push("");
    lines.push(block);
    const summary = summarizeVarietyCrates(row.pieces);
    grandCrates += summary.totalCrates;
    grandPlants += summary.totalPlants;
  }
  if (!shown) {
    lines.push("No crates on this dispatch.");
    return lines.join("\n");
  }
  if (shown > 1) {
    lines.push("");
    lines.push(waBold(`Total ${fmtCount(grandCrates)} ${crateWord(grandCrates)}`));
    if (grandPlants > 0) lines.push(waBold(`${fmtCount(grandPlants)} plants`));
  }
  return lines.join("\n");
}

/**
 * Slip for a vehicle that already has plants on it.
 * mode: menu (D again) | photo (sent with the load photo) | done
 * groups: [{ plant, sources: [{ label, plants }] }]
 */
export function formatLoadedVehicleReply({ transportId, groups, total, mode = "menu" }) {
  const lines = [`TID ${transportId}`];
  if (mode === "menu") lines.push("गाडी लोड झाली आहे");
  else if (mode === "photo") lines.push("लोड पूर्ण");
  else if (mode === "partial") lines.push("गाडी पूर्ण लोड नाही — अजून भरायचे बाकी");
  else lines.push("लोड झाले");
  for (const group of groups || []) {
    if (!group?.sources?.length) continue;
    lines.push("");
    lines.push(group.plant || "Variety");
    for (const source of group.sources) {
      lines.push(`${source.label} — ${fmtCount(source.plants)}`);
    }
  }
  lines.push("");
  lines.push(`एकूण ${fmtCount(total)} रोपे`);
  if (mode === "menu") {
    lines.push("");
    lines.push("1) रोप कमी करणे");
    lines.push("2) रोप वाढवणे");
    lines.push("3) पूर्ण गाडी खाली करणे");
  }
  if (mode === "partial") {
    lines.push("");
    lines.push("वरील loaded आहे. बाकी variety भरा, किंवा reply Sowing");
  }
  if (mode === "photo") lines.push("फोटो सेव्ह झाला");
  if (mode === "done") lines.push("फोटो पाठवा");
  return lines.join("\n");
}

/** Photo already came with this reply, so confirm it instead of asking again. */
export function withPhotoSaved(reply) {
  const body = String(reply || "")
    .replace(/\n*फोटो पाठवा\s*$/g, "")
    .trim();
  if (/फोटो सेव्ह झाला/.test(body)) return body;
  return [body, "फोटो सेव्ह झाला"].filter(Boolean).join("\n");
}

/**
 * One variety already filled: the reply lists only what is still left.
 * remainingRows: [{ plant, variety, pieces }]
 */
export function formatPartialVehicleStatusReply({
  transportId,
  vehicleNumber = "",
  driverName = "",
  remainingRows = [],
}) {
  const lines = [`TID ${transportId}`];
  const vehicle = String(vehicleNumber || "").trim();
  const driver = String(driverName || "").trim();
  if (vehicle) lines.push(vehicle);
  if (driver) lines.push(driver);
  let shownLeft = 0;
  for (const row of remainingRows || []) {
    const block = formatVarietyBlock(row.plant, row.variety, row.pieces);
    if (!block) continue;
    shownLeft += 1;
    lines.push("");
    lines.push(block);
  }
  if (!shownLeft) lines.push("बाकी नाही");
  return lines.join("\n");
}

export function formatReducePlantList(transportId, rows) {
  return [
    `TID ${transportId}`,
    "कमी करायचे रोपे",
    ...(rows || []).map((row, index) => `${index + 1}) ${row.label} — ${fmtCount(row.plants)}`),
    "",
    "Reply 1 500",
  ].join("\n");
}

/**
 * "cancel D" / "cancel D 1215" / "cancel 1215".
 * A bare "cancel" stays the load-edit word.
 * @returns {{ transportId: string } | null}
 */
export function parseCancelDispatchCommand(text) {
  const raw = String(text || "").trim();
  if (!raw || /\n/.test(raw)) return null;
  const ascii = clean(devanagariToAsciiDigits(raw));
  const match = ascii.match(
    /^(?:cancel|cancelled|कॅन्सल|रद्द)(?:\s+(d|dispatch|डी))?(?:\s+#?([A-Za-z0-9][A-Za-z0-9_\-./]*))?$/i
  );
  if (!match) return null;
  const id = match[2] && !/^(?:d|dispatch|डी)$/i.test(match[2]) ? match[2] : "";
  if (!match[1] && !id) return null;
  return { transportId: id };
}

/** Reply 1, 2, or 3 on a loaded vehicle. */
export function parseLoadedMenuChoice(text) {
  const ascii = clean(devanagariToAsciiDigits(String(text || "")));
  const match = ascii.match(/^([123])$/);
  return match ? Number(match[1]) : null;
}

/** "गाडी खाली करा" / "खाली करणे" empties whatever is already on the vehicle. */
export function wantsVehicleEmpty(text) {
  return /खाली\s*कर/.test(clean(String(text || "")));
}

const PLANT_WORDS = [
  ["केळी", "केळ", "केली", "केला", "banana", "banan", "keli", "kela"],
  ["टरबूज", "टरबुज", "तरबूज", "तर्बूज", "कलिंगड", "watermelon", "tarbooj", "tarbuj", "tarbuja", "wm"],
  ["पपई", "पपीता", "पपैया", "papaya", "papay", "papita"],
  ["खरबूज", "muskmelon", "kharbuja"],
];

/**
 * Unique variety → default plant so "प्रचंड 26/11 1200" means watermelon Prachand
 * without writing टरबूज.
 */
const VARIETY_IMPLIED_PLANT = [
  {
    plant: "टरबूज",
    words: ["प्रचंड", "prachand", "prachandh", "prchand"],
  },
];

const SOWING_LIST_RE =
  /^(?:sowing|sowings|सोइंग|सॉइंग|सोईंग|सोविंग)(?:\s+(.+))?$/i;
const BATCH_WORD_RE = /(?:batch|bact|बैच|बॅच)\s*[-–:=]?\s*([A-Za-z0-9][A-Za-z0-9_\-]*)/i;
const BATCH_CODE_RE = /(?:^|\s)(RB[_\-]?\d{3,6}|R\d{2,6})(?=\s|$)/i;
/** Lagwad prefixes: RB/CB/SB/MB + VS (e.g. VS 911). "RB15" variety stays out (only 2 digits after RB without separator in variety path). */
const BATCH_PREFIX = "(?:RB|CB|SB|MB|VS)";
/** Shed batch names: "RB Mix", "VS 911", "vs911", bare "मिक्स", "RB 1811". */
const MIX_BATCH_TOKEN = `(?:(?:${BATCH_PREFIX})(?:\\s+|[_-])?(?:mix|मिक्स|old|जुने)|(?:mix|मिक्स))`;
/** Shed-only line "राजगड SB 3800" — bare prefix; caller lists matching SB batches. Not in plant+batch chunks. */
const BARE_PREFIX_TOKEN = BATCH_PREFIX;
const NAMED_BATCH_TOKEN = `(?:${BATCH_PREFIX})\\d{2,6}|(?:${BATCH_PREFIX})(?:\\s+|[_-])\\d{2,6}`;
const SHED_BATCH_RE = new RegExp(
  `(?:^|\\s)(${MIX_BATCH_TOKEN}|${NAMED_BATCH_TOKEN})(?=\\s|$)`,
  "i"
);
/** "रायगड vs911 1650", "पुरंदर RB1811 3300", "देवगिरी मिक्स 1500", "राजगड SB 3800". */
const SHED_BATCH_QTY_RE = new RegExp(
  `^(.+?)\\s+(${NAMED_BATCH_TOKEN}|${MIX_BATCH_TOKEN}|${BARE_PREFIX_TOKEN}|(\\d{2,6}))\\s+(\\d+)\\s*(?:रोपे|रोपं|plants?)?$`,
  "i"
);
const BATCH_QTY_TOKEN = `${NAMED_BATCH_TOKEN}|${MIX_BATCH_TOKEN}|${BARE_PREFIX_TOKEN}|(\\d{2,6})`;

/** "SB_ellepot" / "SB_cup" glued to batch token → batch + stock label words. */
function splitBatchEllepotLabel(text) {
  return String(text || "")
    .replace(
      /\b(RB|CB|SB|MB|VS)(?:[_\-\s]*)(ell+i?e?pot)\b/gi,
      (_, prefix, label) => `${String(prefix).toUpperCase()} ${label}`
    )
    .replace(/\b(RB|CB|SB|MB|VS)(?:[_\-\s]*)(cup|कप)\b/gi, (_, prefix, label) => `${String(prefix).toUpperCase()} ${label}`);
}

/** "1811गटुटू" — letters glued to the batch number are the stock label. */
function splitGluedBatchLabel(text) {
  return clean(splitBatchEllepotLabel(text)).replace(/(\d)(?=[A-Za-z\u0900-\u097F])/g, "$1 ");
}

/** Words between the batch and the plant count. A bare number stays a quantity, not a label. */
function usableStockLabel(label) {
  const s = clean(label);
  if (!s || /^\d+$/.test(s)) return "";
  if (/\d{1,2}[./-]\d{1,2}/.test(s)) return "";
  return s.replace(/\bell+i?e?pot\b/gi, "ellepot");
}

function matchShedBatchQty(lead) {
  const text = splitGluedBatchLabel(lead);
  const plain = text.match(SHED_BATCH_QTY_RE);
  if (plain) {
    return {
      shed: clean(plain[1]),
      batchNumber: normalizeParsedBatchNumber(plain[2]),
      qty: toInt(plain[4]),
      stockLabel: "",
    };
  }
  const labeled = text.match(
    new RegExp(`^(.+?)\\s+(${BATCH_QTY_TOKEN})\\s+(.+?)\\s+(\\d+)\\s*(?:रोपे|रोपं|plants?)?$`, "i")
  );
  if (!labeled) return null;
  const stockLabel = usableStockLabel(labeled[4]);
  if (!stockLabel) return null;
  return {
    shed: clean(labeled[1]),
    batchNumber: normalizeParsedBatchNumber(labeled[2]),
    qty: toInt(labeled[5]),
    stockLabel,
  };
}

function matchBatchQtyOnly(lead) {
  const text = splitGluedBatchLabel(lead);
  const plain = text.match(
    new RegExp(`^(${BATCH_QTY_TOKEN})\\s+(\\d+)\\s*(?:रोपे|रोपं|plants?)?$`, "i")
  );
  if (plain) {
    return {
      batchNumber: normalizeParsedBatchNumber(plain[1]),
      qty: toInt(plain[3]),
      stockLabel: "",
    };
  }
  const labeled = text.match(
    new RegExp(`^(${BATCH_QTY_TOKEN})\\s+(.+?)\\s+(\\d+)\\s*(?:रोपे|रोपं|plants?)?$`, "i")
  );
  if (!labeled) return null;
  const stockLabel = usableStockLabel(labeled[3]);
  if (!stockLabel) return null;
  return {
    batchNumber: normalizeParsedBatchNumber(labeled[1]),
    qty: toInt(labeled[4]),
    stockLabel,
  };
}

function plantWordPattern() {
  const words = PLANT_WORDS.flat().slice().sort((a, b) => b.length - a.length);
  return new RegExp(`(?:^|\\s)(${words.map(escapeReg).join("|")})(?=\\s|$)`, "gi");
}

function escapeReg(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function impliedPlantForVarietyWord(word) {
  const n = clean(String(word || "")).toLowerCase();
  if (!n) return null;
  for (const row of VARIETY_IMPLIED_PLANT) {
    if (row.words.some((w) => clean(w).toLowerCase() === n)) {
      return { plant: row.plant, variety: row.words[0] };
    }
  }
  return null;
}

/**
 * Papaya 15 number names → Pandurang.
 * "RB १५ नंबर 1150", "15-नंबर Regular 1250", "RB15 1150".
 * GH 15 stays GH15.
 */
function expandPapayaFifteenNumber(ascii) {
  let raw = String(ascii || "");
  if (!raw) return raw;
  raw = raw.replace(
    /(?:^|[\s,])(?<!gh[\s_-]*)(?:rb[\s_-]*)?15[\s_-]*(?:नंबर|नम्बर|नं|number)(?=$|[\s,])/gi,
    (full) => `${/^[\s,]/.test(full) ? full[0] : ""}Pandurang`
  );
  raw = raw.replace(
    /(?:^|[\s,])(?<!gh[\s_-]*)rb[\s_-]*15(?![\d])(?=$|[\s,])/gi,
    (full) => `${/^[\s,]/.test(full) ? full[0] : ""}Pandurang`
  );
  return raw;
}

/**
 * Named Papaya sowings: RB_old / Old RB, RB_Fresh, RB_Komb.
 * Underscores are stripped before this runs, so RB_old arrives as RBold.
 * Tokens stay out of the shed-batch matcher.
 */
const NAMED_RB_SOWING = [
  [/(?:\bRB[\s_\-]*old\b|\bold[\s_\-]*RB\b)/i, "sowhint7"],
  [/(?:\bRB[\s_\-]*fresh\b|\bfresh[\s_\-]*RB\b)/i, "sowhint8"],
  [/(?:\bRB[\s_\-]*komb\b|\bkomb[\s_\-]*RB\b)/i, "sowhint9"],
];
const NAMED_RB_SOWING_HINT = {
  sowhint7: "RB_old",
  sowhint8: "RB_Fresh",
  sowhint9: "RB_Komb",
};

function sowingCropOnLine(ascii) {
  return /pandurang|पांडुरंग|papaya|पपई|bhujang|taiwan|vikram|red\s*lady|w-?\d+|gh\s*\d+/i.test(
    String(ascii || "")
  );
}

function markNamedRbSowing(ascii) {
  let text = String(ascii || "");
  if (!text || isBananaPlantName(text) || !sowingCropOnLine(text)) return text;
  for (const [re, token] of NAMED_RB_SOWING) {
    if (re.test(text)) text = clean(text.replace(re, ` ${token} `));
  }
  return text;
}

function namedRbSowingHint(token) {
  return NAMED_RB_SOWING_HINT[String(token || "").toLowerCase()] || "";
}

/** "प्रचंड 26/11 1200" → "टरबूज प्रचंड 26/11 1200" when plant is omitted. */
function expandImpliedVarietyPlant(ascii) {
  const raw = clean(ascii);
  if (!raw) return raw;
  if (plantWordPattern().test(raw)) return raw;
  const words = VARIETY_IMPLIED_PLANT.flatMap((r) => r.words)
    .slice()
    .sort((a, b) => b.length - a.length);
  if (!words.length) return raw;
  const re = new RegExp(`(?:^|\\s)(${words.map(escapeReg).join("|")})(?=\\s|$)`, "i");
  const match = raw.match(re);
  if (!match) return raw;
  const implied = impliedPlantForVarietyWord(match[1]);
  if (!implied) return raw;
  return raw.replace(re, (full) => {
    const leadSpace = /^\s/.test(full) ? full[0] : "";
    return `${leadSpace}${implied.plant} ${implied.variety}`;
  });
}

/** "26/11" or "26/11/26" → ISO date, or "". */
export function parseLooseSowingDate(token) {
  const m = String(token || "").match(/^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?$/);
  if (!m) return "";
  return inferIsoDate(m[1], m[2], m[3] || "") || "";
}

/**
 * After the crate reply:
 *   1 19 krate + 106
 *   1 19 क्रेट + 106
 *   पुरंदर RB1811 3300
 *   पुरंदर RB1811 3300 रोपे केळी
 *   केळी R123
 *   टरबूज प्रचंड 26/11 1200 12/12 1300 ready 1200
 *   Sowing
 * @returns {{ kind: 'sowing_list', plant: string, variety: string } | { kind: 'load', lines: Array } | null}
 */
/** Strip leading kami/कमी or वाढवा so they are not mistaken for shed names. */
function stripGapDirectionLead(raw) {
  let text = clean(raw);
  if (!text) return { text: "", gapDirection: "" };
  if (GAP_MINUS_LEAD_RE.test(text)) {
    return { text: clean(text.replace(GAP_MINUS_LEAD_RE, "")), gapDirection: "minus" };
  }
  if (GAP_ADD_LEAD_RE.test(text)) {
    return { text: clean(text.replace(GAP_ADD_LEAD_RE, "")), gapDirection: "add" };
  }
  return { text, gapDirection: "" };
}

function withGapDirection(lines, gapDirection) {
  if (!gapDirection || !lines?.length) return lines || [];
  return lines.map((line) => ({ ...line, gapDirection }));
}

/** "मिक्स batch 1656" — the word batch sits between the batch name and the plants. */
function stripBatchFillerWord(ascii) {
  return clean(String(ascii || "").replace(/(?:^|\s)(?:batch|bact|बॅच|बैच)(?=\s+\d)/gi, " "));
}

function isLoadTotalLine(segment) {
  return /^(?:टोटल|एकूण|एकुन|total)\b/i.test(clean(segment));
}

function parseOneCrateFollowSegment(ascii) {
  ascii = stripBatchFillerWord(ascii);
  const stripped = stripGapDirectionLead(ascii);
  const gapDirection = stripped.gapDirection;
  ascii = expandPapayaFifteenNumber(stripped.text);
  ascii = expandImpliedVarietyPlant(ascii);
  ascii = markNamedRbSowing(ascii);
  const crates = parseCrateAndLooseReply(ascii);
  if (crates) return withGapDirection([crates], gapDirection);

  const marks = [];
  const re = plantWordPattern();
  let hit;
  while ((hit = re.exec(ascii)) !== null) {
    marks.push({ index: hit.index + hit[0].indexOf(hit[1]), word: hit[1] });
  }

  if (!marks.length) {
    const shedOnly = parseShedBatchQtyLead(ascii);
    if (shedOnly && /^(?:RB|CB|SB|MB|VS)/i.test(shedOnly.batchNumber)) {
      return withGapDirection(
        [
          {
            plant: "",
            variety: "",
            batchNumber: shedOnly.batchNumber,
            qty: shedOnly.qty,
            picks: [],
            shed: shedOnly.shed,
            stockLabel: shedOnly.stockLabel || "",
            nameHint: "",
            raw: ascii,
          },
        ],
        gapDirection
      );
    }
    const batchOnly = parseBatchQtyOnly(ascii);
    if (batchOnly && /^(?:RB|CB|SB|MB|VS)/i.test(batchOnly.batchNumber)) {
      return withGapDirection(
        [
          {
            plant: "",
            variety: "",
            batchNumber: batchOnly.batchNumber,
            qty: batchOnly.qty,
            picks: [],
            shed: "",
            stockLabel: batchOnly.stockLabel || "",
            nameHint: "",
            raw: ascii,
          },
        ],
        gapDirection
      );
    }
    // Variety + sowing date(s) without plant word:
    // "Pandurang 4/12 50", "Pandurang 4/12 50 5/12 10", "पांडुरंग 4/12 50"
    if (/\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?/.test(ascii)) {
      const dateLine = parseFollowChunk("", ascii, 0, {});
      if (dateLine && dateLine.picks?.length && dateLine.variety) {
        return withGapDirection([dateLine], gapDirection);
      }
    }
    // Variety + sowing name (ghregular / gh regular / regular / regular rb / mini jumbo / fresh / old) + qty without plant word:
    // "pandurang regular 123", "pandurang ghregular 50", "pandurang gh regular 50"
    if (
      /(?:gh\s*regular|ghregular|regular|reglar|रेग्युलर|mini\s*jumbo|minijumbo|\bmj\b|मिन[ीि]\s*जम्बो|pingat|पिंगट|fresh|old|जुने|chh?ota\s*cup|छोटा\s*कप|\bcup\b|कप|\bgh\b)/i.test(ascii) &&
      /\d+\s*(?:रोपे|रोपं|plants?)?$/i.test(ascii)
    ) {
      const hintLine = parseFollowChunk("", ascii, 0, {});
      if (hintLine && hintLine.picks?.length && hintLine.variety) {
        return withGapDirection([hintLine], gapDirection);
      }
    }
    // Variety + qty, no plant word: "Pandurang 270", "Vikram-77 180"
    if (/\d+\s*$/.test(ascii)) {
      const qtyLine = parseFollowChunk("", ascii, 0, {});
      const variety = String(qtyLine?.variety || "").trim();
      const named = variety && !/^\d/.test(variety) && !/\s\d/.test(variety);
      if (qtyLine?.picks?.length && named) return withGapDirection([qtyLine], gapDirection);
    }
    return [];
  }

  const chunks = [];
  let leadQty = 0;
  let leadBatch = "";
  let leadShed = "";
  if (marks[0].index > 0) {
    const lead = clean(ascii.slice(0, marks[0].index));
    const onlyQty = lead.match(/^(\d+)\s*(?:रोपे|रोपं|plants?)?$/i);
    const shedLead = parseShedBatchQtyLead(lead);
    if (onlyQty) leadQty = toInt(onlyQty[1]);
    else if (shedLead) {
      leadQty = shedLead.qty;
      leadBatch = shedLead.batchNumber;
      leadShed = shedLead.shed;
    } else if (lead) {
      // "पन्हाळगड टरबुज …" — text before the plant is the shed.
      leadShed = lead;
    }
  }
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index + marks[i].word.length;
    const end = i + 1 < marks.length ? marks[i + 1].index : ascii.length;
    chunks.push({
      plant: marks[i].word,
      text: clean(ascii.slice(start, end)),
      qty: i === 0 ? leadQty : 0,
      batchNumber: i === 0 ? leadBatch : "",
      shed: i === 0 ? leadShed : "",
    });
  }

  // "... 7/11 विशाळगड पपई ..." — shed before the next plant sits on the previous chunk.
  for (let i = 1; i < chunks.length; i++) {
    if (chunks[i].shed) continue;
    const match = chunks[i - 1].text.match(
      /^(.*?)\s+(पन्हाळगड|पन्हालगड|पुरंदर|विशाळगड|विशालगड|कोंढाणा|कोंढाना|सलहेर|panhalgad|panhal|purandar|vishalgad|vishal|kondhana|kondh|salher)\s*$/i
    );
    if (!match) continue;
    chunks[i - 1].text = clean(match[1]);
    chunks[i].shed = clean(match[2]);
  }

  const lines = [];
  for (const chunk of chunks) {
    const line = parseFollowChunk(chunk.plant, chunk.text, chunk.qty, {
      batchNumber: chunk.batchNumber,
      shed: chunk.shed,
    });
    if (line) lines.push(line);
  }
  return withGapDirection(lines, gapDirection);
}

export function parseCrateFollowMessage(text) {
  const raw = String(text || "").trim();
  if (!raw || /\n{3,}/.test(raw)) return null;
  if (/^(?:load|लोड|return|वापस|d|dispatch)\b/i.test(raw)) return null;
  if (looksLikePrimarySlip(raw)) return null;
  if (looksLikeVillageAttendanceMessage(raw)) return null;
  if (looksLikeSowingSlipMessage(raw) || looksLikeSowingExcessRequestMessage(raw)) return null;
  // Keep newlines until after split — clean() would collapse multi-variety messages into one line.
  const asciiRaw = stripBatchQtyPeriods(
    joinThousandCommas(
      splitBatchEllepotLabel(String(devanagariToAsciiDigits(raw) || ""))
        .replace(/[*_`~]/g, "")
        .trim()
    )
  );
  if (!asciiRaw) return null;
  const ascii = clean(asciiRaw);

  const sowing = ascii.match(SOWING_LIST_RE);
  if (sowing) {
    const rest = clean(sowing[1] || "");
    if (!rest) return { kind: "sowing_list", plant: "", variety: "" };
    const split = splitPlantVariety(rest);
    if (!split.variety && split.plant) return { kind: "sowing_list", plant: "", variety: split.plant };
    return { kind: "sowing_list", plant: split.plant, variety: split.variety };
  }

  // One message can load several varieties: comma or new line between them.
  const segments = asciiRaw
    .split(/\n+|,(?=\s*(?:पन्हाळ|पन्हाल|पुरंदर|विशाळ|विशाल|कोंढ|सलहेर|टरब|पपई|केळ|banana|watermelon|papaya|muskmelon|[A-Za-z\u0900-\u097F]))/i)
    .map((part) => clean(part))
    .filter(Boolean);
  const lines = [];
  for (const segment of segments.length ? segments : [ascii]) {
    if (isLoadTotalLine(segment)) continue;
    lines.push(...parseOneCrateFollowSegment(segment));
  }
  if (!lines.length) return null;
  // "पुरंदर 1601 10572" then "312 3504" / "मिक्स 624" stay on the shed named on the first line.
  let shed = "";
  for (const line of lines) {
    const named = String(line?.shed || "").trim();
    if (named) shed = named;
    else if (shed && line?.batchNumber && !line?.plant) line.shed = shed;
  }
  return { kind: "load", lines };
}

const CRATE_WORD_RE = "(?:crates?|krates?|क्रेट्स|क्रेटे|क्रेट|क्रॅट)";

/** "1 19 krate + 106" or "19 क्रेट + 106" → variety, crates, and loose plants. */
function parseCrateAndLooseReply(text) {
  const match = clean(text).match(
    new RegExp(`^(?:(\\d+)\\s+)?(\\d+)\\s*${CRATE_WORD_RE}\\s*\\+\\s*(\\d+)\\s*(?:loose(?:\\s*plants?)?|रोपे|रोप)?$`, "i")
  );
  if (!match) return null;
  const crateCount = toInt(match[2]);
  const loosePlants = toInt(match[3]);
  if (crateCount < 1 && loosePlants < 1) return null;
  return {
    plant: "",
    variety: "",
    varietyIndex: match[1] ? toInt(match[1]) : 0,
    batchNumber: "",
    qty: 0,
    picks: [],
    shed: "",
    crateCount,
    loosePlants,
    raw: clean(text),
  };
}

function normalizeParsedBatchNumber(batchNumber) {
  let batch = clean(batchNumber);
  if (!batch) return "";
  // Bare "पुरंदर 1600 200" → RB 1600
  if (/^\d{2,6}$/.test(batch)) return `RB ${batch}`;
  // Bare "देवगिरी मिक्स 1500" / "mix" → RB Mix
  if (/^(?:mix|मिक्स)$/i.test(batch)) return "RB Mix";
  // "RB मिक्स" / "VS mix" / "SB old"
  const mixPrefixed = batch.match(/^(RB|CB|SB|MB|VS)\s*[_\-]?\s*(?:mix|मिक्स)$/i);
  if (mixPrefixed) return `${mixPrefixed[1].toUpperCase()} Mix`;
  const oldPrefixed = batch.match(/^(RB|CB|SB|MB|VS)\s*[_\-]?\s*(?:old|जुने)$/i);
  if (oldPrefixed) return `${oldPrefixed[1].toUpperCase()} Old`;
  // Bare "SB" / "RB" stays the prefix — WhatsApp asks which SB/RB batch.
  const barePrefix = batch.match(/^(RB|CB|SB|MB|VS)$/i);
  if (barePrefix) return barePrefix[1].toUpperCase();
  // "vs911" / "VS_911" / "VS 911" → VS 911
  const numbered = batch.match(/^(RB|CB|SB|MB|VS)\s*[_\-]?\s*(\d{2,6})$/i);
  if (numbered) return `${numbered[1].toUpperCase()} ${numbered[2]}`;
  return batch;
}

/** "राजगड SB 3800" — batch is only the prefix; pick from SB Mix / SB 128 / … */
export function isBareBatchPrefix(batchNumber) {
  return /^(RB|CB|SB|MB|VS)$/i.test(String(batchNumber || "").trim());
}

function parseShedBatchQtyLead(lead) {
  const parsed = matchShedBatchQty(lead);
  if (!parsed) return null;
  const { shed, batchNumber, qty, stockLabel } = parsed;
  if (!shed || !batchNumber || qty < 1) return null;
  // "kami" / "कमी" / "वाढवा" are gap words, not shed names.
  if (/^(?:kami|कमी|wadhava|wadhva|वाढवा|वाजा|minus|reduce|plus|add)$/i.test(shed)) {
    return null;
  }
  return { shed, batchNumber, qty, stockLabel };
}

/** "मिक्स 120" / "RB Mix 120" / "mix 120" — batch + qty with no shed (gap match). */
function parseBatchQtyOnly(lead) {
  const parsed = matchBatchQtyOnly(lead);
  if (!parsed?.batchNumber || parsed.qty < 1) return null;
  return parsed;
}

function parseFollowChunk(plant, text, leadingQty = 0, extras = {}) {
  let rest = clean(text);
  const picks = [];
  let batchNumber = "";
  let qty = Number(leadingQty) || 0;
  let nameHint = "";
  const banana = isBananaPlantName(plant);

  const batchWord = rest.match(BATCH_WORD_RE);
  if (batchWord) {
    batchNumber = normalizeParsedBatchNumber(batchWord[1]);
    rest = clean(rest.replace(batchWord[0], " "));
  } else {
    // Compact RB1811 / RB_12 / bare मिक्स — not a bare "RB" at the end of "Regular RB".
    const named = rest.match(SHED_BATCH_RE) || rest.match(BATCH_CODE_RE);
    if (named && !/(?:^|\s)(?:regular|रेग्युलर)\s+RB\b/i.test(rest)) {
      batchNumber = normalizeParsedBatchNumber(named[1]);
      rest = clean(rest.replace(named[0], " "));
    }
  }

  rest = rest.replace(
    /(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)\s+(\d+)|(?:ready|रेडी|रेडि)\s+(\d+)/gi,
    (_, date, dateQty, readyQty) => {
      if (readyQty) picks.push({ kind: "ready", qty: toInt(readyQty) });
      else {
        const dateIso = parseLooseSowingDate(date);
        const plants = toInt(dateQty);
        if (dateIso && plants > 0) picks.push({ kind: "date", dateIso, qty: plants });
      }
      return " ";
    }
  );
  // Date alone: "टरबुज प्रचंड 7/11" → that sowing, full remaining qty.
  rest = rest.replace(/(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)(?=\s|$)/g, (date) => {
    const dateIso = parseLooseSowingDate(date);
    if (!dateIso) return date;
    picks.push({ kind: "date", dateIso, qty: 0 });
    return " ";
  });
  rest = clean(rest);

  if (!batchNumber && extras.batchNumber) {
    batchNumber = normalizeParsedBatchNumber(extras.batchNumber);
  }

  // Banana: bare 1600 means RB 1600. Sowing crops: bare 1250 means plant count.
  if (!batchNumber && plant && banana) {
    const bare = rest.match(/(?:^|\s)(\d{2,6})(?=\s|$)/);
    if (bare) {
      batchNumber = `RB ${bare[1]}`;
      rest = clean(rest.replace(bare[0], " "));
    }
  }

  if (!qty) {
    const only = rest.match(/^(.*?)(?:^|\s)(\d{1,6})\s*(?:रोपे|रोपं|plants?)?$/i);
    if (only && !banana) {
      qty = toInt(only[2]);
      rest = clean(only[1] || "");
    } else {
      const trailing = rest.match(/^(\d+)$/);
      if (trailing && (plant || batchNumber)) {
        qty = toInt(trailing[1]);
        rest = "";
      }
    }
  }

  const namedSowing = rest.match(/\b(sowhint[789])\b/i);
  if (namedSowing) {
    nameHint = namedRbSowingHint(namedSowing[1]);
    rest = clean(rest.replace(namedSowing[0], " "));
  }
  if (!nameHint) {
    const stripped = stripFreshOld(rest);
    if (stripped.hint) nameHint = stripped.hint;
    rest = stripped.text;
  }
  // "GH Regular" / "GH" / "Regular RB" / "Regular" / "Mini Jumbo" stays a sowing-name hint; strip it from variety if another word precedes it.
  if (!nameHint) {
    const hintRe =
      /\b((?:gh\s*)?(?:regular|reglar|रेग्युलर)(?:\s+rb)?|ghregular|gh|mini\s*jumbo|minijumbo|\bmj\b|मिन[ीि]\s*जम्बो|pingat|पिंगट|fresh|old)\b|(?:^|\s)(chh?ota\s*cup|छोटा\s*कप|cup|कप)(?=\s|$)/i;
    const hm = rest.match(hintRe);
    if (hm) {
      const word = clean(hm[1] || hm[2]);
      nameHint = /cup|कप/i.test(word)
        ? "cup"
        : /^(?:mj|minijumbo|mini\s*jumbo|मिन[ीि]\s*जम्बो)$/i.test(word)
          ? "mini jumbo"
          : word.replace(/\breglar\b/i, "regular").replace(/\bghregular\b/i, "gh regular");
      const withoutHint = clean(rest.replace(hintRe, " "));
      if (withoutHint) rest = withoutHint;
    }
  }

  const variety = clean(rest.replace(/^\d+$/, ""));
  if (!plant && !batchNumber && !picks.length && !qty) return null;
  if (qty > 0 && !picks.length && !batchNumber && (plant || variety) && !banana) {
    picks.push({ kind: "fifo", qty });
  }
  return {
    plant,
    variety: variety && !/^\d+$/.test(variety) ? variety : "",
    batchNumber,
    qty: batchNumber ? qty : picks.length ? 0 : qty,
    picks,
    nameHint,
    shed: clean(extras.shed || ""),
    raw: clean(`${extras.shed || ""} ${extras.batchNumber || ""} ${plant} ${text}`),
  };
}

const STOCK_NAME_HINT_RE =
  /(?:^|\s)(mini[\s\-]*jumbo|minijumbo|\bmj\b|मिनि[\s\-]*जम्बो|fresh|old|june|जुने|जुना|cup|कप|gh15|15no|gh|jumbo|जम्बो)(?=\s|$)/i;

/** Pull Fresh/Old/Jumbo + optional date out of a stock/sowing list query. */
function splitStockVarietyFilters(raw) {
  let rest = clean(raw);
  let nameHint = "";
  let dateIso = "";
  const dateMatch = rest.match(/(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)/);
  if (dateMatch) {
    dateIso = parseLooseSowingDate(dateMatch[1]) || "";
    if (dateIso) rest = clean(rest.replace(dateMatch[0], " "));
  }
  const hintMatch = rest.match(STOCK_NAME_HINT_RE);
  if (hintMatch) {
    nameHint = clean(hintMatch[1]);
    rest = clean(rest.replace(STOCK_NAME_HINT_RE, " "));
  }
  rest = clean(rest.replace(/\b(?:sowing|sowings|active|all|रोपे)\b/gi, " "));
  return { rest, nameHint, dateIso };
}

function isStockPlantToken(word) {
  return plantWordPattern().test(` ${clean(word)} `);
}

function finalizeStockQuery(rawRest, nameHint = "", dateIso = "") {
  const rest = clean(rawRest);
  if (!rest && !nameHint && !dateIso) return null;
  if (!rest) return { plant: "", variety: "", nameHint, dateIso };
  const { plant, variety } = splitPlantVariety(rest);
  // "wm" / "watermelon" / "टरबूज" alone → plant stock for that crop
  if (!variety && plant && isStockPlantToken(plant)) {
    return { plant, variety: "", nameHint, dateIso };
  }
  // "impact" alone → variety across plants
  if (!variety && plant) return { plant: "", variety: plant, nameHint, dateIso };
  if (plant && !isStockPlantToken(plant)) {
    return { plant: "", variety: rest, nameHint, dateIso };
  }
  return { plant, variety, nameHint, dateIso };
}

export function parseStockListQuery(text) {
  const ascii = clean(devanagariToAsciiDigits(text));
  if (!ascii) return null;
  const sowingOnly = ascii.match(SOWING_LIST_RE);
  if (sowingOnly) {
    const { rest, nameHint, dateIso } = splitStockVarietyFilters(sowingOnly[1] || "");
    if (!rest && !nameHint && !dateIso) return { plant: "", variety: "", nameHint: "", dateIso: "" };
    return (
      finalizeStockQuery(rest, nameHint, dateIso) || {
        plant: "",
        variety: "",
        nameHint,
        dateIso,
      }
    );
  }
  // "stock impact" / "list stock wm"
  const lead = ascii.match(/^(?:list\s+)?(?:stock|stocks|स्टॉक|स्टोक)\s+(.+)$/i);
  // "impact stock" / "wm stock" — same list
  const trail = !lead ? ascii.match(/^(.+?)\s+(?:stock|stocks|स्टॉक|स्टोक)\s*$/i) : null;
  const blob = lead?.[1] || trail?.[1];
  if (!blob) return null;
  const { rest, nameHint, dateIso } = splitStockVarietyFilters(blob);
  return finalizeStockQuery(rest, nameHint, dateIso);
}

export function parseLoadEditReply(text) {
  const ascii = clean(joinThousandCommas(devanagariToAsciiDigits(text)));
  if (!ascii) return null;
  if (CANCEL_RE.test(ascii)) return { action: "cancel" };

  let m = ascii.match(KAMI_RE);
  if (m) {
    const rest = clean(ascii.replace(KAMI_RE, " "));
    return { action: "reduce", qty: toInt(m[1]), hint: rest };
  }
  m = ascii.match(WAJA_RE);
  if (m) {
    const rest = clean(ascii.replace(WAJA_RE, " "));
    return { action: "increase", qty: toInt(m[1]), hint: rest };
  }
  return null;
}

export function datesMatchLoose(isoOrDmy, lineDateIso) {
  if (!lineDateIso) return false;
  const a = String(isoOrDmy || "").trim();
  if (!a) return false;
  // Normalize DD/MM/YYYY or YYYY-MM-DD or Date
  let iso = "";
  const slash = a.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (slash) iso = inferIsoDate(slash[1], slash[2], slash[3]);
  else if (/^\d{4}-\d{2}-\d{2}/.test(a)) iso = a.slice(0, 10);
  else {
    const d = new Date(a);
    if (!Number.isNaN(d.getTime())) iso = d.toISOString().slice(0, 10);
  }
  if (!iso) return false;
  // Compare MM-DD always; year soft-match
  return iso.slice(5) === lineDateIso.slice(5) || iso === lineDateIso;
}
