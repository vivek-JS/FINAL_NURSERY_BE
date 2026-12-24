import { excessFieldsForBatch } from "../../utility/sowingBatchExcessStamp.js";

/** Shown instead of the sow date. June in Marathi is written Old/June. */
export const OLD_SOWING_NAME = "Old/June";

/**
 * Name shown instead of the sow date.
 * Old, June, and जुने all save as Old/June. This is a label only.
 */
export function sowingNameOf(value) {
  const text = String(value ?? "").trim().slice(0, 40);
  if (!text) return "";
  const key = text.toLowerCase().replace(/\s+/g, "");
  if (
    key === "old" ||
    key === "june" ||
    key === "jine" ||
    key === "old/june" ||
    key === "old/jine" ||
    key === "old/जुने" ||
    text === "जुने" ||
    text === "जून" ||
    text === "जुना" ||
    text === "Old/जुने" ||
    text === OLD_SOWING_NAME
  ) {
    return OLD_SOWING_NAME;
  }
  return text;
}

/** DD-MM-YYYY or ISO prefix → YYYY-MM-DD. Empty when the value is not a day. */
export function sowDayFrom(value) {
  const text = String(value || "").trim();
  const dmy = text.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const ymd = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
  return "";
}

/**
 * Cover on the new sowing list is the order quantity taken here.
 * A full order counts its whole quantity. A partial counts only the plants
 * taken, not the rest of the order and not the sow quantity.
 * When the order split is unknown, a stamp of the whole sow is capped at
 * expected ready so the sow is not shown as cover.
 */
export function coverShownForEntry(doc, orderPlants = null) {
  const fromOrders = Number(orderPlants);
  if (orderPlants != null && Number.isFinite(fromOrders) && fromOrders >= 0) {
    return Math.floor(fromOrders);
  }
  const preview = excessFieldsForBatch(doc, doc?.sowingBufferPct || 0);
  const sowed = Math.max(0, Math.floor(Number(doc?.plantsSowed) || 0));
  const moved = Math.max(0, Math.floor(Number(doc?.mortalityMovedToExcess) || 0));
  const mortality = doc?.noMortalityReserve ? 0 : Math.max(0, preview.bufferPlants - moved);
  const saleable = Math.max(0, sowed - mortality);
  const stored = Math.max(0, Math.floor(Number(doc?.orderCoveredPlants) || 0));
  return Math.min(stored, saleable);
}

/**
 * Same numbers the sowing-entries grid reads: sowed, cover, excess, mortality.
 * Excess is sowed − CMS mortality − cover. A stored excessPlants stamp is not shown.
 */
function latestTransferOf(doc) {
  const logs = Array.isArray(doc?.transferLog) ? doc.transferLog : [];
  const latest = logs.length ? logs[logs.length - 1] : null;
  if (!latest) return null;
  return {
    at: latest.at || null,
    plants: Math.max(0, Math.floor(Number(latest.plants) || 0)),
    direction: latest.direction || "",
    otherEntryId: latest.otherEntryId ? String(latest.otherEntryId) : "",
    otherRequestNumber: latest.otherRequestNumber || "",
  };
}

