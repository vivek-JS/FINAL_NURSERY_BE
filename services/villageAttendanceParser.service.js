/**
 * Parser for Marathi / English WhatsApp village-wise attendance messages.
 *
 * Categories:
 *   गड / secondary — village ladies + मुले; Gad/Shed required
 *   प्रायमरी / primary — village ladies; Gad/Shed optional
 *   मोठी मुले व मशीन — village मुले + मशीन लेडीज; Gad/Shed not required
 */

import { looksLikeWorkOfMessage } from "./workOfWhatsappSlipParser.service.js";

const DATE_RE = /(?:दिनांक|date)?\s*[-–:=]?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const PRIMARY_HEADER_RE = /^\s*(?:प्रायमरी|primary)(?=$|[\s\-–:=.])/i;
const SECONDARY_HEADER_RE = /^\s*(?:गड|secondary|सेकंडरी)(?=$|[\s\-–:=.])/i;
/** मोठी मुले व मशीन / mothi mule + machine — gad shed labor category */
const MOTHI_MULE_HEADER_RE =
  /^\s*(?:मोठ[ीी]\s*मुले\s*(?:व|&|आणि)?\s*मश[ीी]न|mothi\s*mule(?:\s*(?:and|&|v)?\s*machin\w*)?|machine\s*(?:and|&)?\s*mothi)/i;
const TOTAL_LADIES_AFTER_RE =
  /(?:एकूण|ऐकुण|ऐकून|total)\s*[-–:=.]?\s*(\d+)\s*(?:लेड[ीि][जसज़]\u093C?|ladies)/i;
const TOTAL_LADIES_BEFORE_RE =
  /(?:एकूण|ऐकुण|ऐकून|total)\s*(?:लेड[ीि][जसज़]\u093C?|ladies)\s*[-–:=.]*\s*(\d+)/i;
const MACHINE_LADIES_RE =
  /मश[ीी]न\s*(?:लेड[ीि][जसज़]\u093C?|ladies)\s*[-–:=.]*\s*(\d+)/i;
const TOTAL_MULE_RE =
  /(?:एकूण|ऐकुण|ऐकून|total)\s*(?:मुले|gents|जेन्ट्स|बॉय|boys)\s*[-–:=.]*\s*(\d+)/i;
const GENTS_RE = /(?:^|\s)(?:मुले|gents|जेन्ट्स|बॉय|boys)\s*[-–:=.]*\s*(\d+)/i;
const VILLAGE_LINE_RE = /^\s*(?:\d{1,2}\s*[/.):-]\s*)?([^\d\-–:=.]+?)\s*(?:[-–:=.]+\s*|\s+)(\d{1,4})\s*$/;
const SKIP_KEY_RE =
  /^(?:एकूण|ऐकुण|ऐकून|total|टोटल|लेड[ीि][जसज़]\u093C?|ladies|मुले|gents|जेन्ट्स|स्टार्ट|स्टॉप|start|stop|आज|दिनांक|date|batch|r[123]|प्रायमरी|primary|गड|secondary|मोठ[ीी]\s*मुले|मश[ीी]न|हजेरी)$/i;
/** Shed plant-stock lines such as "देवगिरी मिक्स 1704" or "प्रतापगड SB 1680". */
const SHED_STOCK_NAME_RE = /(?:मिक्स|\bmix\b|(?:^|\s)(?:SB|RB|CB|MB|VS)(?:\s|$))/i;
/** Social / farmer-visit stats that are not worker attendance. */
const NON_ATTENDANCE_NAME_RE =
  /(?:यूट्यूब|youtube|सब्सक्रिप्शन|subscription|फेसबुक|facebook|इंस्टाग्राम|instagram|इंस्टा|\binsta\b|शेतकरी)/i;
/** Per-village worker counts stay small; plant-stock lines are hundreds or thousands. */
const MAX_VILLAGE_WORKER_COUNT = 80;

