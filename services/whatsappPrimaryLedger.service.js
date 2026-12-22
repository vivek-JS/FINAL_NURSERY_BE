/**
 * Apply, reverse, and edit primary WhatsApp slips on the lab → primary → secondary ledger.
 */
import mongoose from "mongoose";
import AppError from "../utility/appError.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import PrimaryBatchLedger from "../models/primaryBatchLedger.model.js";
import WhatsAppPrimarySlip from "../models/whatsappPrimarySlip.model.js";
import { batchNumbersMatch } from "./lagwadWhatsappSlipParser.service.js";
import { receiveLabLine, sendPlants, sowMany } from "./primaryBatchLedger.service.js";
import { mortalityExpectedPlants, normalizeSize, plantsNotSent } from "../utility/primaryLedgerMath.js";

const BLOCKED = {
  receive: "आधीच लागवड झाली",
  lagwad: "आधीच डिस्पॅच झाली",
  dispatch: "सेकंडरीने घेतले",
};

function plainLines(lines) {
  return (lines || []).map((line) => ({
    size: line.size,
    plants: Math.floor(Number(line.plants) || 0),
    bottles: Math.floor(Number(line.bottles) || 0),
    labOutwardId: line.labOutwardId ? String(line.labOutwardId) : "",
    sowId: line.sowId ? String(line.sowId) : "",
    primaryOutwardId: line.primaryOutwardId ? String(line.primaryOutwardId) : "",
  }));
}

export function slipSnapshot(slip) {
  const raw = typeof slip.toObject === "function" ? slip.toObject() : slip;
  return {
    kind: raw.kind,
    batchId: raw.batchId ? String(raw.batchId) : "",
    batchNumber: raw.batchNumber || "",
    shed: raw.shed || "",
    supervisorName: raw.supervisorName || "",
    sowDate: raw.sowDate || "",
    laboursLadies: Math.floor(Number(raw.laboursLadies) || 0),
    laboursGents: Math.floor(Number(raw.laboursGents) || 0),
    totalPlants: Math.floor(Number(raw.totalPlants) || 0),
    totalBottles: Math.floor(Number(raw.totalBottles) || 0),
    trays: Number(raw.trays) || (Math.floor(Number(raw.totalBottles) || 0) / 30),
    plantsPerPerson: Math.floor(Number(raw.plantsPerPerson) || 0),
    lines: plainLines(raw.lines),
  };
}

export async function resolvePrimaryBatch(batchNumber) {
  const batches = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber")
    .lean();
  return batches.find((batch) => batchNumbersMatch(batch.batchNumber, batchNumber)) || null;
}

function onHand(ledger, size) {
  return (ledger?.receipts || [])
    .filter((row) => row.size === size)
    .reduce((sum, row) => sum + Math.max(0, Math.floor(Number(row.bottlesLeft) || 0)), 0);
}

function bottlesComingBack(ledger, slip, size) {
  if (!slip || slip.kind !== "lagwad" || !ledger) return 0;
  let back = 0;
  for (const line of slip.lines || []) {
    if (line.size !== size || !line.sowId) continue;
    const sow = ledger.sows.id(line.sowId);
    if (sow && Math.floor(Number(sow.plantsSent) || 0) === 0) {
      back += Math.floor(Number(sow.bottlesUsed) || 0);
    }
  }
  return back;
}

async function findOpenLabLine(batchId, size, bottles, releaseIds = [], skipIds = []) {
  const outward = await PlantOutward.findOne({ batchId }).select("outward").lean();
  const ledger = await PrimaryBatchLedger.findOne({ batchId }).select("receipts.labOutwardId").lean();
  const taken = new Set((ledger?.receipts || []).map((row) => String(row.labOutwardId)));
  for (const id of releaseIds) taken.delete(String(id));
  const skip = new Set(skipIds.map(String));
  const want = normalizeSize(size);
  const count = Math.floor(Number(bottles) || 0);
  for (const lab of outward?.outward || []) {
    const id = String(lab._id);
    if (skip.has(id) || taken.has(id)) continue;
    if (lab.primaryReviewStatus === "rejected") continue;
    if (lab.transferStatus && lab.transferStatus !== "available") continue;
    if (normalizeSize(lab.size || "R1") !== want) continue;
    if (Math.floor(Number(lab.bottles) || 0) !== count) continue;
    if (count < 1) continue;
    return id;
  }
  return "";
}

