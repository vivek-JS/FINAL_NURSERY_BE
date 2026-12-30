/**
 * WhatsApp stock lines, before a vehicle load:
 *   मृत्यू कढा 26/11 500
 *   जास्त कढा 26/11 1200
 *   जुने पिंगट 26/11 400
 *   update taiwan 26/11 400
 *   move taiwan 26/11 mini-jumbo 5000
 *   मृत्यू पुरंदर 1601 500
 *   जास्त पुरंदर 1601 500
 *   जुने पुरंदर 1601 400
 * When less than 10% is still on that sowing, ask for the physical count first.
 */
import mongoose from "mongoose";
import DispatchBatch from "../../models/dispatchBatch.model.js";
import PlantOutward from "../../models/plantOutward.model.js";
import PlantSlot from "../../models/slots.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { findSowBatchForRequest } from "../../controllers/sowingCompleteHelpers.js";
import {
  addSowingPlants,
  canonicalNamedBucket,
  moveSowingPlantsToNamed,
  moveSowingPlantsToOld,
  removeSowingPlants,
  restoreSowingMortality,
} from "../../modules/sowingEntries/leftoverSowing.service.js";
import { restamp } from "../../modules/sowingEntries/leftoverSowingMath.js";
import { sowDayFrom } from "../../modules/sowingEntries/mapSowingEntry.js";
import { destroySowBatchPlants } from "../sowBatchDestroy.service.js";
import { destroySecondaryInwardPlants } from "../secondaryInwardDestroy.service.js";
import { batchNumbersMatch } from "../lagwadWhatsappSlipParser.service.js";
import { pollyhouseMatchesFilter } from "../secondaryVehicleLoad.service.js";
import { parseLooseSowingDate } from "./parser.js";
import { devanagariToAsciiDigits } from "../../utility/devanagariNumerals.js";
import { applyStockFieldUpdates } from "../../utility/slotStockTrail.js";
import AppError from "../../utility/appError.js";
import { writeStockLog } from "../whatsappStockLog.service.js";

const int = (value) => Math.max(0, Math.floor(Number(value) || 0));

const CONS = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "ng",
  च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "ny",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "ph", ब: "b", भ: "bh", म: "m",
  य: "y", र: "r", ल: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
  ळ: "l",
};
const MATRA = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "्": "",
};
const VOWEL = {
  अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u", ए: "e", ऐ: "ai", ओ: "o", औ: "au",
};

const ACTION_RE =
  /^(मृत्यू|मृत्यु|मृत|मार|mortality|mar|जास्त|jast|अधिक|excess|जुने|जुना|जुनी|june|old|ओल्ड)(?=\s)\s*/i;
const UPDATE_LEAD_RE = /^(?:update|अपडेट|set|u)(?=\s)\s*/i;
const MOVE_LEAD_RE = /^(?:move|मूव्ह|मुव्ह)(?=\s)\s*/i;
const BUCKET_TAIL_RE =
  /(?:^|\s)(mini[\s\-]*jumbo|minijumbo|मिनि[\s\-]*जम्बो|jumbo|जम्बो)(?:\s+(\d+))?\s*$/i;

function actionOf(word) {
  const key = String(word || "").toLowerCase();
  if (/^(मृत्यू|मृत्यु|मृत|मार|mortality|mar)$/i.test(key)) return "mortality";
  if (/^(जास्त|jast|अधिक|excess)$/i.test(key)) return "excess";
  if (/^(जुने|जुना|जुनी|june|old|ओल्ड)$/i.test(key)) return "old";
  return "";
}

function fmt(n) {
  return int(n).toLocaleString("en-IN");
}

