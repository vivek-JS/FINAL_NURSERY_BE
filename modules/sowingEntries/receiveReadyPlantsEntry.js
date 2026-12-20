import PlantSlot from "../../models/slots.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import { sellablePlantsOf } from "../../services/sowBatchStock.service.js";
import { excessFieldsForBatch } from "../../utility/sowingBatchExcessStamp.js";

export function pendingReadyPlantsEntry(entry) {
  return entry?.readyPlantsReceived === false || /^pending/i.test(String(entry?.shedName || ""));
}

function intQty(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function stampNurseryExcess(entry) {
  if (!String(entry?.nurseryCode || "").trim()) return;
  const fields = excessFieldsForBatch(entry.toObject(), 0);
  entry.excessPlants = fields.shownExcess;
  entry.bufferPlants = 0;
  entry.sowingBufferPct = 0;
  entry.noMortalityReserve = true;
}

export function readyPlantsReceipt({ plants, shedName, batchNumber, ladies, gents, by }) {
  return {
    at: new Date(),
    plants: intQty(plants),
    batchNumber: String(batchNumber || "").trim(),
    shedName: String(shedName || "").trim(),
    laboursLadies: intQty(ladies),
    laboursGents: intQty(gents),
    by: by || null,
  };
}

export async function findReadyPlantsEntry({ requestId, batchId }) {
  if (requestId) {
    const byRequest = await SowingEntry.findOne({ sowingRequestId: requestId });
    if (byRequest) return byRequest;
  }
  if (batchId) return SowingEntry.findOne({ sourceBatchId: batchId });
  return null;
}

/** Add a truck onto a pending sowing. Order size and the pending flag stay. */
export async function addReadyPlantsTruck({
  entry,
  plants,
  shedName,
  batchNumber,
  ladies,
  gents,
  by,
}) {
  if (!entry) {
    return { status: 404, body: { success: false, message: "Sowing entry not found" } };
  }
  if (!pendingReadyPlantsEntry(entry)) {
    return { status: 400, body: { success: false, message: "This entry is already received" } };
  }
  const qty = intQty(plants);
  if (qty < 1) {
    return { status: 400, body: { success: false, message: "plants must be > 0" } };
  }
  const total = await recordReadyPlantsReceipt(
    entry,
    readyPlantsReceipt({ plants: qty, shedName, batchNumber, ladies, gents, by })
  );
  return {
    status: 200,
    body: {
      success: true,
      message: "Truck recorded",
      data: {
        entryId: String(entry._id),
        requestId: entry.sowingRequestId ? String(entry.sowingRequestId) : "",
        requestNumber: entry.requestNumber || "",
        plants: qty,
        plantsReceived: total,
        plantsSowed: intQty(entry.plantsSowed),
        readyPlantsReceived: false,
        shedName: entry.shedName || "",
        batchNumber: String(batchNumber || "").trim(),
      },
    },
    plants: qty,
    plantsReceived: total,
    plantsSowed: intQty(entry.plantsSowed),
  };
}

/** Stamp arrived plants. Does not close the sowing and does not change the order size. */
export async function recordReadyPlantsReceipt(entry, receipt) {
  const qty = intQty(receipt?.plants);
  entry.plantsReceived = intQty(entry.plantsReceived) + qty;
  if (!Array.isArray(entry.receiveReceipts)) entry.receiveReceipts = [];
  entry.receiveReceipts.push(receipt);
  entry.readyPlants = true;
  stampNurseryExcess(entry);
  entry.markModified("receiveReceipts");
  await entry.save();
  return entry.plantsReceived;
}

function resolvedShed(entry, shedName) {
  const asked = String(shedName || "").trim();
  if (asked && !/^pending/i.test(asked)) return asked;
  const receipts = Array.isArray(entry?.receiveReceipts) ? entry.receiveReceipts : [];
  for (let i = receipts.length - 1; i >= 0; i -= 1) {
    const shed = String(receipts[i]?.shedName || "").trim();
    if (shed && !/^pending/i.test(shed)) return shed;
  }
  const current = String(entry?.shedName || "").trim();
  if (current && !/^pending/i.test(current)) return current;
  return "";
}

async function stampSlotReceived(entry, { shedName, batchNumber }) {
  const batchId = entry?.sourceBatchId;
  if (!batchId) return;
  const slotDoc = await PlantSlot.findOne({
    "subtypeSlots.slots.sowingBatches._id": batchId,
  });
  if (!slotDoc) return;
  let found = false;
  for (const subtype of slotDoc.subtypeSlots || []) {
    for (const slot of subtype.slots || []) {
      for (const batch of slot.sowingBatches || []) {
        if (String(batch._id) !== String(batchId)) continue;
        batch.readyPlantsReceived = true;
        batch.readyPlantsReceivedAt = new Date();
        if (shedName) batch.shedName = shedName;
        if (batchNumber && /^PENDING-/i.test(String(batch.batchNumber || ""))) {
          batch.batchNumber = batchNumber;
        }
        found = true;
      }
    }
  }
  if (!found) return;
  slotDoc.markModified("subtypeSlots");
  await slotDoc.save();
}

/**
 * Close a pending ready-plants sowing. plantsSowed stays the order size.
 * The row becomes loadable for that full order.
 */
export async function completeReadyPlantsEntry({ entry, shedName }) {
  if (!entry) {
    return { status: 404, body: { success: false, message: "Sowing entry not found" } };
  }
  if (!pendingReadyPlantsEntry(entry)) {
    return { status: 400, body: { success: false, message: "This entry is already received" } };
  }
  const shed = resolvedShed(entry, shedName);
  if (!shed) {
    return { status: 400, body: { success: false, message: "Select shed" } };
  }
  const receipts = Array.isArray(entry.receiveReceipts) ? entry.receiveReceipts : [];
  const last = receipts.length ? receipts[receipts.length - 1] : null;
  const lastBatch = String(last?.batchNumber || "").trim();
  entry.readyPlants = true;
  entry.readyPlantsReceived = true;
  entry.shedName = shed;
  entry.noMortalityReserve = true;
  entry.sowingBufferPct = 0;
  entry.bufferPlants = 0;
  if (lastBatch && /^PENDING-/i.test(String(entry.batchNumber || ""))) {
    entry.batchNumber = lastBatch;
  }
  const sellable = sellablePlantsOf(entry);
  const dispatched = intQty(entry.dispatchedPlants);
  entry.remainingPlants = Math.max(0, sellable - dispatched);
  stampNurseryExcess(entry);
  await entry.save();
  await stampSlotReceived(entry, {
    shedName: shed,
    batchNumber: lastBatch,
  });
  return {
    status: 200,
    body: {
      success: true,
      message: "Received complete",
      data: {
        entryId: String(entry._id),
        requestId: entry.sowingRequestId ? String(entry.sowingRequestId) : "",
        requestNumber: entry.requestNumber || "",
        plantsSowed: intQty(entry.plantsSowed),
        plantsReceived: intQty(entry.plantsReceived),
        remainingPlants: entry.remainingPlants,
        readyPlantsReceived: true,
        shedName: shed,
      },
    },
    shedName: shed,
    plantsSowed: intQty(entry.plantsSowed),
    plantsReceived: intQty(entry.plantsReceived),
  };
}
