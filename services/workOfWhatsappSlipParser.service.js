/**
 * Daily nursery "work of" slip from the scanned WhatsApp group.
 * This is a work diary (makeup, trays, shifting, dispatch notes).
 * It is not a sowing slip and not an आजची लागवड slip.
 *
 * Example:
 *   1) केळी लागवड 43,584 बॅच 1601 राजगड
 *   2) केळी मेकअप केला व कॅरेट भरून घेतले
 *   9) केळी टरबूज dispach 21,226 केळी , 9,000 प्रचंड
 *   ऐकूण लेडीस - 91 मुले 07
 */

const NUMBERED_RE = /^\s*(\d{1,2})\s*[).:\-]\s*(.+)$/;
const WORK_VERB_RE =
  /मेकअप|कॅरेट|करेट|ट्रफले|टरफले|शिपट|shifting|जागा\s*बदल|बेड|dispach|dispatch|गाड्या|भरून\s*घेत|काढून\s*घेत|लावून\s*घेत/i;
const LAGWAD_SLIP_RE = /आजची\s*लागवड|\blagwad\s*record\b/i;
const R_SIZE_RE = /\bR[123]\s*[-–:=]\s*\d+/i;
const SOWING_MARK_RE = /पाकिट|पाकीट|\bpkt\b|सोईंग|सॉइंग|सॉइंग/i;
const LADIES_RE = /(?:लेड[ीि][जसज़]\u093C?|ladies)\s*[-–:=]?\s*(\d+)/i;
const GENTS_RE = /(?:मुले|gents|जेन्ट्स|जेंट्स)\s*[-–:=]?\s*(\d+)/i;
const FOOTER_RE = /(?:ऐकूण|ऐकून|एकूण|total)/i;

function toInt(s) {
  const n = parseInt(String(s || "").replace(/,/g, ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function cleanLine(line) {
  return String(line || "").trim().replace(/\*/g, "").trim();
}

export function looksLikeWorkOfMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 20) return false;
  if (LAGWAD_SLIP_RE.test(raw) || R_SIZE_RE.test(raw)) return false;
  if (/^\s*sowing\s*record\b/im.test(raw)) return false;
  if (SOWING_MARK_RE.test(raw)) return false;

  let numbered = 0;
  let verbHits = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = cleanLine(line);
    const m = trimmed.match(NUMBERED_RE);
    if (!m) continue;
    numbered += 1;
    if (WORK_VERB_RE.test(m[2])) verbHits += 1;
  }
  return numbered >= 2 && verbHits >= 2;
}

export function parseWorkOfSlip(text) {
  const raw = String(text || "").trim();
  const tasks = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = cleanLine(line);
    if (!trimmed || FOOTER_RE.test(trimmed)) continue;
    const m = trimmed.match(NUMBERED_RE);
    if (!m) continue;
    const body = m[2].trim();
    if (!body) continue;
    tasks.push({ index: toInt(m[1]) || tasks.length + 1, text: body });
  }

  const ladiesM = raw.match(LADIES_RE);
  const gentsM = raw.match(GENTS_RE);

  return {
    tasks,
    laboursLadies: ladiesM ? toInt(ladiesM[1]) : 0,
    laboursGents: gentsM ? toInt(gentsM[1]) : 0,
  };
}