function outwardBlocked(row) {
  if (!row) return false;
  if (row.isReceived) return true;
  if (row.secondaryAcknowledgedAt) return true;
  return Boolean(row.transferStatus && row.transferStatus !== "available");
}

function pickSowId(ledger, size, plants, extra = {}, reserved = {}) {
  const need = Math.floor(Number(plants) || 0);
  const rows = [...(ledger?.sows || [])]
    .filter((sow) => sow.size === normalizeSize(size))
    .sort((a, b) => new Date(a.sowDate) - new Date(b.sowDate));
  for (const sow of rows) {
    const id = String(sow._id);
    const gap =
      plantsNotSent(sow.mortalityExpectedPlants, sow.plantsSent) +
      (extra[id] || 0) -
      (reserved[id] || 0);
    if (gap >= need && need > 0) return id;
  }
  return "";
}

export async function assertPrimarySlipApplicable(parsed, batchId, releasing = null) {
  if (parsed.kind === "receive") {
    const releaseIds = (releasing?.lines || []).map((line) => line.labOutwardId).filter(Boolean);
    const used = [];
    for (const line of parsed.lines) {
      const id = await findOpenLabLine(batchId, line.size, line.bottles, releaseIds, used);
      if (!id) throw new AppError("लॅब लाइन सापडली नाही", 400);
      used.push(id);
    }
    return;
  }
  if (parsed.kind === "lagwad") {
    if ((parsed.laboursLadies || 0) + (parsed.laboursGents || 0) < 1) {
      throw new AppError("Enter ladies or gents", 400);
    }
    const ledger = await PrimaryBatchLedger.findOne({ batchId });
    for (const line of parsed.lines) {
      const have = onHand(ledger, line.size) + bottlesComingBack(ledger, releasing, line.size);
      if (have < line.bottles) throw new AppError(`Not enough ${line.size} bottles on hand`, 400);
    }
    return;
  }
  const ledger = await PrimaryBatchLedger.findOne({ batchId });
  const outward = await PlantOutward.findOne({ batchId }).select("primaryOutward");
  const extra = {};
  if (releasing?.kind === "dispatch") {
    for (const line of releasing.lines || []) {
      const row = outward?.primaryOutward?.id?.(line.primaryOutwardId);
      if (!row || outwardBlocked(row)) continue;
      const sowId = String(row.ledgerSowId || "");
      if (!sowId) continue;
      extra[sowId] = (extra[sowId] || 0) + Math.floor(Number(row.totalQuantity) || 0);
    }
  }
  const reserved = {};
  for (const line of parsed.lines) {
    const sowId = pickSowId(ledger, line.size, line.plants, extra, reserved);
    if (!sowId) throw new AppError("पाठवायला रोप नाहीत", 400);
    reserved[sowId] = (reserved[sowId] || 0) + line.plants;
  }
}

export async function assertPrimarySlipReversible(slip) {
  if (!slip?.batchId) return;
  if (slip.kind === "receive") {
    const ledger = await PrimaryBatchLedger.findOne({ batchId: slip.batchId });
    for (const line of slip.lines || []) {
      const row = (ledger?.receipts || []).find((item) => String(item.labOutwardId) === String(line.labOutwardId));
      if (!row) continue;
      if (Math.floor(Number(row.bottlesLeft) || 0) < Math.floor(Number(row.bottles) || 0)) {
        throw new AppError(BLOCKED.receive, 400);
      }
    }
    return;
  }
  if (slip.kind === "lagwad") {
    const ledger = await PrimaryBatchLedger.findOne({ batchId: slip.batchId });
    for (const line of slip.lines || []) {
      const sow = line.sowId ? ledger?.sows?.id?.(line.sowId) : null;
      if (sow && Math.floor(Number(sow.plantsSent) || 0) > 0) throw new AppError(BLOCKED.lagwad, 400);
    }
    return;
  }
  const outward = await PlantOutward.findOne({ batchId: slip.batchId }).select("primaryOutward");
  for (const line of slip.lines || []) {
    const row = line.primaryOutwardId ? outward?.primaryOutward?.id?.(line.primaryOutwardId) : null;
    if (outwardBlocked(row)) throw new AppError(BLOCKED.dispatch, 400);
  }
}

