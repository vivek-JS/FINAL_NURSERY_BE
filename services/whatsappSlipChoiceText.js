import {
  isBananaPlantName,
  parseLooseSowingDate,
  piecesFromCrates,
  splitDispatchPlantLabel,
  summarizeVarietyCrates,
} from "./hardeningWhatsappLoadParser.service.js";

export const SOWING_PICK_HEADING = "सोइंग निवडा";

export const SLIP_SOWING_CHOICE_FOOTER =
  "1 वरील sowing ने गाडी भरा\n2 sowing निवडा\n3 copy paste";
export const SLIP_EMPTY_VEHICLE_LINE = "4 गाडी खाली करणे";

export function slipChoiceFooter({ canEmpty = false } = {}) {
  return canEmpty
    ? `${SLIP_SOWING_CHOICE_FOOTER}\n${SLIP_EMPTY_VEHICLE_LINE}`
    : SLIP_SOWING_CHOICE_FOOTER;
}

export const SOWING_CHANGE_FORMAT = "26/11 1000  06/12 4000";
export const SOWING_PICK_NUMBERS = "1 5 4 13";
export const SOWING_PICK_FORMAT = "2-3000 4-500";
export const SOWING_PICK_MIXED = "2 3 4-5000";
export const BANANA_FILL_FORMAT = "पुरंदर 1233 11999";
export const SLIP_DIVIDER = "------";

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function nameAlreadyHasDate(name, day) {
  const title = String(name || "");
  const date = String(day || "");
  if (!title || !date) return false;
  if (title.includes(date)) return true;
  const parts = date.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!parts) return false;
  const padded = `${parts[1].padStart(2, "0")}/${parts[2].padStart(2, "0")}`;
  return title.includes(padded);
}

