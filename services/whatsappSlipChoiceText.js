import {
  isBananaPlantName,
  parseLooseSowingDate,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "./hardeningWhatsappLoadParser.service.js";

export const SLIP_SOWING_CHOICE_FOOTER = "1 वरील sowing ने गाडी भरा\n2 sowing बदला";

export const SOWING_CHANGE_FORMAT = "26/11 1000  06/12 4000";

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
