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
 *
 * Single-shed form (shade named at the end, no numbered block):
 *   आजची लागवड-
 *   Batch Number- 1601 RB
 *   R1- 36864
 *   R3- 6720
 *   Total- 43584
 *   Gents-0
 *   Ladies-11
 *   Shade name -राजगड
 */

const LAGWAD_HEADER_RE = /(?:आजची\s*लागवड|लागवड\s*[-–:=]|lagwad\s*[-–:=]|^\s*lagwad\s*record\b)/im;
const DATE_RE = /(?:आजची\s*लागवड|दिनांक|date)?\s*[-–:=]?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const HEADER_BATCH_RE = /^\s*batch(?:\s*(?:number|no\.?|#))?\s*[-–:=]\s*(.+)$/i;
const INLINE_BATCH_RE = /\bbatch(?:\s*(?:number|no\.?|#))?\s*[-–:=]?\s*([A-Za-z0-9_ -]+)$/i;
const SHED_ITEM_RE = /^\s*(\d{1,2})\s*[).:-]\s*(.+)$/;
const SHADE_LINE_RE = /^\s*(?:(?:shade|shed)\s*name|शेड\s*(?:नाव|नेम))\s*[-–:=]\s*(.+)$/i;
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
 * Canonical batch tokens so "RB_1601", "RB-1601", "1601 RB", and jammed
 * forms like "12RB" / "RB12" all match each other.
 */
export function normalizeBatchTokens(raw) {
  const s = String(raw || "")
    .replace(/मिक्स/g, " mix ")
    .trim()
    .toUpperCase()
    // Split letter↔digit runs so "12RB" → "12 RB" and "RB12" → "RB 12"
    .replace(/([A-Z]+)(\d+)/g, "$1 $2")
    .replace(/(\d+)([A-Z]+)/g, "$1 $2");
  if (!s) return { compact: "", tokens: "" };
  const parts = s.split(/[^A-Z0-9]+/).filter(Boolean);
  return {
    compact: parts.join(""),
    tokens: [...parts].sort().join("|"),
  };
}

/** A bare batch code is RB. CB and SB match only when that prefix is written. */
function withDefaultRb(raw) {
  const trimmed = String(raw || "").trim();
  if (/^\d{2,6}$/.test(trimmed)) return `RB ${trimmed}`;
  // Bare "मिक्स" / "mix" → RB Mix (same as WA shed lines)
  if (/^(?:mix|मिक्स)$/i.test(trimmed)) return "RB Mix";
  return raw;
}

export function batchNumbersMatch(a, b) {
  const na = normalizeBatchTokens(withDefaultRb(a));
  const nb = normalizeBatchTokens(withDefaultRb(b));
  if (!na.compact || !nb.compact) return false;
  return na.compact === nb.compact || na.tokens === nb.tokens;
}

export function looksLikeLagwadSlipMessage(text) {
  if (looksLikeReadyLagwadUnloadMessage(text)) return true;
  const raw = String(text || "").trim();
  if (raw.length < 15) return false;
  const hasRSize = /\bR[123]\s*[-–:=]\s*\d+/i.test(raw);
  if (!hasRSize) return false;
  const hasHeader = LAGWAD_HEADER_RE.test(raw);
  const hasBatch = /\bbatch\b/i.test(raw);
  return hasHeader || hasBatch;
}

const READY_SB_RE = /ready\s*sb/i;
const VEHICLE_UNLOADED_RE = /गाडी\s*खाली\s*केली/;
const CUP_QTY_RE = /\bcup\s*=\s*([\d,]+)/i;
const ELLIPOT_QTY_RE = /\bell+i?o?pot\s*=\s*([\d,]+)/i;

function istTodayYmd() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
  const [day, month, year] = parts.split("/");
  return `${year}-${month}-${day}`;
}

/** Own line: 28/12, 28/11/26, 28-12-2026 → YYYY-MM-DD (lagwad inward date). */
export function parseStandaloneLagwadDateLine(line) {
  const body = String(line || "").trim();
  const m = body.match(/^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?$/);
  if (!m) return null;
  const dd = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  let yy =
    m[3] != null && String(m[3]).length
      ? parseInt(m[3], 10)
      : parseInt(istTodayYmd().slice(0, 4), 10);
  if (yy < 100) yy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return null;
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/** Ready SB lagwad batch from date only: 2026-12-28 → SB_2812 (Cup/Ellipot are inward labels). */
export function readySbBatchFromInwardDate(inwardDate) {
  const m = String(inwardDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "SB";
  const dd = parseInt(m[3], 10);
  const mm = parseInt(m[2], 10);
  if (!dd || !mm) return "SB";
  return `SB_${dd}${mm}`;
}

/** Stored on secondaryInward.label — used by load/dispatch stockLabel match. */
export function readySbInwardLabel(kind) {
  const k = String(kind || "")
    .trim()
    .toLowerCase();
  if (k === "cup") return "Cup";
  if (k === "ellipot" || k === "ellepot") return "Ellipot";
  return "";
}

function readySbUnloadLineItems(rawShed, inwardDate, cup, ellipot) {
  const batchNumber = readySbBatchFromInwardDate(inwardDate);
  const items = [];
  if (cup > 0) {
    items.push({
      rawLine: rawShed,
      rawShed,
      batchNumber,
      readyUnloadKind: "cup",
      inwardLabel: readySbInwardLabel("cup"),
      sizeSplit: { R1: cup, R2: 0, R3: 0 },
      cupQty: cup,
      ellipotQty: 0,
      readyUnloadNote: `Cup ${cup.toLocaleString("en-IN")}`,
      reportedTotal: cup,
      totalPlants: cup,
      readyUnload: true,
    });
  }
  if (ellipot > 0) {
    items.push({
      rawLine: rawShed,
      rawShed,
      batchNumber,
      readyUnloadKind: "ellipot",
      inwardLabel: readySbInwardLabel("ellipot"),
      sizeSplit: { R1: ellipot, R2: 0, R3: 0 },
      cupQty: 0,
      ellipotQty: ellipot,
      readyUnloadNote: `Ellipot ${ellipot.toLocaleString("en-IN")}`,
      reportedTotal: ellipot,
      totalPlants: ellipot,
      readyUnload: true,
    });
  }
  return items;
}

/** Ready SB vehicle unload at shed — Cup / Ellepot counts (no R1/R2/R3). */
export function looksLikeReadyLagwadUnloadMessage(text) {
  const raw = String(text || "").trim();
  if (raw.length < 20) return false;
  if (!READY_SB_RE.test(raw) || !VEHICLE_UNLOADED_RE.test(raw)) return false;
  return CUP_QTY_RE.test(raw) || ELLIPOT_QTY_RE.test(raw);
}

export function parseReadyLagwadUnloadSlip(text) {
  const raw = String(text || "").trim();
  if (!looksLikeReadyLagwadUnloadMessage(raw)) return null;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\*/g, "").trim())
    .filter(Boolean);

  let laboursLadies = 0;
  let rawShed = "";
  let inwardDate = "";
  let cup = 0;
  let ellipot = 0;
  let reportedTotal = 0;

  for (const line of lines) {
    if (!laboursLadies && /^\d{1,3}$/.test(line)) {
      laboursLadies = toInt(line);
      continue;
    }
    const dayIso = parseStandaloneLagwadDateLine(line);
    if (dayIso) {
      inwardDate = dayIso;
      continue;
    }
    const cupM = line.match(CUP_QTY_RE);
    if (cupM) {
      cup = toInt(cupM[1]);
      continue;
    }
    const ellM = line.match(ELLIPOT_QTY_RE);
    if (ellM) {
      ellipot = toInt(ellM[1]);
      continue;
    }
    const totM = line.match(TOTAL_LINE_RE);
    if (totM) {
      reportedTotal = toInt(totM[1]);
      continue;
    }
    if (READY_SB_RE.test(line) && VEHICLE_UNLOADED_RE.test(line)) continue;
    if (!rawShed && !/total|एकूण|cup|ell?i?pot/i.test(line)) {
      rawShed = line.replace(/^\d{1,2}\s*[).:-]\s*/, "").trim();
    }
  }

  const calculatedTotal = cup + ellipot;
  if (calculatedTotal < 1 || !rawShed) return null;
  if (!reportedTotal) reportedTotal = calculatedTotal;

  const inward = inwardDate || istTodayYmd();
  const lineItems = readySbUnloadLineItems(rawShed, inward, cup, ellipot);
  if (!lineItems.length) return null;

  return {
    slipKind: "ready_sb_unload",
    inwardDate: inward,
    defaultBatch: readySbBatchFromInwardDate(inward),
    laboursLadies: Math.max(laboursLadies, 1),
    laboursGents: 0,
    reportedTotal,
    calculatedTotal,
    items: lineItems,
  };
}

/** Standard आजची लागवड slip or ready SB unload. */
export function parseAnyLagwadSlip(text) {
  return parseReadyLagwadUnloadSlip(text) || parseLagwadSlip(text);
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
  // Sizes written before "Shade name -…" (single-shed slips have no numbered block).
  let loose = null;

  const ensureLoose = () => {
    if (!loose) loose = { sizeSplit: { R1: 0, R2: 0, R3: 0 }, reportedTotal: 0 };
    return loose;
  };

  const looseHasPlants = () => {
    if (!loose) return false;
    const sum = loose.sizeSplit.R1 + loose.sizeSplit.R2 + loose.sizeSplit.R3;
    return sum > 0 || loose.reportedTotal > 0;
  };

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
    if (lm && !SHED_ITEM_RE.test(trimmed)) {
      flushCurrent();
      laboursLadies = toInt(lm[1]);
      continue;
    }
    const gm = trimmed.match(GENTS_RE);
    if (gm && !SHED_ITEM_RE.test(trimmed)) {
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

    // "Shade name -राजगड" — one shed for the sizes collected above it.
    const shade = trimmed.match(SHADE_LINE_RE);
    if (shade) {
      const shed = shade[1].replace(/[-–:]+$/, "").trim();
      if (!current && looseHasPlants()) {
        const src = loose;
        loose = null;
        current = {
          rawLine: trimmed,
          rawShed: shed,
          batchNumber: defaultBatch,
          sizeSplit: { ...src.sizeSplit },
          reportedTotal: src.reportedTotal,
          totalPlants: 0,
        };
      } else if (current && !current.rawShed) {
        current.rawShed = shed;
      }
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

    // R1 / R2 / R3 — inside a shed block, or held until Shade name
    const sz = trimmed.match(SIZE_LINE_RE);
    if (sz) {
      const code = sz[1].toUpperCase();
      const bucket = current ? current.sizeSplit : ensureLoose().sizeSplit;
      bucket[code] = toInt(sz[2]);
      continue;
    }

    // Total line: inside shed / loose block => item total; otherwise grand total
    const tm = trimmed.match(TOTAL_LINE_RE);
    if (tm) {
      const val = toInt(tm[1]);
      if (current) current.reportedTotal = val;
      else if (loose) loose.reportedTotal = val;
      else reportedTotal = val;
    }
  }

  flushCurrent();
  if (looseHasPlants()) {
    const src = loose;
    loose = null;
    current = {
      rawLine: "",
      rawShed: "",
      batchNumber: defaultBatch,
      sizeSplit: { ...src.sizeSplit },
      reportedTotal: src.reportedTotal,
      totalPlants: 0,
    };
    flushCurrent();
  }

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

/** Short WhatsApp ack after आजची लागवड pending save. */
export function formatLagwadSaveReply(parsed, pendingItems = []) {
  const total = Math.max(
    0,
    Math.floor(Number(parsed?.calculatedTotal ?? parsed?.reportedTotal) || 0)
  );
  const rows = pendingItems.length ? pendingItems : parsed?.items || [];
  const names = [...new Set(rows.map((it) => String(it.pollyhouse || it.rawShed || "").trim()).filter(Boolean))];
  const ready = parsed?.slipKind === "ready_sb_unload";
  const lines = [ready ? "✅ Ready SB लागवड — नोंद सेव्ह (मंजुरी बाकी)" : "✅ लागवड नोंद सेव्ह झाली"];
  if (names.length) lines.push(names.join(", "));
  if (ready) {
    const note = String(rows[0]?.readyUnloadNote || "").trim();
    if (note) lines.push(note);
    else {
      const cup = Number(rows[0]?.cupQty ?? rows[0]?.sizeSplit?.R1) || 0;
      const ell = Number(rows[0]?.ellipotQty) || 0;
      if (cup > 0 || ell > 0) {
        lines.push(
          [cup > 0 ? `Cup ${cup.toLocaleString("en-IN")}` : "", ell > 0 ? `Ellipot ${ell.toLocaleString("en-IN")}` : ""]
            .filter(Boolean)
            .join(" · ")
        );
      }
    }
  }
  if (total > 0) lines.push(`${total.toLocaleString("en-IN")} रोपे`);
  return lines.join("\n");
}