function cropVarietyTail(crop) {
  return String(String(crop || "").split("·").pop() || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/** Pandurang ↔ GH15 share one slip block (same plant, name only differs). */
function isPandurangCrop(crop) {
  const key = cropVarietyTail(crop);
  return key === "pandurang" || key === "gh15" || key === "15no" || key === "gh15no";
}

/** Taiwan ↔ GH Taiwan share one slip block. */
function isTaiwanCrop(crop) {
  const key = cropVarietyTail(crop);
  return key === "taiwan" || key === "ghtaiwan" || key === "तायवान";
}

/** Crates to load, once under the variety name. Same three lines as the vehicle slip. */
export function formatVarietyLoadLines(pieces) {
  if (!Array.isArray(pieces) || !pieces.length) return [];
  const summary = summarizeVarietyCrates(pieces);
  if (summary.totalCrates < 1 && summary.loosePlants < 1) return [];
  const full = summary.fullCrates;
  const total = summary.totalCrates;
  const plants = summary.totalPlants;
  const word = (n) => (Number(n) === 1 ? "crate" : "crates");
  return [
    `*${fmt(full)} ${word(full)}*`,
    `${fmt(summary.loosePlants)} loose plants`,
    SLIP_DIVIDER,
    `*Total ${fmt(total)} ${word(total)}*`,
    plants > 0 ? SLIP_DIVIDER : "",
    plants > 0 ? `*${fmt(plants)} plants*` : "",
  ].filter(Boolean);
}

/** GH sowing on the list: GH, or GH-26/11 when it has a date. */
export function formatGhSowingTitle(date = "") {
  const day = String(date || "").trim();
  return day ? `GH-${day}` : "GH";
}

/** Pandurang row is the date and the plants. Crates sit under the variety name. */
export function formatPandurangSowingLine(index, row = {}) {
  return formatSowingChangeLine(index, row);
}

/** One sowing row: date like 19/11, quantity highlighted, no crop name. */
export function formatSowingChangeLine(index, { name = "", date = "", available = 0 } = {}) {
  const title = String(name || "").trim();
  const day = String(date || "").trim();
  let head = title || day || "sowing";
  if (day && title && !nameAlreadyHasDate(title, day)) head = `${title} *${day}*`;
  else head = `*${head}*`;
  return `${index}) ${head} —> *${fmt(available)}*`;
}

/**
 * Stock list row: unnamed dated entry = "sowing"; show sowed + remaining.
 *   2) sowing *23/11* —> sowed *12,000* · उरले *9,425*
 *   3) Fresh *12/12* —> sowed *50,000* · उरले *47,500*
 */
export function formatStockSowingLine(index, { name = "", date = "", available = 0, sowed = 0 } = {}) {
  const day = String(date || "").trim();
  let title = String(name || "").trim();
  if (!title || /^active$/i.test(title)) title = "sowing";
  let head;
  if (day && title.toLowerCase() === "sowing") head = `sowing *${day}*`;
  else if (day && !nameAlreadyHasDate(title, day)) head = `${title} *${day}*`;
  else head = `*${title || day || "sowing"}*`;
  const left = Math.max(0, Math.floor(Number(available) || 0));
  const sown = Math.max(0, Math.floor(Number(sowed) || 0));
  if (sown > 0) return `${index}) ${head} —> sowed *${fmt(sown)}* · उरले *${fmt(left)}*`;
  return `${index}) ${head} —> उरले *${fmt(left)}*`;
}

export function formatSowingChangeList(transportId, items) {
  return [
    `TID ${transportId}`,
    SOWING_PICK_HEADING,
    ...(items || []).map((item, index) =>
      formatSowingChangeLine(item.index || index + 1, item)
    ),
    "",
    SOWING_CHANGE_FORMAT,
  ].join("\n");
}

/** All sowings on the vehicle, grouped by cavity, numbered from 1. One banana adds its load line at the bottom. */
export function formatCavitySowingList(transportId, candidates, { bananaQty = 0, needLine = "" } = {}) {
  const cavities = new Map();
  for (const item of candidates || []) {
    const cavity = String(item.cavity || "").trim() || "Sowing";
    if (!cavities.has(cavity)) cavities.set(cavity, new Map());
    const varieties = cavities.get(cavity);
    const crop = String(item.crop || "").trim() || "Sowing";
    if (!varieties.has(crop)) varieties.set(crop, []);
    varieties.get(crop).push(item);
  }
  const lines = [`TID ${transportId}`];
  if (String(needLine || "").trim()) lines.push(String(needLine).trim());
  lines.push(SOWING_PICK_HEADING);
  let firstVariety = true;
  for (const [cavity, varieties] of cavities) {
    for (const [crop, labels] of varieties) {
      if (!firstVariety) lines.push(SLIP_DIVIDER);
      firstVariety = false;
      lines.push("");
      lines.push(`*${cavity}*`);
      const paired = isPandurangCrop(crop) || isTaiwanCrop(crop);
      const name = isPandurangCrop(crop) ? "Pandurang" : isTaiwanCrop(crop) ? "Taiwan" : crop;
      if (labels.every((item) => item?.filled)) {
        if (name && name !== "Sowing") lines.push(name);
        lines.push("भरले");
        continue;
      }
      if (name && name !== "Sowing") lines.push(name);
      const loaded = labels.reduce((max, item) => Math.max(max, Number(item?.loaded) || 0), 0);
      if (loaded > 0) lines.push(`भरले *${fmt(loaded)}*`);
      const pieces = labels.find((item) => Array.isArray(item?.pieces) && item.pieces.length)?.pieces;
      const crateLines = formatVarietyLoadLines(pieces);
      for (const line of crateLines) lines.push(line);
      const sowingRows = labels.filter((item) => !(item && item.filled));
      if (crateLines.length && sowingRows.length) lines.push(SLIP_DIVIDER);
      for (const item of labels) {
        if (paired && item && item.available != null) {
          lines.push(
            formatPandurangSowingLine(item.index, {
              name: item.displayName,
              date: item.displayDate,
              available: item.available,
            })
          );
        } else if (!(item && item.filled)) {
          lines.push(item.label || item);
        }
      }
    }
  }
  lines.push("");
  lines.push(SLIP_DIVIDER);
  if (Math.floor(Number(bananaQty) || 0) > 0) lines.push(BANANA_FILL_FORMAT);
  return lines.join("\n");
}

export function formatVarietyChangeAsk(transportId, varieties) {
  return [
    `TID ${transportId}`,
    "कोणती variety?",
    ...(varieties || []).map((row, index) => {
      const crop = [row.plant, row.variety].filter(Boolean).join(" · ") || "Variety";
      return `${index + 1}) ${crop}`;
    }),
  ].join("\n");
}

/** Every sowing variety on the slip. A linked sowing keeps its date; the rest are prefilled. */
export function slipChoiceVarieties(plantsDetails, sowingsByKey) {
  const varieties = [];
  (plantsDetails || []).forEach((row) => {
    const split = splitDispatchPlantLabel(row?.name);
    const plant = split.plant || "";
    const variety = split.variety || "";
    if (isBananaPlantName(plant) || isBananaPlantName(row?.name)) return;
    const idKey = `${String(row?.plantId || "").trim()}\0${String(row?.subTypeId || "").trim()}`;
    const linked = sowingsByKey instanceof Map ? sowingsByKey.get(idKey) || [] : [];
    const token = String(linked[0]?.label || "").match(/\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?/);
    const dateIso = token ? parseLooseSowingDate(token[0]) : "";
    const pieces = piecesFromCrates(row?.crates);
    const fromCrates = pieces.reduce((sum, piece) => sum + (Number(piece.plants) || 0), 0);
    const qty = fromCrates > 0 ? fromCrates : Number(row?.totalPlants ?? row?.quantity) || 0;
    if (qty < 1) return;
    varieties.push({ plant, variety, qty, dateIso });
  });
  return varieties;
}

function shortDay(iso) {
  const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  return `${Number(match[3])}/${Number(match[2])}`;
}

function pasteVarietyName(variety) {
  return String(variety || "")
    .trim()
    .replace(/(\D)\s+(\d+)\s*$/, "$1-$2");
}

/**
 * Block the sender copies back to fill this vehicle.
 * A linked sowing keeps its date. Varieties with none are qty only — the load adds the sowing.
 */
export function formatSlipFillPaste(transportId, varieties) {
  const tid = String(transportId || "").trim();
  const lines = [];
  for (const row of varieties || []) {
    if (isBananaPlantName(row?.plant) || isBananaPlantName(row?.variety)) continue;
    const variety = pasteVarietyName(row?.variety);
    const qty = Math.floor(Number(row?.qty) || 0);
    if (!variety || qty < 1) continue;
    const day = shortDay(row?.dateIso);
    lines.push(day ? `${variety} ${day} ${qty}` : `${variety} ${qty}`);
  }
  if (!tid || !lines.length) return "";
  return [`D ${tid}`, lines.join(`\n${SLIP_DIVIDER}\n`)].join("\n");
}
