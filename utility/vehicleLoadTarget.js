import { packQtyFromOrderDispatchRow } from "./packCratesFromOrder.js";

export function plantRowVehicleNeed(row) {
  const billed = Math.max(0, Number(row?.quantity ?? row?.totalPlants ?? 0) || 0);
  const packed = (Array.isArray(row?.crates) ? row.crates : []).reduce(
    (sum, crate) => {
      const details = Array.isArray(crate?.crateDetails) ? crate.crateDetails : [];
      const detailTotal = details.reduce(
        (s, detail) => s + (Number(detail?.plantCount) || 0),
        0
      );
      const crateTotal = Number(crate?.plantCount ?? crate?.quantity) || 0;
      return sum + Math.max(detailTotal, crateTotal);
    },
    0
  );
  return Math.max(billed, packed);
}

export function computeTotalVehiclePlantNeed(dispatchDoc) {
  const plain = dispatchDoc?.toObject?.() ?? dispatchDoc;
  let fromRows = 0;
  for (const p of plain?.plantsDetails || []) {
    fromRows += plantRowVehicleNeed(p);
  }
  if (fromRows > 0) return fromRows;
  return (plain?.orderDispatchDetails || []).reduce(
    (s, r) => s + packQtyFromOrderDispatchRow(r),
    0
  );
}
