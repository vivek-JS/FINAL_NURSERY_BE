import catchAsync from "../utility/catchAsync.js";
import generateResponse from "../utility/responseFormat.js";
import AppError from "../utility/appError.js";
import PlantOutward from "../models/plantOutward.model.js";
import Dispatch from "../models/dispatch.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import {
  collectLoadedOutwardLinesForDispatch,
  executeSecondaryVehicleUnload,
} from "../services/secondaryVehicleUnload.service.js";
import { listStockLogs, writeStockLog } from "../services/whatsappStockLog.service.js";
import { changeLoggedActivity } from "../services/whatsappActivityEdit.service.js";
import WhatsAppStockLog from "../models/whatsappStockLog.model.js";

function isWhatsAppLoad(outward) {
  const text = (outward?.transferHistory || [])
    .map((row) => String(row?.remarks || ""))
    .join(" ");
  return /\bWA\b|WhatsApp/i.test(text);
}

function remarkText(outward) {
  const hit = [...(outward?.transferHistory || [])]
    .reverse()
    .find((row) => String(row?.remarks || "").trim());
  return String(hit?.remarks || "").trim();
}

export const getWhatsAppCompletedLoads = catchAsync(async (req, res) => {
  const days = Math.min(60, Math.max(1, Number(req.query.days) || 14));
  const source = String(req.query.source || "whatsapp").toLowerCase();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const docs = await PlantOutward.find({
    secondaryOutward: {
      $elemMatch: {
        linkedDispatchId: { $exists: true, $ne: null },
        secondaryOutwardDate: { $gte: since },
        totalQuantity: { $gte: 1 },
      },
    },
  })
    .select(
      "batchId secondaryOutward.secondaryOutwardDate secondaryOutward.totalQuantity secondaryOutward.pollyhouse secondaryOutward.sowingDate secondaryOutward.linkedDispatchId secondaryOutward.linkedDispatchPlantRowIndex secondaryOutward.dispatchFulfillmentSnapshot secondaryOutward.transferHistory secondaryOutward._id"
    )
    .lean();

  const batchIds = [...new Set(docs.map((doc) => String(doc.batchId || "")).filter(Boolean))];
  const batches = batchIds.length
    ? await DispatchBatch.find({ _id: { $in: batchIds } }).select("batchNumber").lean()
    : [];
  const batchNumberOf = new Map(batches.map((batch) => [String(batch._id), batch.batchNumber || ""]));

  const flat = [];
  const dispatchIds = new Set();
  for (const doc of docs) {
    for (const outward of doc.secondaryOutward || []) {
      const at = outward?.secondaryOutwardDate ? new Date(outward.secondaryOutwardDate) : null;
      const plants = Math.max(0, Number(outward?.totalQuantity) || 0);
      if (!outward?.linkedDispatchId || !at || at < since || plants < 1) continue;
      const whatsapp = isWhatsAppLoad(outward);
      if (source !== "all" && !whatsapp) continue;
      dispatchIds.add(String(outward.linkedDispatchId));
      const snap = outward.dispatchFulfillmentSnapshot || {};
      flat.push({
        id: String(outward._id),
        secondaryOutwardId: String(outward._id),
        batchId: String(doc.batchId),
        batchNumber: batchNumberOf.get(String(doc.batchId)) || "",
        dispatchId: String(outward.linkedDispatchId),
        plantRowIndex: outward.linkedDispatchPlantRowIndex ?? null,
        plants,
        shed: outward.pollyhouse || "",
        sowingDate: outward.sowingDate || "",
        loadedAt: at.toISOString(),
        remarks: remarkText(outward),
        whatsapp,
        transportId: snap.transportId || "",
        vehicleNumber: snap.vehicleNumber || snap.vehicleName || "",
        driverName: snap.driverName || "",
      });
    }
  }

  const dispatches = dispatchIds.size
    ? await Dispatch.find({ _id: { $in: [...dispatchIds] } })
        .select("transportId transportStatus vehicleNumber vehicleName driverName plantsDetails.name")
        .lean()
    : [];
  const dispatchOf = new Map(dispatches.map((row) => [String(row._id), row]));
  const rows = flat
    .map((row) => {
      const dispatch = dispatchOf.get(row.dispatchId);
      const plant =
        dispatch && row.plantRowIndex != null
          ? dispatch.plantsDetails?.[row.plantRowIndex]?.name || ""
          : "";
      return {
        ...row,
        transportId: row.transportId || dispatch?.transportId || "",
        vehicleNumber: row.vehicleNumber || dispatch?.vehicleNumber || dispatch?.vehicleName || "",
        driverName: row.driverName || dispatch?.driverName || "",
        transportStatus: dispatch?.transportStatus || "",
        plant,
      };
    })
    .sort((a, b) => String(b.loadedAt).localeCompare(String(a.loadedAt)))
    .slice(0, 300);

  const logs = await listStockLogs(days);
  return res.status(200).json(
    generateResponse("success", "Completed vehicle loads", {
      rows,
      logs,
      days,
      source: source === "all" ? "all" : "whatsapp",
    })
  );
});