function parseDate(text) {
  const m = String(text || "").match(DATE_RE);
  if (!m) return null;
  const dd = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  let yy = parseInt(m[3], 10);
  if (yy < 100) yy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

export function isAttendanceVillageName(name) {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  if (n.length < 2) return false;
  if (SKIP_KEY_RE.test(n)) return false;
  if (MOTHI_MULE_HEADER_RE.test(n)) return false;
  if (SHED_STOCK_NAME_RE.test(n)) return false;
  if (NON_ATTENDANCE_NAME_RE.test(n)) return false;
  return true;
}

export function isAttendanceVillageCount(count) {
  const n = Number(count);
  return Number.isFinite(n) && n >= 0 && n <= MAX_VILLAGE_WORKER_COUNT;
}

export function filterAttendanceVillages(villages) {
  return (Array.isArray(villages) ? villages : [])
    .map((v) => ({
      villageName: String(v?.villageName || "").replace(/\s+/g, " ").trim(),
      count: Math.max(0, Math.floor(Number(v?.count) || 0)),
    }))
    .filter((v) => isAttendanceVillageName(v.villageName) && isAttendanceVillageCount(v.count));
}

export function isJunkVillageAttendanceRecord(record) {
  const raw = Array.isArray(record?.villages) ? record.villages : [];
  if (!raw.length) return false;
  return filterAttendanceVillages(raw).length === 0;
}

export function parseVillageAttendanceMessage(text) {
  const raw = String(text || "").trim();
  const lines = raw.split(/\r?\n/);
  const date = parseDate(raw);

  const villages = [];
  let totalLadies = 0;
  let totalGents = 0;
  let machineLadies = 0;
  let totalMule = 0;
  let hasLadiesFooter = false;
  let hasMuleFooter = false;
  let hasMachineLadies = false;
  let gadName = "";
  let section = "secondary";
  let category = ""; // "" | "gad" | "mothi_mule_machine"

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (MOTHI_MULE_HEADER_RE.test(trimmed)) {
      category = "mothi_mule_machine";
      section = "machine";
      continue;
    }

    if (PRIMARY_HEADER_RE.test(trimmed)) {
      section = "primary";
      category = category === "mothi_mule_machine" ? category : "";
      const rest = trimmed.replace(PRIMARY_HEADER_RE, "").replace(/^[-–:=.\s]+/, "").trim();
      if (rest && !gadName) gadName = rest;
      continue;
    }

    if (SECONDARY_HEADER_RE.test(trimmed)) {
      section = "secondary";
      if (category !== "mothi_mule_machine") category = "gad";
      const rest = trimmed.replace(SECONDARY_HEADER_RE, "").replace(/^[-–:=.\s]+/, "").trim();
      if (rest && !gadName) gadName = rest;
      continue;
    }

    const ml = trimmed.match(MACHINE_LADIES_RE);
    if (ml) {
      machineLadies = parseInt(ml[1], 10) || 0;
      hasMachineLadies = true;
      continue;
    }

    const mule = trimmed.match(TOTAL_MULE_RE);
    if (mule) {
      totalMule = parseInt(mule[1], 10) || 0;
      totalGents = totalMule;
      hasMuleFooter = true;
      continue;
    }

    const tl = trimmed.match(TOTAL_LADIES_BEFORE_RE) || trimmed.match(TOTAL_LADIES_AFTER_RE);
    if (tl) {
      totalLadies = parseInt(tl[1], 10) || 0;
      hasLadiesFooter = true;
      continue;
    }

    const gt = trimmed.match(GENTS_RE);
    if (gt && !/\([^)]*\)/.test(trimmed) && !TOTAL_MULE_RE.test(trimmed)) {
      totalGents = parseInt(gt[1], 10) || 0;
      totalMule = totalGents;
      hasMuleFooter = true;
      continue;
    }

    const core = trimmed.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const vm = core.match(VILLAGE_LINE_RE);
    if (vm) {
      const name = vm[1].replace(/\s+/g, " ").trim();
      const count = parseInt(vm[2], 10) || 0;
      if (isAttendanceVillageName(name) && isAttendanceVillageCount(count)) {
        villages.push({ villageName: name, count });
      }
    }
  }

  const villageSum = villages.reduce((s, v) => s + v.count, 0);

  if (category === "mothi_mule_machine") {
    // Village rows are मोठी मुले counts; machine ladies are separate.
    if (!hasMuleFooter && villageSum > 0) totalMule = villageSum;
    totalGents = totalMule;
    totalLadies = hasMachineLadies ? machineLadies : 0;
  } else if (!hasLadiesFooter && villageSum > 0) {
    totalLadies = villageSum;
  }

  // Default: village slips without a header are गड attendance.
  if (!category && section === "secondary" && villages.length) {
    category = "gad";
  }

  const totalWorkers = totalLadies + totalGents;

  return {
    date,
    section,
    category,
    /** गड and मोठी मुले व मशीन — Gad/Shed optional (not required). */
    gadRequired: false,
    gadName,
    villages,
    villageSum,
    totalLadies,
    totalGents,
    totalMule,
    machineLadies,
    totalWorkers,
  };
}

export function looksLikeVillageAttendanceMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 15) return false;
  if (looksLikeWorkOfMessage(raw)) return false;
  if (/\bR[123]\s*[-–:=]\s*\d+/i.test(raw)) return false;
  if (/सोईंग|सॉइंग|pkt|पाकीट|आजची\s*लागवड/i.test(raw)) return false;
  if (NON_ATTENDANCE_NAME_RE.test(raw) && !/हजेरी|लेड[ीि][जसज़]|ladies|प्रायमरी|primary|गड/i.test(raw)) {
    return false;
  }
  const parsed = parseVillageAttendanceMessage(raw);
  const hasFooter =
    TOTAL_LADIES_BEFORE_RE.test(raw) ||
    TOTAL_LADIES_AFTER_RE.test(raw) ||
    GENTS_RE.test(raw);
  const hasHeader =
    PRIMARY_HEADER_RE.test(raw) ||
    SECONDARY_HEADER_RE.test(raw) ||
    MOTHI_MULE_HEADER_RE.test(raw) ||
    /हजेरी|शेड\s*no/i.test(raw);
  return parsed.villages.length >= 2 && (hasFooter || hasHeader || parsed.villages.length >= 4);
}
