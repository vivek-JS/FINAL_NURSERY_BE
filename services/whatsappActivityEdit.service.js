import AppError from "../utility/appError.js";
import { changeSowingActivity } from "./secondaryHardeningDispatch/sowingStock.js";
import {
  collectLoadedOutwardLinesForDispatch,
  executeSecondaryVehicleUnload,
} from "./secondaryVehicleUnload.service.js";
import {
  applyCrateFollowLoad,
  selectGapUnloadLines,
} from "./secondaryHardeningDispatch/logic.js";
import { changePrimaryActivityQty } from "./whatsappPrimaryLedger.service.js";
function effects(action, qty) {
  if (action === "mortality") return { stockChange: -qty, excessChange: 0 };
  if (action === "excess") return { stockChange: qty, excessChange: qty };
  if (action === "gap_add") return { stockChange: -qty, excessChange: -qty };
  if (action === "gap_minus" || action === "edit") return { stockChange: qty, excessChange: 0 };
  return { stockChange: 0, excessChange: 0 };
}

async function unloadFromVehicle(log, qty) {
  if (!log.dispatchId) throw new AppError("This move has no vehicle saved, so it cannot be changed.", 400);
  const { lines } = await collectLoadedOutwardLinesForDispatch(log.dispatchId);
  const picked = selectGapUnloadLines(
    lines,
    {
      batchNumber: log.batchNumber,
      shed: log.shed,
      picks: log.sowingDate ? [{ kind: "date", dateIso: String(log.sowingDate).slice(0, 10) }] : [],
    },
    qty
  );
  if (!picked.ok) throw new AppError(String(picked.note || "Those plants are no longer on the vehicle").replace(/❌/g, "").trim(), 400);
  await executeSecondaryVehicleUnload({
    dispatchId: log.dispatchId,
    outwardSelections: picked.selections,
  });
}

async function loadOntoVehicle(log, qty) {
  const transportId = String(log.transportId || "").trim();
  if (!transportId) throw new AppError("This move has no vehicle saved, so it cannot be changed.", 400);
  const line = log.sowingDate
    ? { qty: 0, picks: [{ kind: "date", dateIso: String(log.sowingDate).slice(0, 10), qty }] }
    : { shed: log.shed || "", batchNumber: log.batchNumber || "", qty };
  const applied = await applyCrateFollowLoad({ transportId, lines: [line] });
  if (String(applied?.reply || "").includes("❌")) {
    throw new AppError(String(applied.reply).replace(/❌/g, "").trim() || "Could not put the plants back on the vehicle", 400);
  }
}

async function changeVehicleActivity(log, delta) {
  const qty = Math.abs(delta);
  const takingOffVehicle =
    (log.action === "gap_minus" && delta > 0) ||
    (log.action === "edit" && delta > 0) ||
    (log.action === "gap_add" && delta < 0);
  if (takingOffVehicle) await unloadFromVehicle(log, qty);
  else await loadOntoVehicle(log, qty);
}

/**
 * Apply the plant side effect of a new quantity.
 * A smaller mortality restores plants. A smaller excess takes them off.
 * Deleting a vehicle decrease puts the plants back on the vehicle.
 */
export async function changeLoggedActivity(log, nextQty) {
  const prev = Math.floor(Number(log.qty) || 0);
  const next = Math.floor(Number(nextQty) || 0);
  if (log.kind === "primary" || String(log.action || "").startsWith("primary_")) {
    if (log.action === "edit") return { stockChange: Math.floor(Number(log.stockChange) || 0), excessChange: 0 };
    return changePrimaryActivityQty(log, next);
  }
  const delta = next - prev;
  if (!delta) return effects(log.action, prev);
  if (["gap_minus", "gap_add", "edit"].includes(log.action)) await changeVehicleActivity(log, delta);
  else await changeSowingActivity(log, delta);
  return effects(log.action, next);
}
