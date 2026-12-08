import moment from "moment";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { IST_OFFSET } from "../utility/istSlotDate.js";
import { OVERDUE_LOOKBACK_DAYS } from "../utility/capacityBoardMetrics.js";
import { istDay } from "../utility/dispatchLagwadBuckets.js";
import { sowDayFrom } from "../modules/sowingEntries/mapSowingEntry.js";
import { buildDispatchSchedule, scheduleBounds, scheduleCropKey } from "../utility/dispatchSchedule.js";
import { physicalCountAsOn } from "./actualStock.service.js";
import { loadDueOrders, loadOpenLagwadLines } from "./dispatchLagwadSources.js";

/**
 * Banana, papaya, and watermelon. Deliveries are orders still to hand over.
 * A sowing-allowed crop takes stock from its sowings (plants left after mortality).
 * A crop that is not sowing-allowed takes stock from lagwad.
 */
export async function loadDispatchSchedule(now = moment().utcOffset(IST_OFFSET)) {
  const today = now.clone().startOf("day").format("YYYY-MM-DD");
  const bounds = scheduleBounds(today);
  const plants = await PlantCms.find({}).select("name sowingAllowed subtypes._id subtypes.name").lean();
  const matched = plants.filter((plant) => scheduleCropKey(plant.name));
  if (!matched.length) return buildDispatchSchedule({ today, crops: [], orders: [], lines: [] });

  const fromYear = Number(bounds.from.slice(0, 4));
  const toYear = Number(bounds.to.slice(0, 4));
  const years = [];
  for (let year = fromYear - 1; year <= toYear; year += 1) years.push(year);

  const rangeStart = istDay(bounds.from).subtract(OVERDUE_LOOKBACK_DAYS, "days").utc().toDate();
  const rangeEnd = istDay(bounds.to).endOf("day").utc().toDate();

  const sowingPlantIds = matched.filter((plant) => plant.sowingAllowed).map((plant) => plant._id);
  const [slotDocs, orderGroups, allLines, sowingEntries] = await Promise.all([
    PlantSlot.find({ plantId: { $in: matched.map((plant) => plant._id) }, year: { $in: years } })
      .select("plantId subtypeSlots.subtypeId subtypeSlots.slots._id")
      .lean(),
    Promise.all(
      matched.map(async (plant) => {
        const rows = await loadDueOrders({ plantId: plant._id, rangeStart, rangeEnd });
        return rows.map((row) => ({
          ...row,
          plantId: String(plant._id),
          subtypeId: row.plantSubtype ? String(row.plantSubtype) : "",
        }));
      })
    ),
    loadOpenLagwadLines(),
    sowingPlantIds.length
      ? SowingEntry.find({
          plantId: { $in: sowingPlantIds },
          isIrrelevant: { $ne: true },
          remainingPlants: { $gt: 0 },
          readyPlantsReceived: { $ne: false },
        })
          .select("plantId subtypeId plantReadyDate remainingPlants")
          .lean()
      : [],
  ]);

  const slotVariety = new Map();
  for (const doc of slotDocs) {
    const plantId = String(doc.plantId);
    for (const subtype of doc.subtypeSlots || []) {
      const subtypeId = String(subtype.subtypeId || "");
      for (const slot of subtype.slots || []) {
        if (slot?._id) slotVariety.set(String(slot._id), { plantId, subtypeId });
      }
    }
  }

  const lines = [];
  for (const line of allLines) {
    const variety = slotVariety.get(String(line.slotId));
    if (!variety) continue;
    lines.push({ ...line, plantId: variety.plantId, subtypeId: variety.subtypeId });
  }

  const liveCountByPlant = {};
  for (const plant of matched) liveCountByPlant[plant.name] = physicalCountAsOn(plant.name);

  return buildDispatchSchedule({
    today,
    crops: matched.map((plant) => ({
      plantId: String(plant._id),
      plantName: plant.name,
      sowingAllowed: plant.sowingAllowed === true,
      subtypes: (plant.subtypes || []).map((subtype) => ({
        subtypeId: String(subtype._id),
        subtypeName: subtype.name || "Variety",
      })),
    })),
    orders: orderGroups.flat(),
    lines,
    sowings: (sowingEntries || []).map((entry) => ({
      plantId: String(entry.plantId),
      subtypeId: entry.subtypeId ? String(entry.subtypeId) : "",
      expectedReadyDate: sowDayFrom(entry.plantReadyDate),
      plants: Math.floor(Number(entry.remainingPlants) || 0),
    })),
    liveCountByPlant,
  });
}
