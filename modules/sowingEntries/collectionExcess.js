import { deliveryDateToIstMoment, slotDayStartMoment } from "../../utility/istSlotDate.js";
import { excessReadyInWindow } from "../../utility/excessCoverWindow.js";
import { attributedOrderPlants } from "./linkedOrdersForEntry.js";
import { toSowingEntryListItem } from "./mapSowingEntry.js";
import { excessFieldsForBatch } from "../../utility/sowingBatchExcessStamp.js";

const intQty = (v) => Math.max(0, Math.floor(Number(v) || 0));

function readyOffset(plantReadyDate, deliveryIst) {
  const ready = slotDayStartMoment(plantReadyDate) || deliveryDateToIstMoment(plantReadyDate);
  if (!ready || !deliveryIst) return null;
  return ready.diff(deliveryIst, "days");
}

/** Days from today, inclusive, when Ready and Ready pingat stay bookable. */
export const HAND_READY_DELIVERY_DAYS = 7;

/** "Ready", "Ready - 01/12", and any Pingat name are stock already in hand. */
export function isHandReadyStockName(name) {
  const text = String(name || "").trim();
  if (!text) return false;
  if (/^ready(\s*-\s*\d{1,2}\/\d{1,2})?$/i.test(text)) return true;
  return /pingat/i.test(text);
}

function deliveryWithinHandReadyWeek(deliveryIst, todayIst) {
  if (!deliveryIst || !todayIst) return false;
  const ahead = deliveryIst.diff(todayIst, "days");
  return ahead >= 0 && ahead <= HAND_READY_DELIVERY_DAYS;
}

function calendarMoment(value) {
  const text = String(value || "").trim();
  if (/^\d{2}-\d{2}-\d{4}/.test(text)) return slotDayStartMoment(text.slice(0, 10));
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return deliveryDateToIstMoment(text.slice(0, 10));
  return null;
}

/** Named ready stock with no ready date uses the sow day. */
function stockOffset(doc, deliveryIst, offsetDays) {
  if (offsetDays != null) return offsetDays;
  const ready = calendarMoment(doc?.sowDay) || calendarMoment(doc?.sowingDate);
  if (!ready || !deliveryIst) return null;
  return ready.diff(deliveryIst, "days");
}

/** Plants this order's cover rows give back to one sowing entry. */
export function releasedPlantsForEntry(entry, sources = []) {
  const batchId = String(entry?.sourceBatchId || "");
  const requestId = String(entry?.sowingRequestId || "");
  const requestNumber = String(entry?.requestNumber || "");
  let fromBatch = 0;
  let fromRequest = 0;
  for (const src of sources) {
    const plants = intQty(src?.plants);
    if (plants < 1) continue;
    const srcBatch = String(src?.batchId || "");
    if (batchId && srcBatch && srcBatch === batchId) {
      fromBatch += plants;
      continue;
    }
    if (srcBatch) continue;
    const same =
      (requestId && String(src?.sowingRequestId || "") === requestId) ||
      (requestNumber && String(src?.requestNumber || "") === requestNumber);
    if (same) fromRequest += plants;
  }
  return fromBatch || fromRequest;
}

/**
 * Bookable plants on one sowing. Same excess the sowing-entries grid shows.
 * The stored excessPlants stamp is not used.
 */
export function bookableExcess(doc) {
  return intQty(toSowingEntryListItem(doc).excessPlants);
}

/**
 * Same Excess column as GET /sowing/entries (excessPlants), with linked-order cover.
 * Dispatch bed adjustments apply only when non-zero (formulaExcess path on the list).
 */
export function bookableExcessWithOrders(doc, orders = [], adjust = {}) {
  const attributed = attributedOrderPlants(doc, orders);
  const base = toSowingEntryListItem(doc, attributed);
  const coveredOutFromOther = intQty(adjust.coveredOutFromOtherStock);
  const otherOrderOut = intQty(adjust.otherOrderOutFromThisBed);
  if (!coveredOutFromOther && !otherOrderOut) {
    return intQty(base.excessPlants);
  }
  const fields = excessFieldsForBatch(
    {
      ...doc,
      isIrrelevant: false,
      plantsSowed: base.sowedQuantity,
      orderCoveredPlants: base.bookedPlants,
      coveredOutFromOtherStock: coveredOutFromOther,
      otherOrderOutFromThisBed: otherOrderOut,
    },
    doc?.sowingBufferPct || 0
  );
  return intQty(fields.shownExcess);
}

/**
 * Bookable excess from sowingentries whose ready day sits in the delivery window.
 * `releasedById` adds back plants still covered by the order being moved.
 */
export function collectionExcessRows(docs, { deliveryDate, windowDays, pastWindowDays, releasedById, today, allSowings = false }) {
  const deliveryIst = deliveryDateToIstMoment(deliveryDate);
  const todayIst = deliveryDateToIstMoment(today || new Date());
  const handReadyWeek = deliveryWithinHandReadyWeek(deliveryIst, todayIst);
  const win = Math.max(0, Math.floor(Number(windowDays) || 0));
  const past = Math.max(0, Math.floor(Number(pastWindowDays) || 0));
  const released = releasedById || new Map();
  const showAll = Boolean(allSowings);
  const entries = [];
  for (const doc of docs || []) {
    if (doc?.isIrrelevant) continue;
    const offsetDays = readyOffset(doc.plantReadyDate, deliveryIst);
    const inWindow = offsetDays != null && excessReadyInWindow(offsetDays, win, past);
    // Ready and Ready pingat are already in hand. For a delivery today through
    // the next 7 days, keep them even when the ready day is older than the past window.
    const stockDays = isHandReadyStockName(doc.sowingName)
      ? stockOffset(doc, deliveryIst, offsetDays)
      : null;
    const includeStock = handReadyWeek && stockDays != null && stockDays <= win;
    if (!showAll && !inWindow && !includeStock) continue;
    const shownOffset = inWindow || showAll ? offsetDays ?? stockDays ?? 0 : stockDays;
    const extra = intQty(released.get(String(doc._id)));
    const item = toSowingEntryListItem(doc);
    const freePlants = intQty(item.excessPlants) + extra;
    if (freePlants < 1) continue;
    entries.push({
      entryId: String(doc._id),
      sourceBatchId: doc.sourceBatchId ? String(doc.sourceBatchId) : "",
      sowingRequestId: doc.sowingRequestId ? String(doc.sowingRequestId) : "",
      requestNumber: doc.requestNumber || "",
      sowingName: doc.sowingName || "",
      plantName: doc.plantName || "",
      subtypeName: doc.subtypeName || "",
      batchNumber: doc.batchNumber || "",
      readyPlants: doc.readyPlants === true,
      readyPlantsReceived: doc.readyPlantsReceived !== false,
      sowingDate: doc.sowDay || doc.sowingDate || "",
      plantReadyDate: doc.plantReadyDate || "",
      offsetDays: shownOffset,
      sowedQuantity: intQty(item.sowedQuantity),
      bookedPlants: intQty(item.bookedPlants),
      excessPlants: intQty(item.excessPlants),
      freePlants,
    });
  }
  entries.sort(
    (a, b) => Math.abs(a.offsetDays) - Math.abs(b.offsetDays) || a.offsetDays - b.offsetDays
  );
  const totalFree = entries.reduce((sum, row) => sum + row.freePlants, 0);
  return { totalFree, entries };
}