function returnBottles(receipts, bottles, size) {
  let left = Math.floor(Number(bottles) || 0);
  for (const row of receipts) {
    if (left <= 0) break;
    if (row.size !== size) continue;
    const room = Math.max(0, Math.floor(Number(row.bottles) || 0) - Math.floor(Number(row.bottlesLeft) || 0));
    const put = Math.min(room, left);
    row.bottlesLeft = Math.floor(Number(row.bottlesLeft) || 0) + put;
    left -= put;
  }
  if (left > 0) throw new AppError("Could not return bottles", 400);
}

async function reverseReceiveLine(batchId, labOutwardId) {
  if (!labOutwardId) return;
  const ledger = await PrimaryBatchLedger.findOne({ batchId });
  if (!ledger) return;
  const row = (ledger.receipts || []).find((item) => String(item.labOutwardId) === String(labOutwardId));
  if (!row) return;
  if (Math.floor(Number(row.bottlesLeft) || 0) < Math.floor(Number(row.bottles) || 0)) {
    throw new AppError(BLOCKED.receive, 400);
  }
  const bottles = Math.floor(Number(row.bottles) || 0);
  ledger.bottlesReceived = Math.max(0, Math.floor(Number(ledger.bottlesReceived) || 0) - bottles);
  ledger.bottlesLeft = Math.max(0, Math.floor(Number(ledger.bottlesLeft) || 0) - bottles);
  ledger.receipts = ledger.receipts
    .filter((item) => String(item.labOutwardId) !== String(labOutwardId))
    .map((item) => (typeof item.toObject === "function" ? item.toObject() : item));
  ledger.markModified("receipts");
  await ledger.save();
}

async function reverseLagwadLine(batchId, sowId) {
  if (!sowId) return;
  const ledger = await PrimaryBatchLedger.findOne({ batchId });
  if (!ledger) return;
  const sow = ledger.sows.id(sowId);
  if (!sow) return;
  if (Math.floor(Number(sow.plantsSent) || 0) > 0) throw new AppError(BLOCKED.lagwad, 400);
  const bottles = Math.floor(Number(sow.bottlesUsed) || 0);
  returnBottles(ledger.receipts, bottles, sow.size);
  ledger.bottlesLeft = Math.floor(Number(ledger.bottlesLeft) || 0) + bottles;
  ledger.bottlesSown = Math.max(0, Math.floor(Number(ledger.bottlesSown) || 0) - bottles);
  ledger.expectedPlants = Math.max(0, Math.floor(Number(ledger.expectedPlants) || 0) - Math.floor(Number(sow.expectedPlants) || 0));
  ledger.mortalityExpectedPlants = Math.max(
    0,
    Math.floor(Number(ledger.mortalityExpectedPlants) || 0) - Math.floor(Number(sow.mortalityExpectedPlants) || 0)
  );
  sow.deleteOne();
  await ledger.save();
}

async function reverseDispatchLine(batchId, primaryOutwardId) {
  if (!primaryOutwardId) return;
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const outward = await PlantOutward.findOne({ batchId }).session(session);
    const line = outward?.primaryOutward?.id?.(primaryOutwardId);
    if (!line) {
      await session.abortTransaction();
      return;
    }
    if (outwardBlocked(line)) throw new AppError(BLOCKED.dispatch, 400);
    const plants = Math.floor(Number(line.totalQuantity) || 0);
    const ledger = await PrimaryBatchLedger.findOne({ batchId }).session(session);
    const sow = line.ledgerSowId ? ledger?.sows?.id?.(line.ledgerSowId) : null;
    if (sow) {
      sow.plantsSent = Math.max(0, Math.floor(Number(sow.plantsSent) || 0) - plants);
      ledger.plantsSent = Math.max(0, Math.floor(Number(ledger.plantsSent) || 0) - plants);
      await ledger.save({ session });
    }
    line.deleteOne();
    await outward.save({ session });
    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
}

