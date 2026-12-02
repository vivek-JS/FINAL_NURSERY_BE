/**
 * Deterministic parser for Marathi / English WhatsApp "आजची लागवड" (Secondary Lagwad) slips.
 *
 * Example:
 *   आजची लागवड-29/11/26
 *   Batch Number- RB_1601
 *   1) पुरंदर
 *            R1- 46144
 *            R3- 18368
 *            Total- 64512
 *   2) तोरणागड Batch 1601 RB
 *            R1- 30080
 *            R3- 15040
 *            Total- 45120
 *   Gents-0
 *   Ladies-28
 *    Total =109632
 */

const LAGWAD_HEADER_RE = /(?:आजची\s*लागवड|लागवड\s*[-–:=]|lagwad\s*[-–:=]|^\s*lagwad\s*record\b)/im;
const DATE_RE = /(?:आजची\s*लागवड|दिनांक|date)?\s*[-–:=]?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const HEADER_BATCH_RE = /^\s*batch(?:\s*(?:number|no\.?|#))?\s*[-–:=]\s*(.+)$/i;
const INLINE_BATCH_RE = /\bbatch(?:\s*(?:number|no\.?|#))?\s*[-–:=]?\s*([A-Za-z0-9_ -]+)$/i;
const SHED_ITEM_RE = /^\s*(\d{1,2})\s*[).:-]\s*(.+)$/;
const SIZE_LINE_RE = /^\s*(R[123])\s*[-–:=]\s*([\d,]+)\s*$/i;
const TOTAL_LINE_RE = /^\s*(?:total|एकूण)\s*[-–:=]\s*([\d,]+)\s*$/i;
const LADIES_RE = /(?:ladies|लेड[ीि][जसज़]\u093C?)\s*[-–:=]?\s*(\d+)/i;
const GENTS_RE = /(?:gents|जेन्ट्स|मुले)\s*[-–:=]?\s*(\d+)/i;

function toInt(s) {
  const n = parseInt(String(s || "").replace(/,/g, ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function parseLagwadDate(text) {
  const m = String(text || "").match(DATE_RE);
  if (!m) return null;
  const dd = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  let yy = parseInt(m[3], 10);
  if (yy < 100) yy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/**
 * Canonical batch tokens so "RB_1601", "RB-1601", and "1601 RB" all match each other.
 */
export function normalizeBatchTokens(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) return { compact: "", tokens: "" };
  const parts = s.split(/[^A-Z0-9]+/).filter(Boolean);
  return {
    compact: parts.join(""),
    tokens: [...parts].sort().join("|"),
  };
}

export function batchNumbersMatch(a, b) {
  const na = normalizeBatchTokens(a);
  const nb = normalizeBatchTokens(b);
  if (!na.compact || !nb.compact) return false;
  return na.compact === nb.compact || na.tokens === nb.tokens;
}

export function looksLikeLagwadSlipMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 15) return false;
  const hasRSize = /\bR[123]\s*[-–:=]\s*\d+/i.test(raw);
  if (!hasRSize) return false;
  const hasHeader = LAGWAD_HEADER_RE.test(raw);
  const hasBatch = /\bbatch\b/i.test(raw);
  return hasHeader || hasBatch;
}

export function parseLagwadSlip(text) {
  const raw = String(text || "").trim();
  const lines = raw.split(/\r?\n/);
  const inwardDate = parseLagwadDate(raw);

  let defaultBatch = "";
  let laboursLadies = 0;
  let laboursGents = 0;
  let reportedTotal = 0;

  const items = [];
  let current = null;

  const flushCurrent = () => {
    if (!current) return;
    const sum = current.sizeSplit.R1 + current.sizeSplit.R2 + current.sizeSplit.R3;
    if (sum > 0 || current.reportedTotal > 0) {
      current.totalPlants = sum > 0 ? sum : current.reportedTotal;
      items.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    // WhatsApp bold wraps lines as *text*; keep underscores so RB_1601 stays intact.
    const trimmed = line.trim().replace(/\*/g, "").trim();
    if (!trimmed) continue;

    // Labour lines (usually at footer, outside shed blocks)
    const lm = trimmed.match(LADIES_RE);
    if (lm) {
      flushCurrent();
      laboursLadies = toInt(lm[1]);
      continue;
    }
    const gm = trimmed.match(GENTS_RE);
    if (gm) {
      flushCurrent();
      laboursGents = toInt(gm[1]);
      continue;
    }

    // Header batch line (before first shed block)
    const hb = !current ? trimmed.match(HEADER_BATCH_RE) : null;
    if (hb) {
      defaultBatch = hb[1].trim();
      continue;
    }

    // Numbered shed block: "1) पुरंदर" or "2) तोरणागड Batch 1601 RB"
    const sm = trimmed.match(SHED_ITEM_RE);
    if (sm) {
      flushCurrent();
      let rest = sm[2].trim();
      let itemBatch = defaultBatch;
      const ib = rest.match(INLINE_BATCH_RE);
      if (ib) {
        itemBatch = ib[1].trim();
        rest = rest.slice(0, ib.index).trim();
      }
      current = {
        rawLine: trimmed,
        rawShed: rest.replace(/[-–:]+$/, "").trim(),
        batchNumber: itemBatch,
        sizeSplit: { R1: 0, R2: 0, R3: 0 },
        reportedTotal: 0,
        totalPlants: 0,
      };
      continue;
    }

    // R1 / R2 / R3 line inside a shed block
    const sz = trimmed.match(SIZE_LINE_RE);
    if (sz && current) {
      const code = sz[1].toUpperCase();
      current.sizeSplit[code] = toInt(sz[2]);
      continue;
    }

    // Total line: inside shed block => item total; outside => grand total
    const tm = trimmed.match(TOTAL_LINE_RE);
    if (tm) {
      const val = toInt(tm[1]);
      if (current) {
        current.reportedTotal = val;
      } else {
        reportedTotal = val;
      }
    }
  }

  flushCurrent();

  const calculatedTotal = items.reduce((s, it) => s + (it.totalPlants || 0), 0);
  if (!reportedTotal) reportedTotal = calculatedTotal;

  return {
    inwardDate,
    defaultBatch,
    laboursLadies,
    laboursGents,
    reportedTotal,
    calculatedTotal,
    items,
  };
}
