import mongoose from "mongoose";
import Order from "../../models/order.model.js";
import PlantCms from "../../models/plantCms.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { deliveryDateToIstMoment } from "../../utility/istSlotDate.js";
import { excessWindowCapForPlant, ownSowTolerance } from "../../services/orderExcessBatchCover.service.js";
import { plantsFromThisEntry } from "./linkedOrdersForEntry.js";
import { toSowingEntryListItem } from "./mapSowingEntry.js";
import { daysThroughNextMonthEnd } from "../../utility/excessCoverWindow.js";
import { collectionExcessRows, releasedPlantsForEntry } from "./collectionExcess.js";
import { coverSubtypeIds } from "./complementaryCover.js";

const ENTRY_FIELDS = [
  "requestNumber",
  "sowingName",
  "plantName",
  "subtypeName",
  "sowingDate",
  "sowDay",
  "plantReadyDate",
  "plantsSowed",
  "orderCoveredPlants",
  "excessPlants",
  "bufferPlants",
  "sowingBufferPct",
  "mortalityMovedToExcess",
  "excessMovedToMortality",
  "plantsMarkedSellable",
  "destroyedPlants",
  "noMortalityReserve",
  "isIrrelevant",
  "sourceBatchId",
  "sowingRequestId",
  "linkedOrderIds",
  "readyPlants",
  "readyPlantsReceived",
  "batchNumber",
  "nurseryCode",
  "plantsReceived",
  "shedName",
].join(" ");

function oid(value) {
  const text = String(value || "").trim();
  return mongoose.Types.ObjectId.isValid(text) ? new mongoose.Types.ObjectId(text) : null;
}

/**
 * GET /sowing/entries/excess
 * Same window as the existing excess popup. Reads sowingentries only.
 */
export async function getCollectionExcess(req, res) {
  const plantId = oid(req.query.plantId);
  const subtypeId = oid(req.query.subtypeId);
  const deliveryDate = String(req.query.deliveryDate || "").trim();
  if (!plantId || !subtypeId || !deliveryDate) {
    return res.status(400).json({
      success: false,
      message: "plantId, subtypeId and deliveryDate are required",
    });
  }
  const releaseId = oid(req.query.releaseOrderId);
  const plantCap = await excessWindowCapForPlant(plantId);
  const requested = Math.max(0, Math.floor(Number(req.query.windowDays) || 15));
  const pastRequested = Math.max(0, Math.floor(Number(req.query.pastWindowDays) || 3));
  const allSowings = ["1", "true", "yes"].includes(String(req.query.allSowings || "").trim().toLowerCase());
  const papaya = plantCap > 15;
  const ceiling = Math.max(plantCap, daysThroughNextMonthEnd(deliveryDate));
  const windowDays = Math.min(ceiling, Math.max(requested, papaya ? plantCap : 0));
  const pastWindowDays = papaya ? plantCap : Math.min(plantCap, pastRequested);
  const plant = await PlantCms.findById(plantId)
    .select("subtypes._id subtypes.name subtypes.plantReadyDays")
    .lean();
  const matchedIds = coverSubtypeIds(plant?.subtypes, String(subtypeId))
    .map((id) => oid(id))
    .filter(Boolean);
  const subtypeMatch = matchedIds.length > 1 ? { $in: matchedIds } : subtypeId;

  const filter = {
    plantId,
    subtypeId: subtypeMatch,
    isIrrelevant: { $ne: true },
  };
  const [docs, order] = await Promise.all([
    SowingEntry.find(filter).select(ENTRY_FIELDS).lean(),
    releaseId
      ? Order.findById(releaseId)
          .select("sowingDone sowingDoneRequestId sowingCoverSources sowingCoverReversedAt deliveryDate")
          .lean()
      : null,
  ]);
  const releasedById = new Map();
  for (const doc of docs) {
    const extra = releasedPlantsForEntry(doc, order?.sowingCoverSources || []);
    if (extra > 0) releasedById.set(String(doc._id), extra);
  }
  const data = collectionExcessRows(docs, {
    deliveryDate,
    windowDays,
    pastWindowDays,
    releasedById,
    allSowings,
  });
  const need = Math.max(0, Math.floor(Number(req.query.need) || 0));
  const subtype = (plant?.subtypes || []).find((row) => String(row._id) === String(subtypeId));
  const plantReadyDays = Math.max(0, Math.floor(Number(subtype?.plantReadyDays) || 0));
  const delivery = deliveryDateToIstMoment(deliveryDate);
  const readyBy = deliveryDateToIstMoment(new Date())?.add(plantReadyDays, "days");
  const ownSow = order ? await ownSowTolerance(order, deliveryDate) : null;
  return res.json({
    success: true,
    source: "sowingentries",
    data: {
      need,
      windowDays,
      pastWindowDays,
      allSowings,
      totalFree: data.totalFree,
      mode: data.totalFree < 1 ? "none" : need > 0 && data.totalFree >= need ? "full" : "partial",
      entries: data.entries,
      plantReadyDays,
      newSowingReadyBy: readyBy ? readyBy.format("DD-MM-YYYY") : null,
      newSowingPossible: Boolean(delivery && readyBy && !delivery.isBefore(readyBy)),
      ownSow,
    },
  });
}

/** GET /sowing/entries/for-order?orderId= — entries that list this order. */
export async function getSowingEntriesForOrder(req, res) {
  const orderId = oid(req.query.orderId);
  if (!orderId) return res.status(400).json({ success: false, message: "orderId is required" });
  const [docs, order] = await Promise.all([
    SowingEntry.find({ linkedOrderIds: orderId }).sort({ sowDay: -1, requestNumber: -1 }).lean(),
    Order.findById(orderId)
      .select("sowingCoverSources sowingPartialCover sowingDoneRequestId numberOfPlants additionalPlants")
      .lean(),
  ]);
  return res.json({
    success: true,
    source: "sowingentries",
    items: docs.map((doc) => ({
      ...toSowingEntryListItem(doc),
      plantsForThisOrder: plantsFromThisEntry(order || {}, doc),
    })),
  });
}