export const postEditWhatsAppCompletedLoad = catchAsync(async (req, res) => {
  const dispatchId = String(req.body?.dispatchId || "").trim();
  const secondaryOutwardId = String(req.body?.secondaryOutwardId || "").trim();
  const nextQty = Math.floor(Number(req.body?.nextQty));
  if (!dispatchId || !secondaryOutwardId) {
    throw new AppError("dispatchId and secondaryOutwardId are required", 400);
  }
  if (!Number.isFinite(nextQty) || nextQty < 0) {
    throw new AppError("Quantity must be 0 or more", 400);
  }

  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchId);
  const line = lines.find((row) => row.secondaryOutwardId === secondaryOutwardId);
  if (!line) throw new AppError("That load line is not on the vehicle anymore", 404);
  if (nextQty > line.plants) {
    throw new AppError(
      `This line has ${line.plants}. A higher quantity is a new load, not an edit.`,
      400
    );
  }
  if (nextQty === line.plants) {
    return res.status(200).json(generateResponse("success", "No change", { plants: line.plants }));
  }

  const unload = line.plants - nextQty;
  await executeSecondaryVehicleUnload({
    dispatchId,
    outwardSelections: [
      {
        secondaryOutwardId,
        batchId: line.batchId,
        plants: unload,
      },
    ],
    performedBy: req.user?._id || req.user?.id,
  });
  const dispatch = await Dispatch.findById(dispatchId).select("transportId").lean();
  await writeStockLog({
    action: "edit",
    qty: unload,
    label: [line.pollyhouse, line.batchNumber, line.sowingDate].filter(Boolean).join(" "),
    transportId: dispatch?.transportId || "",
    dispatchId,
    batchId: line.batchId || "",
    batchNumber: line.batchNumber || "",
    shed: line.pollyhouse || "",
    sowingDate: line.sowingDate ? String(line.sowingDate).slice(0, 10) : "",
    kind: line.sowingDate ? "sowing" : "batch",
    stockChange: unload,
    note: nextQty === 0 ? "Load removed. Stock increased." : "Quantity lowered. Stock increased by the difference.",
  });

  return res.status(200).json(
    generateResponse("success", nextQty === 0 ? "Load removed" : "Quantity updated", {
      plants: nextQty,
      unloaded: unload,
    })
  );
});

async function applyStockLogQty(log, nextQty) {
  const nextEffects = await changeLoggedActivity(log, nextQty);
  if (nextQty === 0) {
    await log.deleteOne();
    return;
  }
  log.qty = nextQty;
  log.stockChange = nextEffects.stockChange;
  log.excessChange = nextEffects.excessChange;
  log.note = `${log.note || ""} Edited to ${nextQty}.`.trim().slice(0, 200);
  await log.save();
}

export const postEditWhatsAppStockLog = catchAsync(async (req, res) => {
  const id = String(req.body?.id || "").trim();
  const nextQty = Math.floor(Number(req.body?.nextQty));
  if (!id) throw new AppError("Log id is required", 400);
  if (!Number.isFinite(nextQty) || nextQty < 0) throw new AppError("Quantity must be 0 or more", 400);
  const log = await WhatsAppStockLog.findById(id);
  if (!log) throw new AppError("That stock move was not found", 404);
  const prev = Math.floor(Number(log.qty) || 0);
  if (nextQty === prev) {
    return res.status(200).json(generateResponse("success", "No change", { qty: prev }));
  }
  await applyStockLogQty(log, nextQty);
  return res.status(200).json(
    generateResponse("success", nextQty === 0 ? "Move reversed and removed" : "Stock move updated", {
      qty: nextQty,
      action: log.action,
    })
  );
});

export const postDeleteWhatsAppStockLog = catchAsync(async (req, res) => {
  const id = String(req.body?.id || "").trim();
  if (!id) throw new AppError("Log id is required", 400);
  const log = await WhatsAppStockLog.findById(id);
  if (!log) throw new AppError("That stock move was not found", 404);
  await applyStockLogQty(log, 0);
  return res.status(200).json(generateResponse("success", "Move reversed and removed", { id }));
});
