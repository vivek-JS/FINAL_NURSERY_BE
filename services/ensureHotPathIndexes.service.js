/**
 * Background indexes for stock + dispatch hot paths.
 * Safe to call often — createIndex is a no-op once present.
 */
import Dispatch from "../models/dispatch.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import Trip from "../models/trip.model.js";

let once = null;

function addIndex(coll, spec, options) {
  return coll.createIndex(spec, options).catch((err) => {
    console.error("hot path index failed", JSON.stringify(spec), err?.message || err);
  });
}

export function ensureHotPathIndexes() {
  if (once) return once;
  once = Promise.all([
    addIndex(SowingEntry.collection, { isIrrelevant: 1, plantId: 1, subtypeId: 1, sowDay: -1 }),
    addIndex(
      SowingEntry.collection,
      { plantId: 1, subtypeId: 1, remainingPlants: -1 },
      {
        partialFilterExpression: { remainingPlants: { $gt: 0 } },
        name: "active_stock_remaining",
      }
    ),
    addIndex(SowingEntry.collection, { isIrrelevant: 1, remainingPlants: -1, sowDay: -1 }),
    addIndex(SowingEntry.collection, { sowDay: -1, sowingDate: -1 }),
    addIndex(Dispatch.collection, { isDeleted: 1, createdAt: -1 }),
    addIndex(Dispatch.collection, { isDeleted: 1, transportStatus: 1, createdAt: -1 }),
    addIndex(Dispatch.collection, {
      isDeleted: 1,
      transportStatus: 1,
      isInstantPickup: 1,
      createdAt: -1,
    }),
    addIndex(Trip.collection, { status: 1, dispatchId: 1, updatedAt: -1 }),
    addIndex(PlantOutward.collection, { batchId: 1 }),
    addIndex(PlantOutward.collection, { "secondaryOutward.linkedDispatchId": 1 }),
    addIndex(PlantOutward.collection, { "secondaryInward.linkedBookingSlotId": 1 }),
    addIndex(DispatchBatch.collection, { plantCmsId: 1, plantSubtypeId: 1, isActive: 1 }),
  ]).catch((err) => {
    once = null;
    console.error("hot path index ensure failed", err?.message || err);
  });
  return once;
}
