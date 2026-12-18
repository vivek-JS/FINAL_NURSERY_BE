import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";

/**
 * Parse plantLineItems from JSON body or FormData string.
 * @returns {object[]|null} normalized raw array, or null if absent/empty
 */
export function parsePlantLineItemsInput(raw) {
  if (raw == null || raw === "" || raw === "null" || raw === "undefined") {
    return null;
  }
  let arr = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw.trim());
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr;
}

function asObjectId(value) {
  if (value == null || value === "") return null;
  if (typeof value === "object" && value._id) value = value._id;
  const s = String(value);
  if (!mongoose.isValidObjectId(s)) return null;
  return s;
}

/**
 * Validate and normalize plant line items for order create.
 * @returns {{ lines: object[], totalPlants: number, error?: string }}
 */
export function normalizePlantLineItemsForCreate(rawLines) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return { lines: [], totalPlants: 0, error: "plantLineItems must be a non-empty array" };
  }

  const lines = [];
  let totalPlants = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const row = rawLines[i] || {};
    const plantName = asObjectId(row.plantName);
    const plantSubtype = asObjectId(row.plantSubtype);
    const bookingSlot = asObjectId(row.bookingSlot);
    const numberOfPlants = Number(row.numberOfPlants);
    const rate = Number(row.rate);
    const cavity = asObjectId(row.cavity);

    if (!plantName || !plantSubtype) {
      return {
        lines: [],
        totalPlants: 0,
        error: `plantLineItems[${i}]: plantName and plantSubtype are required`,
      };
    }
    if (!Number.isFinite(numberOfPlants) || numberOfPlants < 1) {
      return {
        lines: [],
        totalPlants: 0,
        error: `plantLineItems[${i}]: numberOfPlants must be >= 1`,
      };
    }
    if (!Number.isFinite(rate) || rate < 0) {
      return {
        lines: [],
        totalPlants: 0,
        error: `plantLineItems[${i}]: rate must be a non-negative number`,
      };
    }

    let deliveryDate;
    if (row.deliveryDate != null && row.deliveryDate !== "") {
      const d = new Date(row.deliveryDate);
      if (!Number.isNaN(d.getTime())) deliveryDate = d;
    }

    const plantNameSnapshot =
      typeof row.plantNameSnapshot === "string"
        ? row.plantNameSnapshot.trim()
        : typeof row.plantName === "object" && row.plantName?.name
          ? String(row.plantName.name).trim()
          : "";
    const plantSubtypeSnapshot =
      typeof row.plantSubtypeSnapshot === "string"
        ? row.plantSubtypeSnapshot.trim()
        : typeof row.plantSubtype === "object" &&
            (row.plantSubtype?.name || row.plantSubtype?.subtypeName)
          ? String(row.plantSubtype.name || row.plantSubtype.subtypeName).trim()
          : "";

    totalPlants += numberOfPlants;
    lines.push({
      plantName,
      plantSubtype,
      plantNameSnapshot,
      plantSubtypeSnapshot,
      ...(bookingSlot ? { bookingSlot } : {}),
      numberOfPlants,
      rate,
      ...(cavity ? { cavity } : {}),
      ...(deliveryDate ? { deliveryDate } : {}),
      sortOrder: Number.isFinite(Number(row.sortOrder)) ? Number(row.sortOrder) : i,
      quotaUsed: 0,
      quotaSource: "none",
    });
  }

  return { lines, totalPlants };
}

/** Fill missing plant/subtype name snapshots + isBillable from PlantCms. */
export async function enrichPlantLineSnapshots(lines, session) {
  if (!Array.isArray(lines) || lines.length === 0) return lines;
  const plantIds = [...new Set(lines.map((l) => String(l.plantName)).filter(Boolean))];
  if (plantIds.length === 0) return lines;

  const plants = await PlantCms.find({ _id: { $in: plantIds } })
    .select("name subtypes")
    .session(session || undefined)
    .lean();
  const byId = new Map(plants.map((p) => [String(p._id), p]));

  for (const line of lines) {
    const plant = byId.get(String(line.plantName));
    if (!plant) {
      if (typeof line.isBillable !== "boolean") line.isBillable = true;
      continue;
    }
    if (!line.plantNameSnapshot) line.plantNameSnapshot = plant.name || "";
    const st = Array.isArray(plant.subtypes)
      ? plant.subtypes.find((s) => String(s._id) === String(line.plantSubtype))
      : null;
    if (!line.plantSubtypeSnapshot) line.plantSubtypeSnapshot = st?.name || "";
    if (typeof line.isBillable !== "boolean") {
      line.isBillable = st?.isBillable !== false;
    }
  }
  return lines;
}

/**
 * One-line orders store the plant count on the line and on the root.
 * A later save rolls the root back to the line, so a root-only edit looks like
 * the quantity never changed. Returns a $set patch, or null when there is
 * nothing to mirror.
 */
export function singleLinePlantQtySet(lines, nextBooked) {
  if (!Array.isArray(lines) || lines.length !== 1) return null;
  const next = Math.floor(Number(nextBooked));
  if (!Number.isFinite(next) || next < 1) return null;
  if (Math.floor(Number(lines[0]?.numberOfPlants) || 0) === next) return null;
  return { "plantLineItems.0.numberOfPlants": next };
}

/** Apply first-line + sum rollup onto a plain orderData object (pre-save). */
export function applyPlantLineRollupToOrderData(orderData, lines, totalPlants) {
  if (!lines?.length) return orderData;
  const first = lines[0];
  orderData.plantName = first.plantName;
  orderData.plantSubtype = first.plantSubtype;
  if (first.bookingSlot) orderData.bookingSlot = first.bookingSlot;
  else delete orderData.bookingSlot;
  orderData.rate = first.rate;
  orderData.numberOfPlants = totalPlants;
  orderData.plantLineItems = lines;
  if (first.cavity) orderData.cavity = first.cavity;
  if (first.deliveryDate) orderData.deliveryDate = first.deliveryDate;
  return orderData;
}
