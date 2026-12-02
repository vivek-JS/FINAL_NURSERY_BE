import { packQtyFromOrderDispatchRow } from "../utility/packCratesFromOrder.js";

/** Office raised this order and the shed still has plants to put on the vehicle. */
export function orderStillShortAfterIncrease(row) {
  const delta = Number(row?.lastOfficeQtyDelta) || 0;
  if (delta <= 0) return false;
  const loaded = Math.max(0, Number(row?.shedLoadedQuantity) || 0);
  if (loaded < 1) return false;
  const pack = packQtyFromOrderDispatchRow(row);
  return pack > 0 && loaded < pack;
}

/**
 * कमी tab: an office quantity increase that is not loaded yet.
 * A decrease stays on Loaded. Farmer Give (instant pickup) never lands here.
 */
export function dispatchNeedsMoreLoad(dispatch) {
  if (!dispatch || dispatch.isInstantPickup) return false;
  const rows = Array.isArray(dispatch.orderDispatchDetails)
    ? dispatch.orderDispatchDetails
    : [];
  return rows.some(orderStillShortAfterIncrease);
}
