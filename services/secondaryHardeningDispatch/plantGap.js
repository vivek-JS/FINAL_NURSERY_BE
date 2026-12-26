/**
 * When an order's plant count changes, the open vehicle keeps a pending gap.
 * A load of that exact gap raises the vehicle and loads it.
 * A matching unload lowers the vehicle.
 */
import Dispatch from "../../models/dispatch.model.js";
import { piecesFromCrates } from "./parser.js";
import { sendWhatsAppMessage } from "../whatsappAlertService.js";

const OPEN_STATUSES = ["PENDING", "LOADED", "IN_TRANSIT"];

/**
 * Office order-edit gap still open on this line.
 * Only when the shed already put plants on the vehicle — empty गाडी भरा is not a gap.
 */
export function openPlantGap(detail) {
  const loaded = Math.max(0, Math.floor(Number(detail?.shedLoadedQuantity) || 0));
  if (loaded < 1) return 0;
  return Math.floor(Number(detail?.pendingPlantDelta) || 0);
}

export function formatPlantGapMessage({
  delta,
  loaded = 0,
  transportId,
  vehicle = "",
  driver = "",
  crop = "",
}) {
  const gap = Math.floor(Number(delta) || 0);
  if (!gap) return "";
  const up = gap > 0;
  const qty = Math.abs(gap);
  const already = Math.max(0, Math.floor(Number(loaded) || 0));
  const lines = [
    up ? "*रोप वाढवा*" : "*रोप कमी करा*",
    transportId ? `TID ${transportId}` : "",
    vehicle ? `गाडी: ${vehicle}` : "",
    driver || "",
    crop || "",
    up ? `*वाढवा ${qty}*` : `*कमी करा ${qty}*`,
    already > 0 ? `आधीच भरले *${already}*` : "",
    "",
    `थेट — देवगिरी 1600 ${qty}`,
    `किंवा — सिंभा 26/12 ${qty}`,
    "",
    `किंवा D ${transportId || ""}`.trim(),
    "1) रोप कमी करणे",
    "2) रोप वाढवणे",
    "3) पूर्ण गाडी खाली करणे",
  ];
  return lines.filter((line) => line !== "").join("\n");
}

/** Extra lines on the D slip when this vehicle still has an order-edit gap. */
export function formatDispatchGapFooter(deltas, { withMenu = false } = {}) {
  const gaps = (deltas || []).map((n) => Math.floor(Number(n) || 0)).filter((n) => n !== 0);
  if (!gaps.length) return "";
  const lines = ["------"];
  for (const gap of gaps) {
    lines.push(gap > 0 ? `*वाढवा ${Math.abs(gap)}*` : `*कमी करा ${Math.abs(gap)}*`);
  }
  const sample = gaps.find((gap) => gap !== 0);
  if (sample) {
    const qty = Math.abs(sample);
    lines.push(`थेट — देवगिरी 1600 ${qty}`);
    lines.push(`किंवा — सिंभा 26/12 ${qty}`);
  }
  if (withMenu) {
    lines.push("");
    lines.push("1) रोप कमी करणे");
    lines.push("2) रोप वाढवणे");
    lines.push("3) पूर्ण गाडी खाली करणे");
  }
  return lines.join("\n");
}

