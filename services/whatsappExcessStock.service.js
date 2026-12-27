/**
 * WhatsApp "stock WM" / "stock P".
 * Same excess cards as Ram Live: Ready, then each future ready date.
 */
import moment from "moment";
import PlantCms from "../models/plantCms.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { IST_OFFSET } from "../utility/istSlotDate.js";
import { sowingDayFigures, sowingEntryRemaining } from "../utility/safeZone.js";
import { coverYmd, excessDisplayCards } from "../utility/virtualCover.js";
import { availableCardGroups, excessWindowForPlant, loadBedExcessAdjustments } from "../utility/bedExcessSplit.js";

const PLANTS = [
  { id: "watermelon", title: "Watermelon", heading: "टरबूज", keys: ["wm", "watermelon"] },
  { id: "papaya", title: "Papaya", heading: "पपई", keys: ["p", "papaya"] },
];

const SELECT =
  "sourceBatchId plantId subtypeId requestNumber sowDay sowingDate sowingName plantReadyDate shedName nurseryCode plantsSowed plantsReceived destroyedPlants dispatchedPlants remainingPlants readyPlantsReceived orderCoveredPlants bufferPlants sowingBufferPct mortalityMovedToExcess excessMovedToMortality plantsMarkedSellable noMortalityReserve isIrrelevant";

export function parseStockPlantQuery(text) {
  const raw = String(text || "")
    .trim()
    .replace(/\s+/g, " ");
  const match = raw.match(/^(?:stock|stocks)\s*[:\-]?\s*([a-z]+)$/i);
  if (!match) return null;
  const key = match[1].toLowerCase();
  return PLANTS.find((plant) => plant.keys.includes(key)) || null;
}

function fmt(n) {
  return Math.trunc(Number(n) || 0).toLocaleString("en-IN");
}

function dayLabel(ymd) {
  const [year, month, day] = String(ymd || "").split("-");
  if (!year || !month || !day) return "";
  return `${day}/${month}`;
}

function stockLine(label, plants) {
  return `*${label}* - ${fmt(plants)}`;
}

/** One variety block. Zero lines are left out. */
export function formatVarietyStock(name, cards) {
  const lines = [];
  for (const card of cards || []) {
    if (card.isReady) {
      if (card.remaining > 0) lines.push(stockLine("Ready", card.remaining));
      if (card.miniJumbo > 0) lines.push(stockLine("Mini Jumbo", card.miniJumbo));
      continue;
    }
    const day = dayLabel(card.key);
    if (card.remaining > 0 && day) lines.push(stockLine(day, card.remaining));
  }
  if (!lines.length) return "";
  return [`*${name}*`, ...lines].join("\n");
}

export function formatExcessStockReply(title, blocks) {
  const body = (blocks || []).filter(Boolean);
  if (!body.length) return `*${title}*\nबुकिंग नाही.`;
  return `*${title} — बुकिंग घेऊ शकतो*\n\n${body.join("\n\n")}`;
}

function todayYmd() {
  return moment().utcOffset(IST_OFFSET).format("YYYY-MM-DD");
}

function stockRow(doc) {
  const expectedReady = sowingDayFigures(doc).expectedReady;
  const dispatchedPlants = Math.max(0, Math.floor(Number(doc.dispatchedPlants) || 0));
  return {
    batchId: String(doc.sourceBatchId || ""),
    requestNumber: doc.requestNumber || "",
    sowingDate: coverYmd(doc.sowDay || doc.sowingDate),
    plantReadyDate: coverYmd(doc.plantReadyDate),
    shedName: doc.shedName || "",
    nurseryCode: String(doc.nurseryCode || "").trim().toUpperCase(),
    plantsReceived: Math.max(0, Math.floor(Number(doc.plantsReceived) || 0)),
    sowingName: String(doc.sowingName || "").trim(),
    expectedReady,
    dispatchedPlants,
    remaining: sowingEntryRemaining(doc),
    plantsSowed: doc.plantsSowed,
    destroyedPlants: doc.destroyedPlants || 0,
    orderCoveredPlants: doc.orderCoveredPlants || 0,
    sowingBufferPct: doc.sowingBufferPct,
    noMortalityReserve: Boolean(doc.noMortalityReserve),
    mortalityMovedToExcess: doc.mortalityMovedToExcess || 0,
    excessMovedToMortality: doc.excessMovedToMortality || 0,
    plantsMarkedSellable: doc.plantsMarkedSellable || 0,
    subtypeId: String(doc.subtypeId || ""),
  };
}

export async function buildExcessStockReply(plantQuery) {
  const plant = await PlantCms.findOne({
    name: new RegExp(`^${plantQuery.id}$`, "i"),
  })
    .select("name subtypes._id subtypes.name")
    .lean();
  if (!plant) return `*${plantQuery.heading}*\nPlant not found.`;

  const docs = await SowingEntry.find({ plantId: plant._id, isIrrelevant: { $ne: true } })
    .select(SELECT)
    .lean();
  const bySubtype = new Map();
  for (const doc of docs) {
    if (sowingEntryRemaining(doc) < 1) continue;
    const key = String(doc.subtypeId || "");
    const rows = bySubtype.get(key) || [];
    rows.push(stockRow(doc));
    bySubtype.set(key, rows);
  }
  const adjust = await loadBedExcessAdjustments([String(plant._id)]);
  const today = todayYmd();
  const window = excessWindowForPlant(plant.name);
  const blocks = availableCardGroups(plant.subtypes || [])
    .map((group) => {
      const rows = (group.members || []).flatMap((member) => bySubtype.get(String(member._id || "")) || []);
      const cards = excessDisplayCards(rows, today, adjust, window);
      return { name: group.subtypeName || "", cards, plants: cards.reduce((sum, card) => sum + Math.max(0, card.remaining) + Math.max(0, card.miniJumbo), 0) };
    })
    .filter((block) => block.plants > 0)
    .sort((a, b) => b.plants - a.plants || a.name.localeCompare(b.name))
    .map((block) => formatVarietyStock(block.name, block.cards));

  return formatExcessStockReply(plantQuery.heading, blocks);
}
