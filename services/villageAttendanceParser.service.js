/**
 * Parser for Marathi / English WhatsApp village-wise attendance messages
 * for both Primary (प्रायमरी) and Secondary Gad (गड).
 */

const DATE_RE = /(?:दिनांक|date)?\s*[-–:=]?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const PRIMARY_HEADER_RE = /^\s*(?:प्रायमरी|primary)(?=$|[\s\-–:=.])/i;
const SECONDARY_HEADER_RE = /^\s*(?:गड|secondary|सेकंडरी)(?=$|[\s\-–:=.])/i;
const TOTAL_LADIES_AFTER_RE = /(?:एकूण|ऐकुण|ऐकून|total)?\s*[-–:=.]?\s*(\d+)\s*(?:लेड[ीि][जसज़]\u093C?|ladies)/i;
const TOTAL_LADIES_BEFORE_RE = /(?:एकूण|ऐकुण|ऐकून|total)?\s*(?:लेड[ीि][जसज़]\u093C?|ladies)\s*[-–:=.]*\s*(\d+)/i;
const GENTS_RE = /(?:मुले|gents|जेन्ट्स|बॉय|boys)\s*[-–:=.]*\s*(\d+)/i;
const VILLAGE_LINE_RE = /^\s*(?:\d{1,2}\s*[/.):-]\s*)?([^\d\-–:=.]+?)\s*(?:[-–:=.]+\s*|\s+)(\d{1,4})\s*$/;
const SKIP_KEY_RE = /^(?:एकूण|ऐकुण|ऐकून|total|लेड[ीि][जसज़]\u093C?|ladies|मुले|gents|जेन्ट्स|स्टार्ट|स्टॉप|start|stop|आज|दिनांक|date|batch|r[123]|प्रायमरी|primary|गड|secondary)$/i;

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

export function parseVillageAttendanceMessage(text) {
  const raw = String(text || "").trim();
  const lines = raw.split(/\r?\n/);
  const date = parseDate(raw);

  const villages = [];
  let totalLadies = 0;
  let totalGents = 0;
  let gadName = "";
  let section = "secondary";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (PRIMARY_HEADER_RE.test(trimmed)) {
      section = "primary";
      const rest = trimmed.replace(PRIMARY_HEADER_RE, "").replace(/^[-–:=.\s]+/, "").trim();
      if (rest && !gadName) gadName = rest;
      continue;
    }

    if (SECONDARY_HEADER_RE.test(trimmed)) {
      section = "secondary";
      const rest = trimmed.replace(SECONDARY_HEADER_RE, "").replace(/^[-–:=.\s]+/, "").trim();
      if (rest && !gadName) gadName = rest;
      continue;
    }

    const tl = trimmed.match(TOTAL_LADIES_BEFORE_RE) || trimmed.match(TOTAL_LADIES_AFTER_RE);
    if (tl) {
      totalLadies = parseInt(tl[1], 10) || 0;
      continue;
    }

    const gt = trimmed.match(GENTS_RE);
    if (gt && !/\([^)]*\)/.test(trimmed)) {
      totalGents = parseInt(gt[1], 10) || 0;
      continue;
    }

    const core = trimmed.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const vm = core.match(VILLAGE_LINE_RE);
    if (vm) {
      const name = vm[1].replace(/\s+/g, " ").trim();
      const count = parseInt(vm[2], 10) || 0;
      if (name.length >= 2 && !SKIP_KEY_RE.test(name)) {
        villages.push({ villageName: name, count });
      }
    }
  }

  const villageSum = villages.reduce((s, v) => s + v.count, 0);
  if (!totalLadies && villageSum > 0) totalLadies = villageSum;
  const totalWorkers = totalLadies + totalGents;

  return {
    date,
    section,
    gadName,
    villages,
    villageSum,
    totalLadies,
    totalGents,
    totalWorkers,
  };
}

export function looksLikeVillageAttendanceMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 15) return false;
  if (/\bR[123]\s*[-–:=]\s*\d+/i.test(raw)) return false;
  if (/सोईंग|सॉइंग|pkt|पाकीट|आजची\s*लागवड/i.test(raw)) return false;
  const parsed = parseVillageAttendanceMessage(raw);
  const hasFooter =
    TOTAL_LADIES_BEFORE_RE.test(raw) ||
    TOTAL_LADIES_AFTER_RE.test(raw) ||
    GENTS_RE.test(raw);
  return parsed.villages.length >= 2 && (hasFooter || parsed.villages.length >= 4);
}
