/**
 * Identifies and parses Marathi / mixed-language sowing slips from WhatsApp.
 * Pure regex parser + PlantCms catalog matcher + optional Gemini JSON fallback.
 */

import { generateJson, GeminiType as Type } from "./gemini.service.js";
import { looksLikeWorkOfMessage } from "./workOfWhatsappSlipParser.service.js";

const DATE_RE = /(?:दिनांक|दिनाक|date)?\s*[:\-–]?\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/i;
const DATE_HEADER_RE = /^\s*(?:दिनांक|दिनाक|date)\s*[:\-–—]?\s*\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}\s*$/i;
const ITEM_LINE_RE = /^\s*(\d+)\s*[).:\-]\s*(.+)$/;
const VARIETY_QTY_RE = /^(.+?)\s*[-–—]\s*(\d[\d,]*)\s*$/;
const SOWING_RECORD_HEADER_RE = /^\s*sowing\s*record\b/i;
const LABOUR_LADIES_RE = /(?:लेड[ीि][जज़]\u093C?|ladies)\s*[:\-–]?\s*(\d+)/i;
const LABOUR_GENTS_RE = /(?:gents|जेन्ट्स|जेंट्स|पुरुष)\s*[:\-–]?\s*(\d+)/i;
const START_TIME_RE = /(?:स्टार्ट\s*(?:टाइम|टाईम)|start\s*time)\s*[:\-–]?\s*(\d{1,2})\s*[:.]\s*(\d{2})/i;
const STOP_TIME_RE = /(?:स्ट[ॉा][ॅ]?प\s*(?:टाइम|टाईम)|stop\s*time)\s*[:\-–]?\s*(\d{1,2})\s*[:.]\s*(\d{2})/i;
const TOTAL_RE = /(?:आज\s*टोटल|एकूण|total)\s*[:\-–]?\s*(\d[\d,]*)/i;
const SOW_FOOTER_RE = /(?:सोईंग|सोइंग|सॉइंग|पेरणी|लेड[ीि][जज़]\u093C?|gents|स्टार्ट\s*(?:टाइम|टाईम)|स्ट[ॉा][ॅ]?प\s*(?:टाइम|टाईम)|पाकिट|पाकीट|\bpkt\b)/i;

const CROP_ALIASES = {
  टरबूज: "watermelon",
  टरबुज: "watermelon",
  watermelon: "watermelon",
  खरबूज: "muskmelon",
  खरबुज: "muskmelon",
  muskmelon: "muskmelon",
  पपई: "papaya",
  papaya: "papaya",
  टोमॅटो: "tomato",
  tomato: "tomato",
  मिरची: "chilli",
  chilli: "chilli",
  वांगी: "brinjal",
  brinjal: "brinjal",
  कोबी: "cabbage",
  cabbage: "cabbage",
  फ्लॉवर: "cauliflower",
  cauliflower: "cauliflower",
  झेंडू: "marigold",
  marigold: "marigold",
  केळी: "banana",
  banana: "banana",
};

const VARIETY_ALIASES = {
  गणराज: ["ganraj", "ganaraj"],
  भुजंग: ["bhujang"],
  हनी: ["honey"],
  शेरशहा: ["shershah", "shershaha", "sher shah"],
  सिंभा: ["simbha", "simba"],
  मॅक्स: ["maxx", "max"],
  लायलपुर: ["layalpur", "layal pur"],
  प्रचंड: ["prachand"],
  रेडकिंग: ["redking", "red king"],
  सागर: ["sagar"],
  शुगरबेबी: ["sugar baby", "sugarbaby"],
  मधुबाला: ["madhubala"],
};

