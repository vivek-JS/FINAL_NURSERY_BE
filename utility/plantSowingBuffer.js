import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";

/** Prefer subtype sowingMortality, then plant sowingMortality, then sowingBuffer. */
export function plantMortalityPct(plant, subtypeId = null) {
  if (subtypeId != null && Array.isArray(plant?.subtypes)) {
    const subtype = plant.subtypes.find(
      (row) => String(row?._id) === String(subtypeId)
    );
    if (
      subtype?.sowingMortality != null &&
      Number.isFinite(Number(subtype.sowingMortality))
    ) {
      return Math.max(0, Number(subtype.sowingMortality));
    }
  }
  if (plant?.sowingMortality != null && Number.isFinite(Number(plant.sowingMortality))) {
    return Math.max(0, Number(plant.sowingMortality));
  }
  if (plant?.sowingBuffer != null && Number.isFinite(Number(plant.sowingBuffer))) {
    return Math.max(0, Number(plant.sowingBuffer));
  }
  return 0;
}

/** plantId → mortality % from Plant CMS. Missing plants are 0. */
export async function sowingBufferPctByPlantId(plantIds) {
  const ids = [
    ...new Set(
      (plantIds || [])
        .map((id) => String(id || ""))
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    ),
  ];
  if (!ids.length) return new Map();
  const rows = await PlantCms.find({ _id: { $in: ids } })
    .select("sowingMortality sowingBuffer subtypes._id subtypes.sowingMortality")
    .lean();
  return new Map(rows.map((plant) => [String(plant._id), plantMortalityPct(plant)]));
}

/** plantId|subtypeId → mortality % (subtype override when set). */
export async function sowingBufferPctByPlantSubtype(pairs) {
  const plantIds = [
    ...new Set(
      (pairs || [])
        .map((row) => String(row?.plantId || ""))
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    ),
  ];
  if (!plantIds.length) return new Map();
  const rows = await PlantCms.find({ _id: { $in: plantIds } })
    .select("sowingMortality sowingBuffer subtypes._id subtypes.sowingMortality")
    .lean();
  const byPlant = new Map(rows.map((plant) => [String(plant._id), plant]));
  const out = new Map();
  for (const row of pairs || []) {
    const plantId = String(row?.plantId || "");
    const subtypeId = row?.subtypeId != null ? String(row.subtypeId) : "";
    const key = subtypeId ? `${plantId}|${subtypeId}` : plantId;
    out.set(key, plantMortalityPct(byPlant.get(plantId), subtypeId || null));
  }
  return out;
}