export function toSowingEntryListItem(doc, orderPlants = null) {
  const destroyed = Math.max(0, Math.floor(Number(doc?.destroyedPlants) || 0));
  const gross = Math.max(0, Math.floor(Number(doc?.plantsSowed) || 0));
  const sowed = Math.max(0, gross - destroyed);
  const view = { ...doc, plantsSowed: sowed };
  const cover = coverShownForEntry(view, orderPlants);
  const fields = excessFieldsForBatch(
    { ...view, orderCoveredPlants: cover },
    doc?.sowingBufferPct || 0
  );
  const excess = fields.shownExcess;
  const buffer = fields.bufferPlants;
  const moved = Math.max(0, Math.floor(Number(doc?.mortalityMovedToExcess) || 0));
  const mortality = doc?.noMortalityReserve ? 0 : Math.max(0, buffer - moved);
  const ready = doc?.plantReadyDate || "";
  const fromOrders = Number(orderPlants);
  const orderTotal = Number.isFinite(fromOrders) && fromOrders > 0 ? Math.floor(fromOrders) : null;
  return {
    _id: String(doc?._id || ""),
    sowingRequestId: doc?.sowingRequestId ? String(doc.sowingRequestId) : "",
    requestNumber: doc?.requestNumber || "",
    sowingName: sowingNameOf(doc?.sowingName),
    plantId: doc?.plantId || null,
    plantName: doc?.plantName || "",
    subtypeId: doc?.subtypeId || null,
    subtypeName: doc?.subtypeName || "",
    nurseryCode: String(doc?.nurseryCode || "").trim().toUpperCase(),
    shedName: doc?.shedName || "",
    batchNumber: doc?.batchNumber || "",
    readyPlants: Boolean(doc?.readyPlants) || /^pending/i.test(String(doc?.shedName || "")),
    readyPlantsReceived: doc?.readyPlantsReceived !== false && !/^pending/i.test(String(doc?.shedName || "")),
    readyPlantsPending: doc?.readyPlantsReceived === false || /^pending/i.test(String(doc?.shedName || "")),
    plantsReceived: Math.max(0, Math.floor(Number(doc?.plantsReceived) || 0)),
    year: doc?.year ?? null,
    sowingDate: doc?.sowDay || sowDayFrom(doc?.sowingDate),
    plantReadyDate: ready,
    out: doc?.out || "",
    dispatchedPlants: Math.max(0, Math.floor(Number(doc?.dispatchedPlants) || 0)),
    remainingPlants: Math.trunc(Number(doc?.remainingPlants) || 0),
    expectedPlants: Math.max(0, Math.floor(Number(doc?.expectedPlants) || 0)),
    expectedMortality: Math.max(0, Math.floor(Number(doc?.expectedMortality) || 0)),
    mortalityPct: Math.max(0, Number(doc?.mortalityPct) || 0),
    destroyedPlants: destroyed,
    plantsTransferredOut: Math.max(0, Math.floor(Number(doc?.plantsTransferredOut) || 0)),
    plantsTransferredIn: Math.max(0, Math.floor(Number(doc?.plantsTransferredIn) || 0)),
    plantsMarkedSellable: Math.max(0, Math.floor(Number(doc?.plantsMarkedSellable) || 0)),
    latestTransfer: latestTransferOf(doc),
    sowedQuantity: sowed,
    bookedPlants: cover,
    orderPlants: orderTotal,
    excessPlants: excess,
    linkedOrderIds: doc?.linkedOrderIds || [],
    isIrrelevant: Boolean(doc?.isIrrelevant),
    entryKind: doc?.entryKind === "komb" || doc?.entryKind === "excess" ? doc.entryKind : "sowing",
    oldBatch: Boolean(doc?.oldBatch),
    sourceEntryId: doc?.sourceEntryId ? String(doc.sourceEntryId) : "",
    isMixBatch: Boolean(doc?.isMixBatch),
    mixInflows: (Array.isArray(doc?.mixInflows) ? doc.mixInflows : []).map((row) => ({
      at: row?.at || null,
      plants: Math.max(0, Math.floor(Number(row?.plants) || 0)),
      sowingDate: row?.sowingDate || "",
      requestNumber: row?.requestNumber || "",
      sourceEntryId: row?.sourceEntryId ? String(row.sourceEntryId) : "",
    })),
    affectedSlot: {
      plantReadyDate: ready,
      bufferPlants: buffer,
      batchExpectedMortality: mortality,
      mortalityMovedToExcess: moved,
      noMortalityReserve: Boolean(doc?.noMortalityReserve),
      excessPlants: excess,
      bookedPlants: cover,
      batchPlantsSowed: sowed,
      batchDestroyedPlants: destroyed,
      isIrrelevant: Boolean(doc?.isIrrelevant),
    },
  };
}
