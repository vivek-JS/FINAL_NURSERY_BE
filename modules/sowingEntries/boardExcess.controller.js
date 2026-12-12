import SowingEntry from "../../models/sowingEntry.model.js";
import { boardGroup, boardToday, rowsFromEntries } from "./boardExcessFromEntries.js";
import { ensureHotPathIndexes } from "../../services/ensureHotPathIndexes.service.js";

const FIELDS = [
  "plantId",
  "subtypeId",
  "plantReadyDate",
  "plantsSowed",
  "orderCoveredPlants",
  "bufferPlants",
  "sowingBufferPct",
  "excessPlants",
  "mortalityMovedToExcess",
  "excessMovedToMortality",
  "noMortalityReserve",
  "isIrrelevant",
].join(" ");

const BOARD_CACHE = new Map();

/** GET /sowing/entries/board-excess?group= — compare excess for the live capacity tab. */
export async function getEntriesBoardExcess(req, res) {
  ensureHotPathIndexes();
  const today = boardToday();
  const group = req.query.group;
  const cacheKey = `${today.format("YYYY-MM-DD")}|${boardGroup(group)}`;
  const hit = BOARD_CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < 12_000) {
    return res.json(hit.body);
  }
  const docs = await SowingEntry.find({
    isIrrelevant: { $ne: true },
    plantsSowed: { $gt: 0 },
  })
    .select(FIELDS)
    .lean();
  const body = {
    success: true,
    source: "sowingentries",
    today: today.format("YYYY-MM-DD"),
    groupDays: boardGroup(group),
    rows: rowsFromEntries(docs, { today, groupDays: group }),
  };
  BOARD_CACHE.set(cacheKey, { at: Date.now(), body });
  if (BOARD_CACHE.size > 20) {
    const oldest = BOARD_CACHE.keys().next().value;
    BOARD_CACHE.delete(oldest);
  }
  return res.json(body);
}