function norm(s) {
  return String(s || "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

function compactKey(s) {
  return norm(s).replace(/\s+/g, "");
}

/** Sowing-group papaya lines name the variety only: "Vikram 77 - 23400", "15 नंबर - 61,200". */
export function mapPapayaVarietyLabel(label) {
  const key = compactKey(label);
  if (key === "w46") return { rawCrop: "papaya", rawVariety: "W-46" };
  if (
    key === "15नंबर" ||
    key === "15नम्बर" ||
    key === "15number" ||
    key === "१५नंबर" ||
    key === "pandurang" ||
    key === "पांडुरंग" ||
    key === "पाण्डुरंग"
  ) {
    return { rawCrop: "papaya", rawVariety: "Pandurang" };
  }
  if (key === "vikram77" || key === "विक्रम77") return { rawCrop: "papaya", rawVariety: "Vikram 77" };
  if (
    key === "redlady" ||
    key === "redlady786" ||
    key === "786" ||
    key === "रेडलेडी" ||
    key === "रेडलेडी786"
  ) {
    return { rawCrop: "papaya", rawVariety: "Red Lady" };
  }
  if (
    key === "सुपरसन" ||
    key === "सुपरसनराइज" ||
    key === "सुपरसनराईज" ||
    key === "superson" ||
    key === "supersunrise" ||
    key === "supersonrise"
  ) {
    return { rawCrop: "papaya", rawVariety: "Superson" };
  }
  return { rawCrop: "papaya", rawVariety: String(label || "").trim() };
}

const SOWING_WORD = "(?:सोविंग|सोईंग|सोइंग|सॉइंग|sowing)";
const CROP_SOWING_QTY_VARIETY_RE = new RegExp(
  `^\\s*(?:(पपई|papaya)\\s*)?${SOWING_WORD}\\s*[-–—:]?\\s*(\\d[\\d,]*)\\s+(.+?)\\s*$`,
  "i"
);
const PAPAYA_CROP_QTY_VARIETY_RE =
  /^\s*(पपई|papaya)\s*[-–—:]?\s*(\d[\d,]*)\s+(.+?)\s*$/i;

function isMetaLine(trimmed) {
  if (parseCropSowingQtyVarietyLine(trimmed) || parsePapayaCropQtyVarietyLine(trimmed)) {
    return false;
  }
  return (
    DATE_HEADER_RE.test(trimmed) ||
    LABOUR_LADIES_RE.test(trimmed) ||
    LABOUR_GENTS_RE.test(trimmed) ||
    START_TIME_RE.test(trimmed) ||
    STOP_TIME_RE.test(trimmed) ||
    TOTAL_RE.test(trimmed) ||
    /टोटल|एकूण|\btotal\b|सोविंग|सोईंग|सोइंग|सॉइंग|पेरणी/i.test(trimmed)
  );
}

function papayaItemFromQtyVariety(plantsRaw, varietyRaw, rawLine) {
  const plantsSowed = Number(String(plantsRaw || "").replace(/,/g, ""));
  if (!Number.isFinite(plantsSowed) || plantsSowed <= 0) return null;
  const mapped = mapPapayaVarietyLabel(String(varietyRaw || "").trim());
  if (!mapped.rawVariety) return null;
  return {
    rawCrop: mapped.rawCrop,
    rawVariety: mapped.rawVariety,
    plantsSowed,
    packetsUsed: null,
    rawLine: String(rawLine || "").trim(),
  };
}

/** Papaya sowing lines: "पपई सोविंग - 60,720 15 नंबर". */
function parseCropSowingQtyVarietyLine(trimmed) {
  const match = String(trimmed || "").match(CROP_SOWING_QTY_VARIETY_RE);
  if (!match) return null;
  return papayaItemFromQtyVariety(match[2], match[3], trimmed);
}

/** Papaya crop lines without a sowing word: "पपई - 60720 15 नंबर". */
function parsePapayaCropQtyVarietyLine(trimmed) {
  const match = String(trimmed || "").match(PAPAYA_CROP_QTY_VARIETY_RE);
  if (!match) return null;
  return papayaItemFromQtyVariety(match[2], match[3], trimmed);
}

/** True for sowing-slip papaya lines whose qty sits before the variety. */
export function isPapayaSowingQtyVarietyLine(trimmed) {
  return Boolean(parseCropSowingQtyVarietyLine(trimmed) || parsePapayaCropQtyVarietyLine(trimmed));
}

function parseVarietyQtyLine(trimmed) {
  if (isMetaLine(trimmed)) return null;
  const match = String(trimmed || "").match(VARIETY_QTY_RE);
  if (!match) return null;
  const plantsSowed = Number(match[2].replace(/,/g, ""));
  if (!Number.isFinite(plantsSowed) || plantsSowed <= 0) return null;
  const mapped = mapPapayaVarietyLabel(match[1].trim());
  if (!mapped.rawVariety) return null;
  return {
    rawCrop: mapped.rawCrop,
    rawVariety: mapped.rawVariety,
    plantsSowed,
    packetsUsed: null,
    rawLine: String(trimmed || "").trim(),
  };
}

function to24h(hRaw, mRaw) {
  let h = Number(hRaw);
  const m = Number(mRaw);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  // Nursery daytime convention: 1:00–6:59 → PM (13:00–18:59); 7:00–12:59 stays as-is
  if (h >= 1 && h <= 6) h += 12;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parseSowDate(text) {
  const m = String(text || "").match(DATE_RE);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  let yyyy = Number(m[3]);
  if (yyyy < 100) yyyy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yyyy < 2020 || yyyy > 2100) return null;
  return `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

export function parsePacketsFromText(str) {
  const s = String(str || "");
  if (/अर्ध[ेा]\s*(?:पाकिट|पाकीट|pkt)/i.test(s) || /\bhalf\s*pkt\b/i.test(s)) {
    return 0.5;
  }
  if (/पाव\s*(?:पाकिट|पाकीट|pkt)/i.test(s)) return 0.25;
  if (/पाऊण\s*(?:पाकिट|पाकीट|pkt)/i.test(s)) return 0.75;
  // Sum every "N pkt" token: "20000 सीड्स चे 3.5 pkt व 1000 सीड्स चे 1 pkt" → 4.5
  const re = /(\d+(?:\.\d+)?)\s*(?:pkt|pkts|packet|packets|पाकिट|पाकीट)/gi;
  let total = null;
  for (const m of s.matchAll(re)) {
    total = (total ?? 0) + Number(m[1]);
  }
  // "20000 सीड्स चे 1व 10000 सीड्स चे 3 pkt" — the 1 before व is also a packet.
  const conj = /(\d+(?:\.\d+)?)\s*व(?=\s|\d|$)/gi;
  for (const m of s.matchAll(conj)) {
    total = (total ?? 0) + Number(m[1]);
  }
  return total;
}

function parseSingleItemBody(rawBody) {
  const body = String(rawBody || "").trim();
  const parenIdx = body.indexOf("(");
  const mainPart = parenIdx >= 0 ? body.slice(0, parenIdx).trim() : body;
  const parenPart = parenIdx >= 0 ? body.slice(parenIdx) : "";
  const packetsUsed = parsePacketsFromText(parenPart) ?? parsePacketsFromText(body);

  // Expected patterns: "टरबूज - 18900 शेरशहा", "टरबूज- 8820 गणराज", "खरबूज -34272 हनी"
  const m = mainPart.match(/^([^\d\-–:]+?)\s*[\-–:]?\s*(\d[\d,]*)\s*(.*)$/);
  if (!m) return null;
  const rawCrop = m[1].trim();
  const plantsSowed = Number(m[2].replace(/,/g, ""));
  const rawVariety = m[3]
    .replace(/(\d+(?:\.\d+)?)\s*(?:pkt|pkts|packet|packets|पाकिट|पाकीट)/gi, "")
    .replace(/[()]/g, "")
    .trim();

  if (!rawCrop || !Number.isFinite(plantsSowed) || plantsSowed <= 0) return null;
  return { rawCrop, rawVariety, plantsSowed, packetsUsed, rawLine: body };
}

/**
 * Gate 2: Fast fingerprint — works even without "सोईंग केली" or "आज टोटल".
 */
export function looksLikeSowingSlipMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 15) return false;
  // Daily work diary and आजची लागवड are separate slips.
  if (looksLikeWorkOfMessage(raw)) return false;
  if (/आजची\s*लागवड/i.test(raw) && /\bR[123]\s*[-–:=]\s*\d+/i.test(raw)) return false;
  const lines = raw.split(/\r?\n/);
  let itemCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(ITEM_LINE_RE);
    if (
      (m && parseSingleItemBody(m[2])) ||
      parseCropSowingQtyVarietyLine(trimmed) ||
      parsePapayaCropQtyVarietyLine(trimmed) ||
      parseVarietyQtyLine(trimmed)
    ) {
      itemCount += 1;
    }
  }
  if (itemCount === 0) return false;
  // Explicit marker: first line "Sowing Record" (any sender in the sowing group)
  if (SOWING_RECORD_HEADER_RE.test(lines[0] || "")) return true;
  const hasDate = Boolean(parseSowDate(raw));
  const hasFooter = SOW_FOOTER_RE.test(raw);
  return hasDate || hasFooter || itemCount >= 2;
}

/**
 * Deterministic regex parser for Marathi / English sowing slips.
 */
export function parseSowingSlipRegex(text) {
  const raw = String(text || "");
  if (looksLikeWorkOfMessage(raw) || (/आजची\s*लागवड/i.test(raw) && /\bR[123]\s*[-–:=]\s*\d+/i.test(raw))) {
    return {
      sowDate: null,
      items: [],
      laboursLadies: 0,
      laboursGents: 0,
      machineStartTime: null,
      machineEndTime: null,
      reportedTotal: null,
      calculatedTotal: 0,
    };
  }
  const lines = raw.split(/\r?\n/);
  const items = [];
  let lastItem = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const itemMatch = trimmed.match(ITEM_LINE_RE);
    if (itemMatch) {
      const parsed = parseSingleItemBody(itemMatch[2]);
      if (parsed) {
        items.push(parsed);
        lastItem = parsed;
        continue;
      }
    }

    const cropSowingLine = parseCropSowingQtyVarietyLine(trimmed);
    if (cropSowingLine) {
      items.push(cropSowingLine);
      lastItem = cropSowingLine;
      continue;
    }

    const papayaCropLine = parsePapayaCropQtyVarietyLine(trimmed);
    if (papayaCropLine) {
      items.push(papayaCropLine);
      lastItem = papayaCropLine;
      continue;
    }

    const varietyLine = parseVarietyQtyLine(trimmed);
    if (varietyLine) {
      items.push(varietyLine);
      lastItem = varietyLine;
      continue;
    }

    // Continuation line for packets (e.g. "(18.5 pkt" on next line)
    if (lastItem && lastItem.packetsUsed == null && /^\(/.test(trimmed)) {
      const pkt = parsePacketsFromText(trimmed);
      if (pkt != null) {
        lastItem.packetsUsed = pkt;
        lastItem.rawLine = `${lastItem.rawLine} ${trimmed}`;
        continue;
      }
    }

    if (
      LABOUR_LADIES_RE.test(trimmed) ||
      LABOUR_GENTS_RE.test(trimmed) ||
      START_TIME_RE.test(trimmed) ||
      STOP_TIME_RE.test(trimmed) ||
      TOTAL_RE.test(trimmed)
    ) {
      lastItem = null;
    }
  }

  const ladiesM = raw.match(LABOUR_LADIES_RE);
  const gentsM = raw.match(LABOUR_GENTS_RE);
  const startM = raw.match(START_TIME_RE);
  const stopM = raw.match(STOP_TIME_RE);
  const totalM = raw.match(TOTAL_RE);

  const calculatedTotal = items.reduce((s, it) => s + (Number(it.plantsSowed) || 0), 0);

  return {
    sowDate: parseSowDate(raw),
    items,
    laboursLadies: ladiesM ? Number(ladiesM[1]) : 0,
    laboursGents: gentsM ? Number(gentsM[1]) : 0,
    machineStartTime: startM ? to24h(startM[1], startM[2]) : null,
    machineEndTime: stopM ? to24h(stopM[1], stopM[2]) : null,
    reportedTotal: totalM ? Number(totalM[1].replace(/,/g, "")) : null,
    calculatedTotal,
  };
}

/**
 * Match raw Marathi/English crop & variety against PlantCms catalog.
 * @param {Array<{ _id: any, name: string, subtypes: Array<{ _id: any, name: string, plantReadyDays?: number }> }>} catalog
 */
export function resolvePlantAndSubtype(rawCrop, rawVariety, catalog = []) {
  const cropKey = norm(rawCrop);
  const mappedCrop = CROP_ALIASES[cropKey] || cropKey;
  if (mappedCrop === "papaya") {
    rawVariety = mapPapayaVarietyLabel(rawVariety).rawVariety;
  }

  const plant = catalog.find((p) => {
    const pn = norm(p.name);
    return pn === mappedCrop || pn.includes(mappedCrop) || mappedCrop.includes(pn);
  });
  if (!plant) return { plant: null, subtype: null };

  const varKey = norm(rawVariety);
  if (!varKey) return { plant, subtype: null };

  const candidates = [varKey, ...(VARIETY_ALIASES[varKey] || [])].map(norm);
  const subtypes = plant.subtypes || [];

  let subtype = subtypes.find((st) => candidates.includes(norm(st.name)));
  if (!subtype) {
    subtype = subtypes.find((st) => {
      const sn = norm(st.name);
      return candidates.some((c) => c.length >= 3 && (sn.includes(c) || c.includes(sn)));
    });
  }
  if (!subtype) {
    subtype = subtypes.find((st) => candidates.some((c) => compactKey(c) === compactKey(st.name)));
  }
  return { plant, subtype: subtype || null };
}

/**
 * Parse slip + resolve against PlantCms catalog, with Gemini JSON fallback
 * if any variety or packet count is unresolved.
 */
export async function parseSowingSlipWithCatalog(text, catalog = [], { useAiFallback = true } = {}) {
  const base = parseSowingSlipRegex(text);
  const resolvedItems = base.items.map((item) => {
    const { plant, subtype } = resolvePlantAndSubtype(item.rawCrop, item.rawVariety, catalog);
    return {
      ...item,
      plantId: plant ? String(plant._id) : null,
      plantName: plant?.name || item.rawCrop,
      subtypeId: subtype ? String(subtype._id) : null,
      subtypeName: subtype?.name || item.rawVariety,
      plantReadyDays: Number(subtype?.plantReadyDays) || null,
    };
  });

  const needsAi =
    useAiFallback &&
    Boolean(process.env.GEMINI_API_KEY) &&
    resolvedItems.some((it) => !it.plantId || !it.subtypeId || it.packetsUsed == null);

  if (!needsAi) {
    return { ...base, items: resolvedItems };
  }

  try {
    const catalogSummary = catalog
      .map((p) => `${p.name}: ${(p.subtypes || []).map((s) => s.name).join(", ")}`)
      .join("\n");

    const prompt = [
      "Map these Marathi/English nursery sowing slip lines to the exact Plant and Subtype names from the catalog below.",
      "Also extract packetsUsed as a number (e.g. 'अर्धे पाकीट' = 0.5, '18पाकिट' = 18).",
      "",
      "CATALOG:",
      catalogSummary,
      "",
      "MESSAGE:",
      text,
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              index: { type: Type.INTEGER },
              plantName: { type: Type.STRING },
              subtypeName: { type: Type.STRING },
              packetsUsed: { type: Type.NUMBER },
            },
            required: ["index", "plantName", "subtypeName"],
          },
        },
      },
      required: ["items"],
    };

    const ai = await generateJson(prompt, schema);
    for (const row of ai?.items || []) {
      const idx = Number(row.index) - 1;
      if (idx < 0 || idx >= resolvedItems.length) continue;
      const target = resolvedItems[idx];
      if (!target.plantId || !target.subtypeId) {
        const { plant, subtype } = resolvePlantAndSubtype(row.plantName, row.subtypeName, catalog);
        if (plant) {
          target.plantId = String(plant._id);
          target.plantName = plant.name;
        }
        if (subtype) {
          target.subtypeId = String(subtype._id);
          target.subtypeName = subtype.name;
          target.plantReadyDays = Number(subtype.plantReadyDays) || null;
        }
      }
      if (target.packetsUsed == null && Number.isFinite(Number(row.packetsUsed))) {
        target.packetsUsed = Number(row.packetsUsed);
      }
    }
  } catch (err) {
    console.warn("[SowingSlipParser] Gemini fallback failed:", err?.message || err);
  }

  return { ...base, items: resolvedItems };
}