function clean(text) {
  return String(devanagariToAsciiDigits(text) || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** कढा and kadha, पिंगट and pingat. */
export function foldSowingName(value) {
  const raw = String(value || "").trim().toLowerCase();
  const chars = [...raw];
  let out = "";
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (VOWEL[ch]) {
      out += VOWEL[ch];
      continue;
    }
    if (CONS[ch]) {
      const next = chars[i + 1];
      if (next === "्") {
        out += CONS[ch];
        i += 1;
        continue;
      }
      if (MATRA[next] != null) {
        out += CONS[ch] + MATRA[next];
        i += 1;
        if (chars[i + 1] === "ं" || chars[i + 1] === "ँ") {
          out += "n";
          i += 1;
        }
        continue;
      }
      if (next === "ं" || next === "ँ") {
        out += `${CONS[ch]}an`;
        i += 1;
        continue;
      }
      out += `${CONS[ch]}a`;
      continue;
    }
    if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase();
  }
  const folded = out.replace(/[^a-z0-9]/g, "");
  return folded.length > 3 && folded.endsWith("a") ? folded.slice(0, -1) : folded;
}

export function sowingNamesMatch(query, ...candidates) {
  const q = foldSowingName(query);
  if (!q || q.length < 2) return false;
  return candidates.some((name) => {
    const n = foldSowingName(name);
    if (!n) return false;
    if (n === q) return true;
    return q.length >= 3 && (n.includes(q) || q.includes(n));
  });
}

function dayLabel(iso) {
  const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(iso || "");
  return `${Number(match[3])}/${Number(match[2])}`;
}

export function sowingCountIsLow(remaining, sowed) {
  const left = int(remaining);
  const total = int(sowed);
  if (total < 1) return false;
  return left * 10 < total;
}

export function formatSowingCountQuestion({ label, remaining, action, qty, place = "sowing" }) {
  const word = place === "batch" ? "बॅच" : "sowing";
  const held =
    action === "excess"
      ? `जास्त *${fmt(qty)}* अजून घातले नाही.`
      : action === "old"
        ? `जुने मध्ये *${fmt(qty)}* अजून हलवले नाही.`
        : `मृत्यू *${fmt(qty)}* अजून केले नाही.`;
  return [
    `*${label}*`,
    held,
    `या ${word} मध्ये *${fmt(remaining)}* पाहिजे होते.`,
    "यात जास्त रोपे दिसत आहेत का? असल्यास किती?",
    "कमी असल्यास कमी किती?",
    "",
    "जास्त 200",
    "किंवा कमी 50",
    "किंवा बरोबर",
  ].join("\n");
}

export function parseSowingCountReply(text) {
  const body = clean(text);
  if (!body) return null;
  if (/^(?:बरोबर|नाही|ठीक|thik|barobar|same|ok|okay|0)$/i.test(body)) return { kind: "same", qty: 0 };
  let match = body.match(/^(?:जास्त|jast|अधिक|excess)\s+(\d+)$/i);
  if (match) return { kind: "excess", qty: int(match[1]) };
  match = body.match(/^(\d+)\s*(?:जास्त|jast|अधिक|excess)$/i);
  if (match) return { kind: "excess", qty: int(match[1]) };
  match = body.match(/^(?:कमी|kami)\s+(\d+)$/i);
  if (match) return { kind: "mortality", qty: int(match[1]) };
  match = body.match(/^(\d+)\s*(?:कमी|kami)$/i);
  if (match) return { kind: "mortality", qty: int(match[1]) };
  return null;
}

export function looksLikeSowingStockLead(text) {
  const line = String(text || "")
    .split(/\n/)
    .map((row) => row.trim())
    .filter(Boolean)[0];
  return Boolean(line && ACTION_RE.test(clean(line)));
}

export function parseSowingStockCommand(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const lines = raw.split(/\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const body = clean(lines[0]);
  const lead = body.match(ACTION_RE);
  if (!lead) return null;
  const action = actionOf(lead[1]);
  if (!action) return null;
  let rest = body.slice(lead[0].length).trim();
  const qtyMatch = rest.match(/(\d+)\s*$/);
  if (!qtyMatch) return null;
  const qty = int(qtyMatch[1]);
  if (qty < 1) return null;
  rest = rest.slice(0, qtyMatch.index).trim();
  if (!rest) return null;

  const dateMatch = rest.match(/(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)/);
  if (dateMatch) {
    const dateIso = parseLooseSowingDate(dateMatch[1]);
    if (!dateIso) return null;
    const name = rest.replace(dateMatch[0], " ").replace(/\s+/g, " ").trim();
    if (!name) return null;
    return { action, kind: "sowing", name, dateIso, qty };
  }

  const batchMatch = rest.match(/(?:^|\s)(?:(RB|CB|SB|MB|VS)\s*)?(\d{2,6})\s*$/i);
  if (!batchMatch) return null;
  const batchNumber = `${(batchMatch[1] || "RB").toUpperCase()} ${batchMatch[2]}`;
  const shed = rest.slice(0, batchMatch.index).replace(/\s+/g, " ").trim();
  if (!shed) return null;
  return { action, kind: "batch", shed, batchNumber, qty };
}

function splitNameHint(rawName) {
  const raw = String(rawName || "").trim();
  const slash = raw.match(/^([^/]+)\/(.+)$/);
  if (!slash) return { name: raw, hint: "" };
  return { name: clean(slash[1]), hint: clean(slash[2]) };
}

const NAME_HINT_WORD_RE =
  /^(?:fresh|old|june|जुने|जुना|cup|कप|gh15|15no|gh|jumbo|जम्बो|mj|mini[\s\-]*jumbo|minijumbo|मिनि[\s\-]*जम्बो)$/i;

function parseDatedSowingTail(rest) {
  const body = clean(rest);
  if (!body) return null;
  const dateMatch = body.match(/(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)/);
  if (!dateMatch) return null;
  const dateIso = parseLooseSowingDate(dateMatch[1]);
  if (!dateIso) return null;
  const name = body.replace(dateMatch[0], " ").replace(/\s+/g, " ").trim();
  if (!name) return null;
  const { name: variety, hint } = splitNameHint(name);
  if (!variety) return null;
  return { name: variety, hint, dateIso };
}

const LEADING_HINT_RE =
  /^(mini[\s\-]*jumbo|minijumbo|mj|मिनि[\s\-]*जम्बो|fresh|old|june|जुने|जुना|cup|कप|gh15|15no|gh|jumbo|जम्बो)(?=\s)/i;

/** "impact fresh" / "fresh impact" / "pandurang/15no" — named sowing, no date. */
function parseNamedSowingTail(rest) {
  const body = clean(rest);
  if (!body) return null;
  const slashed = splitNameHint(body);
  if (slashed.hint) {
    if (!slashed.name) return null;
    return { name: slashed.name, hint: slashed.hint, dateIso: "" };
  }
  const parts = body.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  if (NAME_HINT_WORD_RE.test(last)) {
    const name = parts.slice(0, -1).join(" ").trim();
    if (!name) return null;
    return { name, hint: last, dateIso: "" };
  }
  const leadHint = body.match(LEADING_HINT_RE);
  if (leadHint) {
    const hint = clean(leadHint[1]);
    const name = clean(body.slice(leadHint[0].length));
    if (!name || /^\d+$/.test(name)) return null;
    return { name, hint, dateIso: "" };
  }
  return null;
}

function parseSowingLocateTail(rest) {
  return parseDatedSowingTail(rest) || parseNamedSowingTail(rest);
}

/**
 * Date or sowing-name first (no update lead):
 *   26/11 impact 56000
 *   fresh impact 56000
 * Variety-first "impact 26/11 56000" stays vehicle load — not matched here.
 */
function parseImplicitRemainingLocate(rest) {
  const body = clean(rest);
  if (!body) return null;
  const dateFirst = body.match(/^(\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)\s+(.+)$/);
  if (dateFirst) {
    const dateIso = parseLooseSowingDate(dateFirst[1]);
    const namePart = clean(dateFirst[2]);
    if (!dateIso || !namePart || /^\d+$/.test(namePart)) return null;
    const { name, hint } = splitNameHint(namePart);
    if (!name) return null;
    return { name, hint, dateIso };
  }
  const leadHint = body.match(LEADING_HINT_RE);
  if (!leadHint) return null;
  const hint = clean(leadHint[1]);
  const name = clean(body.slice(leadHint[0].length));
  if (!name || /^\d+$/.test(name)) return null;
  return { name, hint, dateIso: "" };
}

/** True when the line is an update remaining command (lead or date/name-first). */
export function looksLikeSowingRemainingUpdate(text) {
  const lines = String(text || "")
    .split(/\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  const line = lines[0];
  if (!line) return false;
  // Multi-line messages are vehicle loads (Gh … / RB … lines). Only explicit u/update/set on line 1 counts.
  if (lines.length > 1) return UPDATE_LEAD_RE.test(clean(line));
  if (UPDATE_LEAD_RE.test(clean(line))) return true;
  return Boolean(parseSowingRemainingUpdate(line));
}

/** True when the line starts with move/मूव्ह. */
export function looksLikeSowingMoveCommand(text) {
  const line = String(text || "")
    .split(/\n/)
    .map((row) => row.trim())
    .filter(Boolean)[0];
  return Boolean(line && MOVE_LEAD_RE.test(clean(line)));
}

/**
 * Set remaining. Qty is the target.
 *   u impact fresh 56000
 *   update impact fresh 56000
 *   update taiwan 26/11 400
 *   fresh impact 56000          (name first → update)
 *   26/11 impact 56000          (date first → update)
 *   impact 26/11 56000          → null (vehicle load)
 */
export function parseSowingRemainingUpdate(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const lines = raw.split(/\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const body = clean(lines[0]);
  const lead = body.match(UPDATE_LEAD_RE);
  let rest = lead ? body.slice(lead[0].length).trim() : body;
  const qtyMatch = rest.match(/(\d+)\s*$/);
  if (!qtyMatch) return null;
  const qty = int(qtyMatch[1]);
  rest = rest.slice(0, qtyMatch.index).trim();
  if (!rest) return null;
  const located = lead ? parseSowingLocateTail(rest) : parseImplicitRemainingLocate(rest);
  if (!located) return null;
  return {
    action: "update",
    kind: "sowing",
    name: located.name,
    hint: located.hint,
    dateIso: located.dateIso || "",
    qty,
  };
}

/** move taiwan 26/11 mini-jumbo [5000] — qty omitted moves all remaining. */
export function parseSowingMoveCommand(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const lines = raw.split(/\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const body = clean(lines[0]);
  const lead = body.match(MOVE_LEAD_RE);
  if (!lead) return null;
  let rest = body.slice(lead[0].length).trim();
  const bucket = rest.match(BUCKET_TAIL_RE);
  if (!bucket) return null;
  const targetName = canonicalNamedBucket(bucket[1]);
  if (!targetName) return null;
  const qty = bucket[2] != null ? int(bucket[2]) : null;
  if (qty != null && qty < 1) return null;
  rest = rest.slice(0, bucket.index).trim();
  const located = parseSowingLocateTail(rest);
  if (!located) return null;
  return {
    action: "move",
    kind: "sowing",
    name: located.name,
    hint: located.hint,
    dateIso: located.dateIso || "",
    targetName,
    qty,
  };
}

/** After Sowing list: "1-400" / "1 400" / "1:400" sets that row's remaining. */
export function parseSowingRemainingPick(text, maxIndex = 0) {
  const ascii = clean(text);
  if (!ascii) return null;
  const max = Math.floor(Number(maxIndex) || 0);
  const tokens = ascii.replace(/\s*[-–—:]\s*/g, "-").split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  if (!tokens.every((token) => /^\d+(?:-\d+)?$/.test(token))) return null;
  const picks = [];
  for (const token of tokens) {
    const withQty = token.match(/^(\d+)-(\d+)$/);
    const bare = token.match(/^(\d+)$/);
    if (withQty) {
      const index = parseInt(withQty[1], 10);
      const qty = parseInt(withQty[2], 10);
      if (max > 0 && (index < 1 || index > max)) {
        return { error: `❌ ${index} यादीत नाही` };
      }
      picks.push({ index, qty });
      continue;
    }
    if (bare && picks.length === 1 && picks[0].qty == null) {
      picks[0].qty = parseInt(bare[1], 10);
      continue;
    }
    if (bare) {
      const index = parseInt(bare[1], 10);
      if (max > 0 && (index < 1 || index > max)) {
        return { error: `❌ ${index} यादीत नाही` };
      }
      picks.push({ index, qty: null });
      continue;
    }
    return null;
  }
  if (!picks.length || picks.some((pick) => pick.qty == null || pick.qty < 0)) {
    return {
      error: "❌ उरलेली संख्या लिहा — 1-400",
    };
  }
  return { picks };
}

function entryNames(entry) {
  return [
    entry?.sowingName,
    entry?.subtypeName,
    entry?.plantName,
    entry?.shedName,
    `${entry?.plantName || ""} ${entry?.subtypeName || ""}`,
    `${entry?.subtypeName || ""} ${entry?.sowingName || ""}`,
  ];
}

function entryLabel(entry, dateIso) {
  const name = String(entry?.sowingName || entry?.subtypeName || entry?.plantName || "sowing").trim();
  const variety = [entry?.plantName, entry?.subtypeName].filter(Boolean).join(" ");
  const day = dayLabel(dateIso || entry?.sowDay || sowDayFrom(entry?.sowingDate));
  const head = variety && !name.toLowerCase().includes(String(entry?.subtypeName || "").toLowerCase())
    ? `${variety} · ${name}`
    : name;
  return `${head}${day ? ` ${day}` : ""}`.replace(/\s+/g, " ").trim();
}

function figuresOf(entry) {
  const stamped = restamp(entry?.toObject ? entry.toObject() : entry);
  return {
    remaining: int(stamped.remainingPlants),
    sowed: int(entry?.plantsSowed),
  };
}

function entryMatchesHint(entry, hint) {
  const raw = String(hint || "").trim();
  if (!raw) return true;
  const key = foldSowingName(raw) || raw.toLowerCase().replace(/\s+/g, "");
  if (/^(15no|gh15|ghtaiwan|gh|15)$/i.test(key) || (/15/.test(key) && /(?:gh|no)/.test(key))) {
    const subtype = foldSowingName(entry.subtypeName);
    const sowing = foldSowingName(entry.sowingName);
    const subtypeRaw = String(entry.subtypeName || "").toLowerCase();
    return (
      /gh|15/.test(subtype) ||
      /gh/.test(sowing) ||
      subtypeRaw.includes("gh15") ||
      subtypeRaw.includes("gh taiwan") ||
      /^gh\b/i.test(String(entry.sowingName || ""))
    );
  }
  if (/^fresh$/i.test(raw)) return /^fresh\b/i.test(String(entry.sowingName || ""));
  if (/^(?:old|june|जुने|जुना)$/i.test(raw)) {
    return Boolean(entry.oldBatch) || /old|june|जुन/i.test(String(entry.sowingName || ""));
  }
  const bucket = canonicalNamedBucket(raw);
  if (bucket) return canonicalNamedBucket(entry.sowingName) === bucket;
  return sowingNamesMatch(raw, entry.sowingName, entry.subtypeName, entry.plantName);
}

async function findSowingEntries(cmd) {
  const iso = String(cmd.dateIso || "").trim();
  const filter = { isIrrelevant: { $ne: true } };
  if (iso) {
    const [year, month, day] = iso.split("-");
    filter.$or = [
      { sowDay: iso },
      { sowingDate: iso },
      { sowingDate: `${day}-${month}-${year}` },
      { sowingDate: `${Number(day)}-${Number(month)}-${year}` },
      { sowingDate: `${Number(day)}/${Number(month)}/${year}` },
    ];
  }
  const rows = await SowingEntry.find(filter).limit(iso ? 80 : 200);
  return rows.filter((entry) => {
    if (cmd.action === "old" && (entry.oldBatch || /old|june|जुन/i.test(String(entry.sowingName || "")))) {
      return false;
    }
    if (iso) {
      const dayKey = entry.sowDay || sowDayFrom(entry.sowingDate);
      if (dayKey && dayKey !== iso) return false;
    }
    if (!sowingNamesMatch(cmd.name, ...entryNames(entry))) return false;
    return entryMatchesHint(entry, cmd.hint);
  });
}

function pickSowing(rows, name) {
  const q = foldSowingName(name);
  const rank = (entry) => {
    const sowing = foldSowingName(entry.sowingName);
    if (sowing === q) return 0;
    if (foldSowingName(entry.subtypeName) === q) return 1;
    if (sowing.includes(q)) return 2;
    return 3;
  };
  const ranked = rows.map((entry) => ({ entry, rank: rank(entry) })).sort((a, b) => a.rank - b.rank);
  const best = ranked.filter((row) => row.rank === ranked[0].rank).map((row) => row.entry);
  return best;
}

function ambiguousReply(label, rows) {
  const lines = rows.slice(0, 6).map((entry) => {
    const figs = figuresOf(entry);
    const who = [entry.plantName, entry.subtypeName, entry.sowingName].filter(Boolean).join(" · ");
    return `${who} · उरले *${fmt(figs.remaining)}*`;
  });
  return [`❌ *${label}* वर अनेक sowing आहेत`, ...lines, "वाण लिहून पुन्हा पाठवा"].join("\n");
}

async function locateSowing(cmd) {
  const hintBit = cmd.hint ? ` ${cmd.hint}` : "";
  const dayBit = cmd.dateIso ? ` ${dayLabel(cmd.dateIso)}` : "";
  const label = `${cmd.name}${hintBit}${dayBit}`.replace(/\s+/g, " ").trim();
  const rows = await findSowingEntries(cmd);
  if (!rows.length) return { ok: false, reply: `❌ *${label}* sowing सापडली नाही` };
  const best = pickSowing(rows, cmd.name);
  if (best.length !== 1) return { ok: false, reply: ambiguousReply(label, best) };
  const entry = best[0];
  const figs = figuresOf(entry);
  return {
    ok: true,
    kind: "sowing",
    entry,
    label: entryLabel(entry, cmd.dateIso),
    remaining: figs.remaining,
    sowed: figs.sowed,
    low: sowingCountIsLow(figs.remaining, figs.sowed),
  };
}

async function findBatch(batchNumber) {
  const rows = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber plantCmsId plantSubtypeId")
    .lean();
  const matches = rows.filter((batch) => batchNumbersMatch(batch.batchNumber, batchNumber));
  if (!matches.length) return { error: `❌ *${batchNumber}* बॅच सापडली नाही` };
  if (matches.length > 1) return { error: `❌ *${batchNumber}* वर अनेक बॅच आहेत` };
  return { batch: matches[0] };
}

function lineAvailable(si) {
  if (si?.availableQuantity == null || si.availableQuantity === "") return int(si?.totalQuantity);
  return int(si.availableQuantity);
}

async function locateBatch(cmd) {
  const label = `${cmd.shed} ${cmd.batchNumber.replace(/^RB\s+/i, "")}`;
  const found = await findBatch(cmd.batchNumber);
  if (found.error) return { ok: false, reply: found.error.replace(cmd.batchNumber, label) };
  const docs = await PlantOutward.find({ batchId: found.batch._id });
  const lines = [];
  for (const doc of docs) {
    for (const si of doc.secondaryInward || []) {
      if (!pollyhouseMatchesFilter(si.pollyhouse, cmd.shed)) continue;
      lines.push({ doc, si, available: lineAvailable(si), total: int(si.totalQuantity) });
    }
  }
  if (!lines.length) return { ok: false, reply: `❌ *${label}* या शेडवर नाही` };
  const available = lines.reduce((sum, line) => sum + line.available, 0);
  const total = lines.reduce((sum, line) => sum + line.total, 0);
  return {
    ok: true,
    kind: "batch",
    batch: found.batch,
    lines,
    label,
    remaining: available,
    sowed: total,
    low: sowingCountIsLow(available, total),
  };
}

export async function prepareSowingStockCommand(cmd) {
  const located = cmd.kind === "batch" ? await locateBatch(cmd) : await locateSowing(cmd);
  if (!located.ok) return located;
  if (!located.low) return { ok: true, low: false, located };
  return {
    ok: true,
    low: true,
    located,
    reply: formatSowingCountQuestion({
      label: located.label,
      remaining: located.remaining,
      action: cmd.action,
      qty: cmd.qty,
      place: cmd.kind === "batch" ? "batch" : "sowing",
    }),
  };
}

function notEnough(label, have, want) {
  return `❌ *${label}* वर *${fmt(have)}* रोपे आहेत\nतुम्ही *${fmt(want)}* देत आहात`;
}

function marathiError(err, label, want) {
  const msg = String(err?.message || err || "");
  const only = msg.match(/Only (\d+) plants/i);
  if (only) return notEnough(label, only[1], want);
  if (/जुनी sowing सापडली नाही|आधीच/.test(msg)) return `❌ ${msg}`;
  if (/not found/i.test(msg)) return `❌ *${label}* सापडले नाही`;
  return `❌ ${msg}`;
}

async function destroySowing(entry, qty, label) {
  const figs = figuresOf(entry);
  if (qty > figs.remaining) throw new AppError(`Only ${figs.remaining} plants are still here`, 400);
  if (entry.sowingRequestId) {
    const found = await findSowBatchForRequest(entry.sowingRequestId);
    const hit = found?.[0];
    if (hit?.slotId) {
      await destroySowBatchPlants({
        slotId: hit.slotId,
        sowingRequestId: entry.sowingRequestId,
        quantity: qty,
        reason: "WhatsApp मृत्यू",
      });
      const fresh = await SowingEntry.findById(entry._id);
      return figuresOf(fresh || entry).remaining;
    }
  }
  entry.destroyedPlants = int(entry.destroyedPlants) + qty;
  const stamped = restamp(entry.toObject());
  entry.excessPlants = stamped.excessPlants;
  entry.remainingPlants = stamped.remainingPlants;
  entry.bufferPlants = stamped.bufferPlants;
  await entry.save();
  return int(stamped.remainingPlants);
}

function actionText(result) {
  return typeof result === "string" ? result : result?.text || "";
}

async function applySowingAction(cmd, entry, label) {
  const entryId = String(entry._id);
  if (cmd.action === "mortality") {
    const remaining = await destroySowing(entry, cmd.qty, label);
    return {
      text: [`✅ मृत्यू *${fmt(cmd.qty)}*`, `*${label}*`, `उरले *${fmt(remaining)}*`].join("\n"),
      meta: { kind: "sowing", entryId },
    };
  }
  if (cmd.action === "excess") {
    const added = await addSowingPlants(entry._id, cmd.qty, undefined, "WhatsApp जास्त");
    return {
      text: [`✅ जास्त *${fmt(cmd.qty)}* sowing मध्ये घातले`, `*${label}*`, `उरले *${fmt(added.remaining)}*`].join("\n"),
      meta: { kind: "sowing", entryId },
    };
  }
  const moved = await moveSowingPlantsToOld(entry._id, cmd.qty, undefined);
  return {
    text: [
      `✅ *${fmt(cmd.qty)}* जुने मध्ये हलवले`,
      `*${label}* मधून काढले`,
      `जुने उरले *${fmt(moved.targetRemaining)}*`,
    ].join("\n"),
    meta: { kind: "sowing", entryId, targetEntryId: moved.targetEntryId || "" },
  };
}

async function bumpSlotActual(slotId, delta, reason) {
  if (!slotId || !delta || !mongoose.isValidObjectId(String(slotId))) return;
  const plantSlot = await PlantSlot.findOne({ "subtypeSlots.slots._id": slotId });
  if (!plantSlot) return;
  let slot = null;
  for (const subtype of plantSlot.subtypeSlots || []) {
    slot = subtype.slots.id(slotId);
    if (slot) break;
  }
  if (!slot) return;
  const next = Math.max(0, int(slot.actualPlants) + delta);
  applyStockFieldUpdates(slot, { actualPlants: next }, undefined, reason);
  await plantSlot.save({ validateBeforeSave: true });
}

function refreshLineStatus(si) {
  const avail = lineAvailable(si);
  const total = int(si.totalQuantity);
  if (avail <= 0) si.transferStatus = "fully_transferred";
  else if (total > avail) si.transferStatus = "partially_transferred";
  else si.transferStatus = "available";
}

async function changeBatchLines(lines, qty, mode) {
  let rest = qty;
  const touched = new Map();
  const slotDeltas = [];
  const ordered = [...lines].sort((a, b) => {
    const ad = new Date(a.si.secondaryInwardDate || 0).getTime();
    const bd = new Date(b.si.secondaryInwardDate || 0).getTime();
    return mode === "add" ? bd - ad : ad - bd;
  });
  if (mode === "add") {
    const line = ordered[0];
    if (!line) throw new AppError("या शेडवर एन्ट्री नाही", 400);
    const avail = lineAvailable(line.si);
    line.si.availableQuantity = avail + qty;
    line.si.totalQuantity = int(line.si.totalQuantity) + qty;
    if (line.si.linkedBookingSlotId) {
      line.si.slotStockSyncedPlants = int(line.si.slotStockSyncedPlants) + qty;
      slotDeltas.push({ slotId: line.si.linkedBookingSlotId, delta: qty });
    }
    refreshLineStatus(line.si);
    touched.set(line.doc, true);
    rest = 0;
  } else {
    for (const line of ordered) {
      if (rest <= 0) break;
      const avail = lineAvailable(line.si);
      const take = Math.min(rest, avail);
      if (take < 1) continue;
      line.si.availableQuantity = avail - take;
      line.si.totalQuantity = Math.max(0, int(line.si.totalQuantity) - take);
      const synced = int(line.si.slotStockSyncedPlants);
      const slotDec = Math.min(take, synced);
      line.si.slotStockSyncedPlants = synced - slotDec;
      if (slotDec > 0 && line.si.linkedBookingSlotId) {
        slotDeltas.push({ slotId: line.si.linkedBookingSlotId, delta: -slotDec });
      }
      refreshLineStatus(line.si);
      touched.set(line.doc, true);
      rest -= take;
    }
  }
  if (rest > 0) throw new AppError(`Only ${qty - rest} plants are left on this entry`, 400);
  for (const doc of touched.keys()) await doc.save({ validateBeforeSave: true });
  for (const slot of slotDeltas) {
    await bumpSlotActual(slot.slotId, slot.delta, mode === "add" ? "WhatsApp जास्त" : "WhatsApp जुने");
  }
}

async function applyBatchAction(cmd, located) {
  const { lines, batch, label } = located;
  const have = lines.reduce((sum, line) => sum + line.available, 0);
  if (cmd.action !== "excess" && cmd.qty > have) throw new AppError(`Only ${have} plants are left on this entry`, 400);

  if (cmd.action === "mortality") {
    let rest = cmd.qty;
    const ordered = [...lines].sort(
      (a, b) => new Date(a.si.secondaryInwardDate || 0) - new Date(b.si.secondaryInwardDate || 0)
    );
    for (const line of ordered) {
      if (rest <= 0) break;
      const take = Math.min(rest, line.available);
      if (take < 1) continue;
      await destroySecondaryInwardPlants({
        batchId: batch._id,
        secondaryInwardId: line.si._id,
        quantity: take,
        reason: "WhatsApp मृत्यू",
      });
      rest -= take;
    }
    if (rest > 0) throw new AppError(`Only ${cmd.qty - rest} plants are left on this entry`, 400);
    return {
      text: [`✅ मृत्यू *${fmt(cmd.qty)}*`, `*${label}*`, `उरले *${fmt(have - cmd.qty)}*`].join("\n"),
      meta: { kind: "batch", batchId: String(batch._id), shed: cmd.shed || "", batchNumber: cmd.batchNumber || "" },
    };
  }

  if (cmd.action === "excess") {
    await changeBatchLines(lines, cmd.qty, "add");
    return {
      text: [`✅ जास्त *${fmt(cmd.qty)}* बॅच मध्ये घातले`, `*${label}*`, `उरले *${fmt(have + cmd.qty)}*`].join("\n"),
      meta: { kind: "batch", batchId: String(batch._id), shed: cmd.shed || "", batchNumber: cmd.batchNumber || "" },
    };
  }

  const old = await SowingEntry.findOne({
    oldBatch: true,
    isIrrelevant: { $ne: true },
    plantId: batch.plantCmsId,
    ...(batch.plantSubtypeId ? { subtypeId: batch.plantSubtypeId } : {}),
  }).sort({ remainingPlants: -1 });
  const fallback = old
    ? null
    : await SowingEntry.findOne({
        oldBatch: true,
        isIrrelevant: { $ne: true },
        plantId: batch.plantCmsId,
      }).sort({ remainingPlants: -1 });
  const target = old || fallback;
  if (!target) throw new AppError("या वाणाची जुनी sowing सापडली नाही", 400);
  await changeBatchLines(lines, cmd.qty, "remove");
  try {
    const added = await addSowingPlants(target._id, cmd.qty, undefined, `WhatsApp जुने ${label}`);
    return {
      text: [
        `✅ *${fmt(cmd.qty)}* जुने मध्ये हलवले`,
        `*${label}* मधून काढले`,
        `जुने उरले *${fmt(added.remaining)}*`,
      ].join("\n"),
      meta: {
        kind: "batch",
        batchId: String(batch._id),
        shed: cmd.shed || "",
        batchNumber: cmd.batchNumber || "",
        targetEntryId: String(target._id),
      },
    };
  } catch (err) {
    await changeBatchLines(lines, cmd.qty, "add");
    throw err;
  }
}

async function applyCountFirst(cmd, located, count) {
  if (!count || count.kind === "same" || int(count.qty) < 1) return "";
  const adjust = { ...cmd, action: count.kind, qty: int(count.qty) };
  if (located.kind === "batch") {
    const text = actionText(await applyBatchAction(adjust, located));
    return text.split("\n")[0];
  }
  const text = actionText(await applySowingAction(adjust, located.entry, located.label));
  return text.split("\n")[0];
}

export async function runSowingStockCommand(cmd, count = null) {
  const located = cmd.kind === "batch" ? await locateBatch(cmd) : await locateSowing(cmd);
  if (!located.ok) return { reply: located.reply, finished: true };
  let countLine = "";
  try {
    countLine = await applyCountFirst(cmd, located, count);
    const fresh = countLine
      ? cmd.kind === "batch"
        ? await locateBatch(cmd)
        : await locateSowing(cmd)
      : located;
    if (!fresh.ok) return { reply: countLine ? `${countLine}\n${fresh.reply}` : fresh.reply, finished: true };
    const applied =
      fresh.kind === "batch"
        ? await applyBatchAction(cmd, fresh)
        : await applySowingAction(cmd, fresh.entry, fresh.label);
    const body = actionText(applied);
    const meta = applied?.meta || {};
    if (!String(body).includes("❌")) {
      const stock =
        cmd.action === "mortality" ? -cmd.qty : cmd.action === "excess" ? cmd.qty : 0;
      await writeStockLog({
        action: cmd.action,
        qty: cmd.qty,
        label: fresh.label,
        entryId: meta.entryId || (fresh.kind === "sowing" ? String(fresh.entry?._id || "") : ""),
        targetEntryId: meta.targetEntryId || "",
        batchId: meta.batchId || "",
        shed: meta.shed || cmd.shed || "",
        batchNumber: meta.batchNumber || cmd.batchNumber || "",
        kind: meta.kind || fresh.kind || "",
        stockChange: stock,
        excessChange: cmd.action === "excess" ? cmd.qty : 0,
        note:
          cmd.action === "mortality"
            ? "Mortality. Stock decreased."
            : cmd.action === "excess"
              ? "Excess added into the sowing."
              : "Moved to Old. Removed from this sowing.",
      });
    }
    return { reply: countLine ? `${countLine}\n${body}` : body, finished: true };
  } catch (err) {
    const want = countLine || !count || count.kind === "same" ? cmd.qty : count.qty;
    const fail = marathiError(err, located.label, want);
    return {
      reply: countLine ? `${countLine}\n${fail}` : fail,
      finished: Boolean(countLine),
    };
  }
}

async function applyRemainingDelta(entry, label, targetRemaining) {
  const have = figuresOf(entry).remaining;
  const want = int(targetRemaining);
  const delta = want - have;
  const entryId = String(entry._id);
  if (delta === 0) {
    return {
      text: [`✅ *${label}*`, `आधीच उरले *${fmt(have)}*`].join("\n"),
      meta: { kind: "sowing", entryId, stockChange: 0, excessChange: 0, qty: want },
    };
  }
  if (delta > 0) {
    const added = await addSowingPlants(entry._id, delta, undefined, "WhatsApp update");
    return {
      text: [
        `✅ *${label}*`,
        `उरले *${fmt(added.remaining)}* (आधी *${fmt(have)}*)`,
        `+${fmt(delta)} जास्त`,
      ].join("\n"),
      meta: {
        kind: "sowing",
        entryId,
        stockChange: delta,
        excessChange: delta,
        qty: want,
      },
    };
  }
  const removed = await removeSowingPlants(entry._id, -delta, undefined, "WhatsApp update");
  return {
    text: [
      `✅ *${label}*`,
      `उरले *${fmt(removed.remaining)}* (आधी *${fmt(have)}*)`,
      `−${fmt(-delta)} कमी`,
    ].join("\n"),
    meta: {
      kind: "sowing",
      entryId,
      stockChange: delta,
      excessChange: 0,
      qty: want,
    },
  };
}

/** Set remaining to the typed qty via add/remove delta. */
export async function setSowingRemainingFromWhatsapp(cmd) {
  const located = await locateSowing(cmd);
  if (!located.ok) return { reply: located.reply, finished: true };
  try {
    const applied = await applyRemainingDelta(located.entry, located.label, cmd.qty);
    await writeStockLog({
      action: "update",
      qty: applied.meta.qty,
      label: located.label,
      entryId: applied.meta.entryId,
      kind: "sowing",
      stockChange: applied.meta.stockChange,
      excessChange: applied.meta.excessChange,
      note: "Remaining set from WhatsApp update.",
      sowingDate: cmd.dateIso || "",
    });
    return { reply: applied.text, finished: true };
  } catch (err) {
    return { reply: marathiError(err, located.label, cmd.qty), finished: true };
  }
}

/** Set remaining on a sowing list row (after Sowing Taiwan → 1-400). */
export async function setSowingRemainingByEntryId(entryId, targetRemaining, label = "") {
  const entry = await SowingEntry.findById(entryId);
  if (!entry || entry.isIrrelevant) {
    return { reply: "❌ sowing सापडली नाही", finished: true };
  }
  const shown = label || entryLabel(entry);
  try {
    const applied = await applyRemainingDelta(entry, shown, targetRemaining);
    await writeStockLog({
      action: "update",
      qty: applied.meta.qty,
      label: shown,
      entryId: applied.meta.entryId,
      kind: "sowing",
      stockChange: applied.meta.stockChange,
      excessChange: applied.meta.excessChange,
      note: "Remaining set from sowing list pick.",
    });
    return { reply: applied.text, finished: true };
  } catch (err) {
    return { reply: marathiError(err, shown, targetRemaining), finished: true };
  }
}

/** Move all or partial remaining into Mini Jumbo / Jumbo (create if missing). */
export async function runSowingMoveCommand(cmd) {
  const located = await locateSowing(cmd);
  if (!located.ok) return { reply: located.reply, finished: true };
  try {
    const moved = await moveSowingPlantsToNamed(
      located.entry._id,
      cmd.targetName,
      cmd.qty,
      undefined
    );
    const movedLabel =
      moved.movedAll || cmd.qty == null
        ? `सर्व ${fmt(moved.plants)}`
        : fmt(moved.plants);
    const reply = [
      `✅ *${located.label}* → *${moved.targetName}*`,
      `हलवले *${movedLabel}*`,
      `स्रोत बाकी *${fmt(moved.sourceRemaining)}*`,
      `*${moved.targetName}* बाकी *${fmt(moved.targetRemaining)}*`,
    ].join("\n");
    await writeStockLog({
      action: "move",
      qty: moved.plants,
      label: `${located.label} → ${moved.targetName}`,
      entryId: String(located.entry._id),
      targetEntryId: moved.targetEntryId || "",
      kind: "sowing",
      stockChange: 0,
      excessChange: 0,
      note: moved.created
        ? `Moved to new ${moved.targetName}.`
        : `Moved to ${moved.targetName}.`,
      sowingDate: cmd.dateIso || "",
    });
    return { reply, finished: true };
  } catch (err) {
    return {
      reply: marathiError(err, located.label, cmd.qty == null ? located.remaining : cmd.qty),
      finished: true,
    };
  }
}

async function linesForLoggedBatch(batchId, shed) {
  const docs = await PlantOutward.find({ batchId });
  const lines = [];
  for (const doc of docs) {
    for (const si of doc.secondaryInward || []) {
      if (shed && !pollyhouseMatchesFilter(si.pollyhouse, shed)) continue;
      lines.push({ doc, si, available: lineAvailable(si), total: int(si.totalQuantity) });
    }
  }
  return lines;
}

async function restoreBatchMortality(batchId, shed, qty) {
  const lines = await linesForLoggedBatch(batchId, shed);
  const ordered = [...lines].sort(
    (a, b) => new Date(b.si.secondaryInwardDate || 0) - new Date(a.si.secondaryInwardDate || 0)
  );
  let rest = qty;
  const touched = new Map();
  const slotDeltas = [];
  for (const line of ordered) {
    if (rest <= 0) break;
    const destroyed = int(line.si.destroyedQuantity);
    const take = Math.min(rest, destroyed);
    if (take < 1) continue;
    line.si.destroyedQuantity = destroyed - take;
    line.si.availableQuantity = lineAvailable(line.si) + take;
    refreshLineStatus(line.si);
    if (line.si.linkedBookingSlotId) {
      slotDeltas.push({ slotId: line.si.linkedBookingSlotId, delta: take });
    }
    touched.set(line.doc, true);
    rest -= take;
  }
  if (rest > 0) throw new AppError(`Only ${qty - rest} dead plants can be restored on this batch`, 400);
  for (const doc of touched.keys()) await doc.save({ validateBeforeSave: true });
  for (const slot of slotDeltas) await bumpSlotActual(slot.slotId, slot.delta, "WhatsApp edit restored plants");
}

/** Positive delta does more of the original move. Negative delta reverses that many plants. */
export async function changeSowingActivity(log, delta) {
  const change = Math.floor(Number(delta) || 0);
  if (!change) return { changed: 0 };
  const qty = Math.abs(change);
  const action = log.action;
  const batch = Boolean(log.batchId) && log.kind !== "sowing";

  if (batch) {
    const lines = await linesForLoggedBatch(log.batchId, log.shed);
    if (!lines.length) throw new AppError("That batch line was not found", 404);
    if (action === "mortality") {
      if (change > 0) {
        let rest = qty;
        const ordered = [...lines].sort(
          (a, b) => new Date(a.si.secondaryInwardDate || 0) - new Date(b.si.secondaryInwardDate || 0)
        );
        for (const line of ordered) {
          if (rest <= 0) break;
          const take = Math.min(rest, line.available);
          if (take < 1) continue;
          await destroySecondaryInwardPlants({
            batchId: log.batchId,
            secondaryInwardId: line.si._id,
            quantity: take,
            reason: "WhatsApp edit मृत्यू",
          });
          rest -= take;
        }
        if (rest > 0) throw new AppError(`Only ${qty - rest} plants are left on this entry`, 400);
      } else {
        await restoreBatchMortality(log.batchId, log.shed, qty);
      }
      return { changed: change };
    }
    if (action === "excess") {
      await changeBatchLines(lines, qty, change > 0 ? "add" : "remove");
      return { changed: change };
    }
    if (action === "old") {
      if (!log.targetEntryId) throw new AppError("This older move has no Old sowing saved, so it cannot be changed.", 400);
      if (change > 0) {
        await changeBatchLines(lines, qty, "remove");
        try {
          await addSowingPlants(log.targetEntryId, qty, undefined, "WhatsApp edit moved to Old");
        } catch (err) {
          await changeBatchLines(await linesForLoggedBatch(log.batchId, log.shed), qty, "add");
          throw err;
        }
      } else {
        await removeSowingPlants(log.targetEntryId, qty, undefined, "WhatsApp edit moved back from Old");
        await changeBatchLines(await linesForLoggedBatch(log.batchId, log.shed), qty, "add");
      }
      return { changed: change };
    }
  }

  if (!log.entryId) throw new AppError("This move has no sowing saved, so it cannot be changed.", 400);
  if (action === "mortality") {
    if (change > 0) {
      const entry = await SowingEntry.findById(log.entryId);
      if (!entry) throw new AppError("Sowing not found", 404);
      await destroySowing(entry, qty, entryLabel(entry));
    } else {
      await restoreSowingMortality(log.entryId, qty, undefined, "WhatsApp edit restored plants");
    }
    return { changed: change };
  }
  if (action === "excess") {
    if (change > 0) await addSowingPlants(log.entryId, qty, undefined, "WhatsApp edit added plants");
    else await removeSowingPlants(log.entryId, qty, undefined, "WhatsApp edit removed plants");
    return { changed: change };
  }
  if (action === "old") {
    if (!log.targetEntryId) throw new AppError("This older move has no Old sowing saved, so it cannot be changed.", 400);
    if (change > 0) await moveSowingPlantsToOld(log.entryId, qty, undefined);
    else {
      await removeSowingPlants(log.targetEntryId, qty, undefined, "WhatsApp edit moved back from Old");
      await addSowingPlants(log.entryId, qty, undefined, "WhatsApp edit returned plants");
    }
    return { changed: change };
  }
  throw new AppError("This move is changed from the vehicle, not from the sowing.", 400);
}
