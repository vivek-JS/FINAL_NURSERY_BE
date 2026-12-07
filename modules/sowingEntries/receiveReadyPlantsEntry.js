import SowingEntry from "../../models/sowingEntry.model.js";
import { fmtDDMMYYYY, parseLocalDate } from "../../controllers/sowingSlotReadyHelpers.js";
import { restamp } from "./leftoverSowingMath.js";

function pendingEntry(entry) {
  return entry?.readyPlantsReceived === false || /^pending/i.test(String(entry?.shedName || ""));
}

/**
 * Mark one ready-plants sowing entry received when it has no calendar slot batch.
 * Returns null when this request has no sowing entry.
 */
export async function receiveReadyPlantsOnEntry({
  request,
  plants,
  shedName,
  batchNumber,
  readyDate,
  mortalityPlants = 0,
}) {
  if (!request?._id) return null;
  const entry = await SowingEntry.findOne({ sowingRequestId: request._id });
  if (!entry) return null;
  if (!pendingEntry(entry)) {
    return {
      status: 400,
      body: { success: false, message: "This entry is already received" },
    };
  }

  const orderSowAt = parseLocalDate(entry.sowingDate) || parseLocalDate(entry.sowDay) || new Date();
  const readyAt = parseLocalDate(readyDate) || parseLocalDate(entry.plantReadyDate) || orderSowAt;
  const sowStart = new Date(orderSowAt);
  sowStart.setHours(0, 0, 0, 0);
  const readyStart = new Date(readyAt);
  readyStart.setHours(0, 0, 0, 0);
  if (readyStart.getTime() < sowStart.getTime()) {
    return {
      status: 400,
      body: { success: false, message: "readyDate cannot be before order/sow date" },
    };
  }

  const readyDays = Math.round((readyStart.getTime() - sowStart.getTime()) / 86400000);
  const sowingDateStr = entry.sowingDate || fmtDDMMYYYY(orderSowAt);
  const plantReadyDateStr = fmtDDMMYYYY(readyAt);
  const qty = Math.max(0, Math.floor(Number(plants) || 0));
  const mortality = Math.min(qty, Math.max(0, Math.floor(Number(mortalityPlants) || 0)));

  entry.plantsSowed = qty;
  entry.shedName = shedName;
  entry.batchNumber = batchNumber;
  entry.plantReadyDate = plantReadyDateStr;
  entry.out = plantReadyDateStr;
  entry.readyPlants = true;
  entry.readyPlantsReceived = true;
  entry.noMortalityReserve = mortality <= 0;
  entry.sowingBufferPct = 0;
  entry.bufferPlants = mortality;
  const stamped = restamp(entry.toObject());
  entry.excessPlants = stamped.excessPlants;
  entry.bufferPlants = stamped.bufferPlants;
  entry.sowingBufferPct = stamped.sowingBufferPct;
  entry.noMortalityReserve = stamped.noMortalityReserve;
  entry.remainingPlants = stamped.remainingPlants;
  await entry.save();

  return {
    status: 200,
    body: {
      success: true,
      message: "Ready plants received",
      data: {
        entryId: String(entry._id),
        batchId: String(entry.sourceBatchId || ""),
        batchNumber,
        plants: qty,
        readyPlantsReceived: true,
        shedName,
        sowingDate: sowingDateStr,
        plantReadyDays: readyDays,
        plantReadyDate: plantReadyDateStr,
      },
    },
    sowingDate: sowingDateStr,
    plantReadyDate: plantReadyDateStr,
    readyDays,
    plants: qty,
  };
}
