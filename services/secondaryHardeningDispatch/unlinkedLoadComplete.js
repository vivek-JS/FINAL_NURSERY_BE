import mongoose from "mongoose";
import AppError from "../../utility/appError.js";
import Order from "../../models/order.model.js";
import Dispatch from "../../models/dispatch.model.js";
import PlantOutward from "../../models/plantOutward.model.js";
import DispatchBatch from "../../models/dispatchBatch.model.js";
import { applyCrateFollowLoad } from "./logic.js";
import { executeSecondaryVehicleLoad } from "../secondaryVehicleLoad.service.js";
import { executeSowBatchVehicleLoad } from "../sowDispatchBatches.service.js";
import { syncOrderVehicleLoadedFlag } from "../dispatchPostLoadFinalize.service.js";

function toQty(v) {
  return Math.max(0, Math.floor(Number(v) || 0));
}

async function collectSuggestionsByIds(secondaryInwardIds) {
  const idSet = new Set(
    (secondaryInwardIds || []).map((id) => String(id || "").trim()).filter(Boolean)
  );
  if (!idSet.size) return { suggestions: [], batchDocs: [] };
  const oids = [...idSet]
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (!oids.length) return { suggestions: [], batchDocs: [] };

  const pos = await PlantOutward.find({ "secondaryInward._id": { $in: oids } })
    .select("batchId secondaryInward")
    .lean();
  const batchIds = [...new Set(pos.map((p) => String(p.batchId)).filter(Boolean))];
  const batchDocs = batchIds.length
    ? await DispatchBatch.find({
        _id: {
          $in: batchIds
            .filter((id) => mongoose.isValidObjectId(id))
            .map((id) => new mongoose.Types.ObjectId(id)),
        },
      }).lean()
    : [];
  const batchMap = new Map(batchDocs.map((b) => [String(b._id), b]));
  const suggestions = [];
  for (const po of pos) {
    const batchLean = batchMap.get(String(po.batchId));
    if (!batchLean) continue;
    for (const si of po.secondaryInward || []) {
      if (!idSet.has(String(si._id))) continue;
      const avail = Math.trunc(Number(si.availableQuantity) || 0);
      suggestions.push({
        secondaryInwardId: String(si._id),
        batchId: String(po.batchId),
        plantOutwardId: String(po._id),
        batchNumber: batchLean.batchNumber || "",
        availableQuantity: avail,
        remainingPlants: avail,
        allowNegativeStock: Boolean(si.allowNegativeStock),
        dispatchEligible: true,
        pollyhouse: String(si.pollyhouse || "").trim(),
        size: si.size,
        cavity: si.cavity,
      });
    }
  }
  return { suggestions, batchDocs };
}

/**
 * Load plants onto instant pickup, then mark order COMPLETED / vehicle LOADED.
 */
export async function completeInstantOrderFromUnlinked({
  order,
  dispatchDoc,
  unlinked = null,
  inwardSelections = [],
  sowBatchSelections = [],
  plantRowIndex = 0,
  performedBy,
}) {
  const dispatchId = dispatchDoc._id || dispatchDoc;
  const transportId = dispatchDoc.transportId || `INSTANT-${order.orderId}`;
  const notes = [];
  const inward = Array.isArray(inwardSelections) ? inwardSelections.filter(Boolean) : [];
  const sow = Array.isArray(sowBatchSelections) ? sowBatchSelections.filter(Boolean) : [];

  if (sow.length) {
    const result = await executeSowBatchVehicleLoad({
      dispatchId,
      plantRowIndex,
      sowBatchSelections: sow,
      remarks: "Instant order — linked from Add Order (sowing)",
      performedBy,
    });
    notes.push(`✅ Sowing load ${result?.totalLoaded ?? ""}`.trim());
  } else if (inward.length) {
    const result = await executeSecondaryVehicleLoad({
      dispatchId,
      inwardSelections: inward,
      plantRowIndex,
      remarks: "Instant order — linked from Add Order (shed)",
      performedBy,
      collectSuggestionsFn: async () => ({ suggestions: [], batchDocs: [] }),
      collectSuggestionsByIdsFn: collectSuggestionsByIds,
    });
    notes.push(`✅ Shed load ${result?.totalLoaded ?? ""}`.trim());
  } else if (unlinked) {
    const line = unlinked.parsedLine || {};
    const qty = toQty(unlinked.qty || line.qty);
    const picks =
      Array.isArray(line.picks) && line.picks.length
        ? line.picks
        : unlinked.sowingDate
          ? [{ kind: "date", dateIso: unlinked.sowingDate, qty }]
          : [];
    const loadLine = {
      plant: unlinked.plant || line.plant || "",
      variety: unlinked.variety || line.variety || "",
      batchNumber: unlinked.batchNumber || line.batchNumber || "",
      qty,
      picks,
      shed: unlinked.shed || line.shed || "",
      stockLabel: line.stockLabel || "",
      nameHint: line.nameHint || "",
      raw: unlinked.rawMessage || "unlinked",
    };
    if (!loadLine.batchNumber && !loadLine.picks.length && qty < 1) {
      throw new AppError("Unlinked entry has no batch, sowing, or qty to load", 400);
    }
    const applied = await applyCrateFollowLoad({
      transportId,
      lines: [loadLine],
    });
    notes.push(String(applied?.reply || "✅ Loaded from unlinked WA entry"));
    if (String(applied?.reply || "").includes("❌") && !String(applied?.reply || "").includes("✅")) {
      throw new AppError(applied.reply || "Failed to load from unlinked entry", 400);
    }
  } else {
    throw new AppError("Pick an unlinked WhatsApp entry or a shed/sowing selection", 400);
  }

  if (unlinked?.photoUrls?.length) {
    await Dispatch.findByIdAndUpdate(dispatchId, {
      $push: {
        shedLoadPhotoLog: {
          photos: unlinked.photoUrls.map((url) => ({
            url,
            uploadedAt: unlinked.createdAt || new Date(),
          })),
          plantsLoaded: toQty(unlinked.qty),
          remarks: "WhatsApp unlinked load photo",
          uploadedAt: new Date(),
          uploadedBy:
            performedBy && mongoose.isValidObjectId(String(performedBy)) ? performedBy : null,
        },
      },
    });
  }

  await Order.findByIdAndUpdate(order._id, {
    $set: {
      orderStatus: "COMPLETED",
      vehicleLoaded: true,
      remainingPlants: 0,
    },
  });
  await Dispatch.findByIdAndUpdate(dispatchId, {
    $set: { transportStatus: "LOADED" },
  });
  try {
    await syncOrderVehicleLoadedFlag({
      session: null,
      orderId: order._id,
      dispatchDoc: await Dispatch.findById(dispatchId),
    });
  } catch {
    /* best-effort */
  }

  return {
    completed: true,
    orderStatus: "COMPLETED",
    transportStatus: "LOADED",
    notes: notes.join("\n"),
  };
}