export async function reversePrimarySlip(slip) {
  const batchId = slip.batchId;
  const lines = [...(slip.lines || [])];
  if (slip.kind === "receive") {
    for (const line of lines) await reverseReceiveLine(batchId, line.labOutwardId);
    return;
  }
  if (slip.kind === "lagwad") {
    for (const line of lines) await reverseLagwadLine(batchId, line.sowId);
    return;
  }
  for (const line of lines) await reverseDispatchLine(batchId, line.primaryOutwardId);
}

async function outwardIdFor(batchId, sowId, plants) {
  const doc = await PlantOutward.findOne({ batchId }).select("primaryOutward").lean();
  const rows = doc?.primaryOutward || [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (String(row.ledgerSowId || "") !== String(sowId)) continue;
    if (Math.floor(Number(row.totalQuantity) || 0) !== Math.floor(Number(plants) || 0)) continue;
    return String(row._id);
  }
  return "";
}

export async function applyPrimarySlip(parsed, batchId) {
  const lines = parsed.lines.map((line) => ({
    size: line.size,
    plants: line.plants,
    bottles: line.bottles,
    labOutwardId: null,
    sowId: null,
    primaryOutwardId: null,
  }));

  if (parsed.kind === "receive") {
    const done = [];
    try {
      for (const line of lines) {
        const labOutwardId = await findOpenLabLine(batchId, line.size, line.bottles);
        if (!labOutwardId) throw new AppError("लॅब लाइन सापडली नाही", 400);
        await receiveLabLine({ batchId, labOutwardId });
        line.labOutwardId = labOutwardId;
        done.push(labOutwardId);
      }
    } catch (err) {
      for (const id of done.reverse()) await reverseReceiveLine(batchId, id);
      throw err;
    }
    return lines;
  }

  if (parsed.kind === "lagwad") {
    const beforeDoc = await PrimaryBatchLedger.findOne({ batchId }).select("sows._id");
    const before = new Set((beforeDoc?.sows || []).map((sow) => String(sow._id)));
    await sowMany({
      batches: [
        {
          batchId,
          lines: lines.map((line) => ({
            size: line.size,
            bottles: line.bottles,
            expectedPlants: line.plants,
          })),
        },
      ],
      laboursLadies: parsed.laboursLadies,
      laboursGents: parsed.laboursGents,
      sowDate: parsed.date || undefined,
    });
    const after = await PrimaryBatchLedger.findOne({ batchId }).select("sows");
    const created = [...(after?.sows || [])].filter((sow) => !before.has(String(sow._id)));
    for (const line of lines) {
      const index = created.findIndex(
        (sow) =>
          sow.size === line.size &&
          Math.floor(Number(sow.expectedPlants) || 0) === line.plants &&
          Math.floor(Number(sow.bottlesUsed) || 0) === line.bottles
      );
      if (index < 0) continue;
      line.sowId = String(created[index]._id);
      created.splice(index, 1);
    }
    return lines;
  }

  const sent = [];
  try {
    for (const line of lines) {
      const sowId = pickSowId(await PrimaryBatchLedger.findOne({ batchId }), line.size, line.plants);
      if (!sowId) throw new AppError("पाठवायला रोप नाहीत", 400);
      await sendPlants({ batchId, sowId, plants: line.plants });
      const primaryOutwardId = await outwardIdFor(batchId, sowId, line.plants);
      line.sowId = sowId;
      line.primaryOutwardId = primaryOutwardId;
      sent.push(primaryOutwardId);
    }
  } catch (err) {
    for (const id of sent.reverse()) await reverseDispatchLine(batchId, id);
    throw err;
  }
  return lines;
}

async function touchSlipLine(entryId, next) {
  if (!entryId) return;
  const slip = await WhatsAppPrimarySlip.findOne({
    $or: [
      { "lines.labOutwardId": entryId },
      { "lines.sowId": entryId },
      { "lines.primaryOutwardId": entryId },
    ],
  });
  if (!slip) return;
  const line = (slip.lines || []).find((row) =>
    [row.labOutwardId, row.sowId, row.primaryOutwardId].some((id) => id && String(id) === String(entryId))
  );
  if (!line) return;
  if (next.remove) {
    slip.lines = slip.lines.filter(
      (row) => ![row.labOutwardId, row.sowId, row.primaryOutwardId].some((id) => id && String(id) === String(entryId))
    );
  } else if (next.plants != null) {
    line.plants = next.plants;
    slip.totalPlants = slip.lines.reduce((sum, row) => sum + Math.floor(Number(row.plants) || 0), 0);
  }
  await slip.save();
}

