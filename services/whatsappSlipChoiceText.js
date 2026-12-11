import {
  isBananaPlantName,
  parseLooseSowingDate,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "./hardeningWhatsappLoadParser.service.js";

export const SLIP_SOWING_CHOICE_FOOTER = "1 वरील sowing ने गाडी भरा\n2 sowing बदला\n3 copy paste";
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

function isPandurangCrop(crop) {
  const variety = String(crop || "")
    .split("·")
    .pop();
  return /^pandurang$/i.test(String(variety || "").trim());
}

function cavityPlantCount(cavity) {
  const match = String(cavity || "").match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

/** Pandurang row: "11) Fresh *24/11* — Pandurang- *18,120* - 402 crates +30". */
export function formatPandurangSowingLine(index, { name = "", date = "", available = 0, perCrate = 0 } = {}) {
  const qty = Math.max(0, Math.floor(Number(available) || 0));
  const per = Math.max(0, Math.floor(Number(perCrate) || 0));
  const crates = per > 0 ? Math.floor(qty / per) : 0;
  const loose = per > 0 ? qty % per : 0;
  const cratePart = [
    crates > 0 ? `${fmt(crates)} ${crates === 1 ? "crate" : "crates"}` : "",
    loose > 0 ? `+${fmt(loose)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const title = String(name || "").trim();
  const day = String(date || "").trim();
  let head = "";
  if (title && day && !nameAlreadyHasDate(title, day)) head = `${title} *${day}*`;
  else if (title) head = title;
  else if (day) head = `*${day}*`;
  const qtyPart = `Pandurang- *${fmt(qty)}*${cratePart ? ` - ${cratePart}` : ""}`;
  return head ? `${index}) ${head} — ${qtyPart}` : `${index}) ${qtyPart}`;
}

/** One sowing row: date like 19/11, quantity highlighted, no crop name. */
export function formatSowingChangeLine(index, { name = "", date = "", available = 0 } = {}) {
  const title = String(name || "").trim();
  const day = String(date || "").trim();
  let head = title || day || "sowing";
  if (day && title && !nameAlreadyHasDate(title, day)) head = `${title} *${day}*`;
  else head = `*${head}*`;
  return `${index}) ${head} — बाकी *${fmt(available)}*`;
}

export function formatSowingChangeList(transportId, items) {
  return [
    `TID ${transportId}`,
    "सोइंग बदला",
    ...(items || []).map((item, index) =>
      formatSowingChangeLine(item.index || index + 1, item)
    ),
    "",
    SOWING_CHANGE_FORMAT,
  ].join("\n");
}

/** All sowings on the vehicle, grouped by cavity, numbered from 1. One banana adds its load line at the bottom. */
export function formatCavitySowingList(transportId, candidates, { bananaQty = 0 } = {}) {
  const cavities = new Map();
  for (const item of candidates || []) {
    const cavity = String(item.cavity || "").trim() || "Sowing";
    if (!cavities.has(cavity)) cavities.set(cavity, new Map());
    const varieties = cavities.get(cavity);
    const crop = String(item.crop || "").trim() || "Sowing";
    if (!varieties.has(crop)) varieties.set(crop, []);
    varieties.get(crop).push(item);
  }
  const lines = [`TID ${transportId}`, "सोइंग बदला"];
  let firstVariety = true;
  for (const [cavity, varieties] of cavities) {
    let cavityPrinted = false;
    for (const [crop, labels] of varieties) {
      if (!firstVariety) lines.push(SLIP_DIVIDER);
      firstVariety = false;
      if (!cavityPrinted) {
        lines.push("");
        lines.push(`*${cavity}*`);
        cavityPrinted = true;
      }
      const pandurang = isPandurangCrop(crop);
      if (crop && crop !== "Sowing") lines.push(pandurang ? "Pandurang" : crop);
      for (const item of labels) {
        if (pandurang && item && item.available != null) {
          lines.push(
            formatPandurangSowingLine(item.index, {
              name: item.displayName,
              date: item.displayDate,
              available: item.available,
              perCrate: item.perCrate || cavityPlantCount(item.cavity),
            })
          );
        } else {
          lines.push(item.label || item);
        }
      }
    }
  }
  lines.push("");
  lines.push(SOWING_PICK_NUMBERS);
  lines.push(SOWING_PICK_FORMAT);
  lines.push(SOWING_PICK_MIXED);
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