/** Quoted कमी करा / वाढवा notice. Returns the signed gap. */
export function parsePlantGapNotice(text) {
  const raw = String(text || "");
  const tid = raw.match(/TID\s+#?(\d+)/i);
  if (!tid) return null;
  const down = raw.match(/कमी\s*करा\s+\*?(\d+)/);
  const up = raw.match(/वाढवा\s+\*?(\d+)/);
  if (!down && !up) return null;
  const qty = Math.floor(Number((down || up)[1]) || 0);
  if (qty < 1) return null;
  return { transportId: tid[1], gap: down ? -qty : qty };
}

const recentGapAlerts = [];

/** Last कमी करा / वाढवा sent to admins. Lost when the process reloads. */
export function notePlantGapAlert({ transportId, gap }) {
  const qty = Math.floor(Number(gap) || 0);
  if (!transportId || !qty) return;
  recentGapAlerts.push({ transportId: String(transportId), gap: qty, at: Date.now() });
  while (recentGapAlerts.length > 20) recentGapAlerts.shift();
}

export function latestPlantGapAlert(maxAgeMs = 6 * 60 * 60 * 1000) {
  const now = Date.now();
  for (let i = recentGapAlerts.length - 1; i >= 0; i -= 1) {
    const row = recentGapAlerts[i];
    if (now - row.at <= maxAgeMs) return row;
  }
  return null;
}

export function pendingDeltasOnDispatch(dispatchDoc) {
  return (dispatchDoc?.orderDispatchDetails || [])
    .map((row) => openPlantGap(row))
    .filter((n) => n !== 0);
}

function plantsPerFullCrate(crates) {
  const pieces = piecesFromCrates(crates);
  let per = 0;
  for (const piece of pieces) {
    const cratesN = Number(piece.crates) || 0;
    const plants = Number(piece.plants) || 0;
    if (cratesN < 1 || plants < 1) continue;
    const each = Math.round(plants / cratesN);
    if (each > per) per = each;
  }
  return per;
}

function bumpCratePiece(crate, addCrates, addPlants) {
  if (!crate) return;
  const details = Array.isArray(crate.crateDetails) ? crate.crateDetails : [];
  const usable = details.filter(
    (row) => (Number(row?.crateCount) || 0) > 0 || (Number(row?.plantCount) || 0) > 0
  );
  if (usable.length) {
    usable[0].crateCount = Math.max(0, (Number(usable[0].crateCount) || 0) + addCrates);
    usable[0].plantCount = Math.max(0, (Number(usable[0].plantCount) || 0) + addPlants);
  }
  crate.crateCount = Math.max(0, (Number(crate.crateCount) || 0) + addCrates);
  crate.plantCount = Math.max(0, (Number(crate.plantCount) || 0) + addPlants);
}

/**
 * Move crate plants by `gap` (negative shrinks). Keeps the plants-per-crate size.
 * Mutates `plantDetail`.
 */
export function applyPlantCountDelta(plantDetail, gap) {
  const delta = Math.floor(Number(gap) || 0);
  if (!plantDetail || !delta) return plantDetail;
  const crates = Array.isArray(plantDetail.crates) ? plantDetail.crates : [];
  const per = plantsPerFullCrate(crates);
  if (!crates.length) {
    plantDetail.quantity = Math.max(0, (Number(plantDetail.quantity) || 0) + delta);
    plantDetail.totalPlants = Math.max(0, (Number(plantDetail.totalPlants) || 0) + delta);
    return plantDetail;
  }
  const main = crates[0];
  if (per < 1) {
    bumpCratePiece(main, 0, delta);
  } else if (delta > 0) {
    const addCrates = Math.floor(delta / per);
    const loose = delta % per;
    bumpCratePiece(main, addCrates, addCrates * per);
    if (loose > 0) {
      const looseRow = crates.find((crate, index) => {
        if (index === 0 && addCrates > 0) return false;
        const count = Number(crate?.crateCount) || 0;
        const plants = Number(crate?.plantCount) || 0;
        return count > 0 && plants > 0 && Math.round(plants / count) < per;
      });
      if (looseRow) bumpCratePiece(looseRow, 0, loose);
      else {
        crates.push({
          cavityName: main.cavityName || "",
          cavity: main.cavity || "",
          crateCount: 1,
          plantCount: loose,
          crateDetails: [{ crateCount: 1, plantCount: loose }],
        });
      }
    }
  } else {
    let left = -delta;
    for (const crate of crates) {
      if (left < 1) break;
      const plants = Number(crate?.plantCount) || 0;
      const take = Math.min(plants, left);
      const count = Number(crate?.crateCount) || 0;
      const dropCrates = per > 0 ? Math.min(count, Math.floor(take / per)) : 0;
      bumpCratePiece(crate, -dropCrates, -take);
      left -= take;
    }
  }
  if (plantDetail.quantity != null) {
    plantDetail.quantity = Math.max(0, (Number(plantDetail.quantity) || 0) + delta);
  }
  if (plantDetail.totalPlants != null) {
    plantDetail.totalPlants = Math.max(0, (Number(plantDetail.totalPlants) || 0) + delta);
  }
  return plantDetail;
}

function detailIndexForRow(dispatchDoc, row) {
  const details = dispatchDoc?.orderDispatchDetails || [];
  const orderId = String(row?.orderObjectId || row?.orderId || "");
  if (orderId) {
    const found = details.findIndex((item) => String(item?.orderId || "") === orderId);
    if (found >= 0) return found;
  }
  const index = Number(row?.plantRowIndex);
  return Number.isInteger(index) && details[index] ? index : -1;
}

function explicitLineQty(line) {
  if (line?.batchNumber && Math.floor(Number(line.qty) || 0) > 0) {
    return Math.floor(Number(line.qty) || 0);
  }
  const picks = Array.isArray(line?.picks) ? line.picks : [];
  if (!picks.length) return 0;
  return picks.reduce((sum, pick) => sum + (Math.floor(Number(pick?.qty) || 0) || 0), 0);
}

/**
 * Load qty equals the pending office increase (वाढवा) → raise crates and the
 * dispatch qty when the line does not already include them, then clear the gap.
 *
 * Only pendingPlantDelta counts. need−loaded must not be treated as a gap, or a
 * normal full load (e.g. 3700 on an empty 3700 vehicle) doubles the vehicle.
 * Returns true when the in-memory dispatch was updated.
 */
export async function consumePositivePlantGap(dispatchDoc, row, line) {
  const asked = explicitLineQty(line);
  const index = detailIndexForRow(dispatchDoc, row);
  if (asked < 1 || index < 0) return false;
  const detail = dispatchDoc.orderDispatchDetails[index];
  const pending = Math.floor(Number(detail?.pendingPlantDelta) || 0);
  if (pending < 1 || pending !== asked) return false;
  if (!detail.plantGapOnLine) {
    const plant = (dispatchDoc.plantsDetails || [])[Number(row.plantRowIndex)];
    if (plant) applyPlantCountDelta(plant, pending);
    detail.dispatchQuantity = Math.max(0, (Number(detail.dispatchQuantity) || 0) + pending);
  }
  detail.pendingPlantDelta = Math.max(0, pending - asked);
  if (!detail.pendingPlantDelta) detail.plantGapOnLine = false;
  dispatchDoc.markModified?.("plantsDetails");
  dispatchDoc.markModified?.("orderDispatchDetails");
  await dispatchDoc.save();
  return true;
}

/** Unload qty equals the pending decrease → shrink the vehicle line and clear the gap. */
export async function consumeNegativePlantGap(dispatchDoc, unloadedQty) {
  const qty = Math.floor(Number(unloadedQty) || 0);
  if (qty < 1) return false;
  const details = dispatchDoc.orderDispatchDetails || [];
  const hits = details
    .map((detail, index) => ({ detail, index, gap: Math.floor(Number(detail?.pendingPlantDelta) || 0) }))
    .filter((hit) => hit.gap < 0 && -hit.gap === qty);
  if (hits.length !== 1) return false;
  const hit = hits[0];
  if (!hit.detail.plantGapOnLine) {
    const plant = (dispatchDoc.plantsDetails || [])[hit.index];
    if (plant) applyPlantCountDelta(plant, hit.gap);
    hit.detail.dispatchQuantity = Math.max(0, (Number(hit.detail.dispatchQuantity) || 0) + hit.gap);
  }
  hit.detail.pendingPlantDelta = 0;
  hit.detail.plantGapOnLine = false;
  dispatchDoc.markModified?.("plantsDetails");
  dispatchDoc.markModified?.("orderDispatchDetails");
  await dispatchDoc.save();
  return true;
}

function cropLabel(dispatchDoc, detailIndex) {
  const plant = (dispatchDoc?.plantsDetails || [])[detailIndex];
  return String(plant?.name || "").replace(/\s*->\s*/g, " · ").trim();
}

async function sendGapAlert(dispatchDoc, index, open, loaded) {
  const driverName = String(dispatchDoc.driverName || "").trim();
  const driverMobile = String(dispatchDoc.driverMobile || "").trim();
  const driver =
    driverName && driverMobile && !driverName.includes(driverMobile)
      ? `${driverName} (${driverMobile})`
      : driverName || driverMobile;
  const message = formatPlantGapMessage({
    delta: open,
    loaded,
    transportId: dispatchDoc.transportId,
    vehicle: dispatchDoc.vehicleNumber || dispatchDoc.vehicleName || "",
    driver,
    crop: cropLabel(dispatchDoc, index),
  });
  if (!message) return false;
  const gapKey = `${dispatchDoc.transportId}|${open}`;
  const now = Date.now();
  const prev = recentGapSends.get(gapKey) || 0;
  if (now - prev < 20000) return false;
  recentGapSends.set(gapKey, now);
  notePlantGapAlert({ transportId: dispatchDoc.transportId, gap: open });
  const { plantGapAlertTargets } = await import("../../utility/whatsappSlipRouting.js");
  const targets = await plantGapAlertTargets();
  if (!targets.length) return false;
  await Promise.all(targets.map((phone) => sendWhatsAppMessage(phone, message)));
  return true;
}

const recentGapSends = new Map();

/**
 * Dispatch qty edit or a newly added order on a vehicle that already has shed load.
 * Uses the office edit delta only — never need−loaded (that doubles empty / full loads).
 * plantsDetails already match the new total, so plantGapOnLine skips a second bump on load.
 */
export async function notifyDispatchLineGap({ dispatchId, orderId, delta }) {
  const gap = Math.floor(Number(delta) || 0);
  if (!dispatchId || !orderId || !gap) return { sent: 0 };
  const dispatchDoc = await Dispatch.findById(dispatchId);
  if (!dispatchDoc || !OPEN_STATUSES.includes(String(dispatchDoc.transportStatus || ""))) {
    return { sent: 0 };
  }
  const index = (dispatchDoc.orderDispatchDetails || []).findIndex(
    (row) => String(row?.orderId || "") === String(orderId)
  );
  if (index < 0) return { sent: 0 };
  const detail = dispatchDoc.orderDispatchDetails[index];
  const loaded = Math.max(0, Math.floor(Number(detail.shedLoadedQuantity) || 0));
  // Empty vehicle: office edit only updates the D slip — no वाढवा / कमी करा.
  if (loaded < 1) {
    detail.pendingPlantDelta = 0;
    detail.plantGapOnLine = false;
    dispatchDoc.markModified("orderDispatchDetails");
    await dispatchDoc.save();
    return { sent: 0 };
  }
  detail.pendingPlantDelta = gap;
  detail.plantGapOnLine = true;
  dispatchDoc.markModified("orderDispatchDetails");
  await dispatchDoc.save();
  const sent = await sendGapAlert(dispatchDoc, index, gap, loaded);
  return { sent: sent ? 1 : 0 };
}

export function scheduleDispatchPlantGapAlerts(dispatchId, rows) {
  const list = (rows || []).filter(
    (row) => row?.orderId && Math.floor(Number(row.delta) || 0) !== 0
  );
  if (!dispatchId || !list.length) return;
  setImmediate(() => {
    (async () => {
      for (const row of list) {
        try {
          await notifyDispatchLineGap({
            dispatchId,
            orderId: row.orderId,
            delta: row.delta,
          });
        } catch (error) {
          console.error("[plant gap] dispatch line notify failed:", error?.message || error);
        }
      }
    })();
  });
}

export async function notifyOpenDispatchesOfPlantGap({ orderId, delta }) {
  const gap = Math.floor(Number(delta) || 0);
  if (!orderId || !gap) return { sent: 0 };
  const dispatches = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: OPEN_STATUSES },
    "orderDispatchDetails.orderId": orderId,
  });
  let sent = 0;
  for (const dispatchDoc of dispatches) {
    const index = (dispatchDoc.orderDispatchDetails || []).findIndex(
      (row) => String(row?.orderId || "") === String(orderId)
    );
    if (index < 0) continue;
    const detail = dispatchDoc.orderDispatchDetails[index];
    const loaded = Math.max(0, Math.floor(Number(detail.shedLoadedQuantity) || 0));
    if (loaded < 1) continue;
    detail.pendingPlantDelta = Math.floor(Number(detail.pendingPlantDelta) || 0) + gap;
    detail.plantGapOnLine = false;
    dispatchDoc.markModified("orderDispatchDetails");
    await dispatchDoc.save();
    const open = openPlantGap(detail);
    if (!open) continue;
    const sentOne = await sendGapAlert(dispatchDoc, index, open, loaded);
    if (sentOne) sent += 1;
  }
  return { sent };
}