export async function changePrimaryActivityQty(log, nextQty) {
  const action = String(log.action || "");
  const batchId = log.batchId;
  const entryId = log.entryId;
  const next = Math.floor(Number(nextQty) || 0);
  if (!batchId || !entryId) throw new AppError("This move has no primary row saved, so it cannot be changed.", 400);

  if (action === "primary_receive") {
    if (next > 0) {
      throw new AppError("Receive follows the lab bottle count. Send the full slip on WhatsApp.", 400);
    }
    await assertPrimarySlipReversible({ kind: "receive", batchId, lines: [{ labOutwardId: entryId }] });
    await reverseReceiveLine(batchId, entryId);
    await touchSlipLine(entryId, { remove: true });
    return { stockChange: 0, excessChange: 0 };
  }

  if (action === "primary_lagwad") {
    const ledger = await PrimaryBatchLedger.findOne({ batchId });
    const sow = ledger?.sows?.id?.(entryId);
    if (!sow) throw new AppError("That lagwad row is no longer on the batch", 404);
    if (Math.floor(Number(sow.plantsSent) || 0) > 0) throw new AppError(BLOCKED.lagwad, 400);
    if (next < 1) {
      await reverseLagwadLine(batchId, entryId);
      await touchSlipLine(entryId, { remove: true });
      return { stockChange: 0, excessChange: 0 };
    }
    const prevExpected = Math.floor(Number(sow.expectedPlants) || 0);
    const prevMortality = Math.floor(Number(sow.mortalityExpectedPlants) || 0);
    const mortality = mortalityExpectedPlants(next);
    sow.expectedPlants = next;
    sow.mortalityExpectedPlants = mortality;
    ledger.expectedPlants = Math.max(0, Math.floor(Number(ledger.expectedPlants) || 0) - prevExpected + next);
    ledger.mortalityExpectedPlants = Math.max(
      0,
      Math.floor(Number(ledger.mortalityExpectedPlants) || 0) - prevMortality + mortality
    );
    await ledger.save();
    await touchSlipLine(entryId, { plants: next });
    return { stockChange: -Math.floor(Number(sow.bottlesUsed) || 0), excessChange: 0 };
  }

  if (action === "primary_dispatch") {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      const outward = await PlantOutward.findOne({ batchId }).session(session);
      const line = outward?.primaryOutward?.id?.(entryId);
      if (!line) throw new AppError("That dispatch row is no longer on the batch", 404);
      if (outwardBlocked(line)) throw new AppError(BLOCKED.dispatch, 400);
      const current = Math.floor(Number(line.totalQuantity) || 0);
      const delta = next - current;
      const ledger = await PrimaryBatchLedger.findOne({ batchId }).session(session);
      const sow = line.ledgerSowId ? ledger?.sows?.id?.(line.ledgerSowId) : null;
      if (delta > 0) {
        const gap = sow ? plantsNotSent(sow.mortalityExpectedPlants, sow.plantsSent) : 0;
        if (delta > gap) throw new AppError(`You can send up to ${gap} plants`, 400);
      }
      if (sow && ledger) {
        sow.plantsSent = Math.max(0, Math.floor(Number(sow.plantsSent) || 0) + delta);
        ledger.plantsSent = Math.max(0, Math.floor(Number(ledger.plantsSent) || 0) + delta);
        await ledger.save({ session });
      }
      if (next < 1) {
        line.deleteOne();
      } else {
        line.totalQuantity = next;
        line.numberOfPlants = next;
        line.availableQuantity = next;
      }
      await outward.save({ session });
      await session.commitTransaction();
    } catch (err) {
      if (session.inTransaction()) await session.abortTransaction();
      throw err;
    } finally {
      session.endSession();
    }
    await touchSlipLine(entryId, next < 1 ? { remove: true } : { plants: next });
    return { stockChange: 0, excessChange: 0 };
  }

  throw new AppError("This move cannot be changed", 400);
}
