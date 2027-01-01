import catchAsync from "../utility/catchAsync.js";
import AppError from "../utility/appError.js";
import generateResponse from "../utility/responseFormat.js";
import { canUsePrimaryShed, normalizeJob } from "../utility/primaryShedNotice.js";
import {
  editPrimaryLagwad,
  listPrimaryBoard,
  listPrimaryLagwadEntries,
  receiveLabLine,
  sendPlants,
  sowBottles,
  sowMany,
} from "../services/primaryBatchLedger.service.js";
import {
  acceptPrimaryWhatsappSlip,
  listPendingPrimarySlips,
  rejectPrimaryWhatsappSlip,
} from "../services/whatsappPrimaryInbound.service.js";

function canSeePrimaryLagwad(user) {
  if (canUsePrimaryShed(user)) return true;
  const keys = [normalizeJob(user?.role), normalizeJob(user?.jobTitle)];
  return keys.some((key) => key === "ADMIN" || key === "OFFICEADMIN");
}

export const getPrimaryBoard = catchAsync(async (req, res) => {
  const data = await listPrimaryBoard();
  res.status(200).json(generateResponse("Success", "Primary board", data));
});

export const getPrimaryLagwadEntries = catchAsync(async (req, res, next) => {
  if (!canSeePrimaryLagwad(req.user)) {
    return next(new AppError("Primary lagwad is only for admin or primary", 403));
  }
  const data = await listPrimaryLagwadEntries();
  res.status(200).json(generateResponse("Success", "Primary lagwad", data));
});

export const getPendingPrimarySlips = catchAsync(async (req, res, next) => {
  if (!canSeePrimaryLagwad(req.user)) {
    return next(new AppError("Primary lagwad is only for admin or primary", 403));
  }
  const pending = await listPendingPrimarySlips();
  res.status(200).json({ success: true, pending });
});

export const postAcceptPrimarySlip = catchAsync(async (req, res, next) => {
  if (!canSeePrimaryLagwad(req.user)) {
    return next(new AppError("Primary lagwad is only for admin or primary", 403));
  }
  const slip = await acceptPrimaryWhatsappSlip(req.params.id, {
    batchId: req.body?.batchId,
    batchNumber: req.body?.batchNumber,
    shed: req.body?.shed,
    laboursLadies: req.body?.laboursLadies,
    laboursGents: req.body?.laboursGents,
    sowDate: req.body?.sowDate,
    lines: req.body?.lines,
  });
  res.status(200).json({ success: true, message: "Accepted", pending: slip });
});

export const patchPrimaryLagwad = catchAsync(async (req, res, next) => {
  if (!canSeePrimaryLagwad(req.user)) {
    return next(new AppError("Primary lagwad is only for admin or primary", 403));
  }
  const data = await editPrimaryLagwad({
    sowId: req.params.id,
    sowIds: req.body?.sowIds,
    batchId: req.body?.batchId,
    shed: req.body?.shed,
    sowDate: req.body?.sowDate,
    laboursLadies: req.body?.laboursLadies,
    laboursGents: req.body?.laboursGents,
    lines: req.body?.lines,
  });
  res.status(200).json(generateResponse("Success", "Lagwad updated", data));
});

export const postRejectPrimarySlip = catchAsync(async (req, res, next) => {
  if (!canSeePrimaryLagwad(req.user)) {
    return next(new AppError("Primary lagwad is only for admin or primary", 403));
  }
  const slip = await rejectPrimaryWhatsappSlip(req.params.id);
  res.status(200).json({ success: true, message: "Rejected", pending: slip });
});

export const postPrimaryReceive = catchAsync(async (req, res) => {
  const data = await receiveLabLine({
    batchId: req.body?.batchId,
    labOutwardId: req.body?.labOutwardId,
  });
  res.status(200).json(generateResponse("Success", "Received", data));
});

export const postPrimarySow = catchAsync(async (req, res) => {
  if (Array.isArray(req.body?.batches)) {
    const data = await sowMany({
      batches: req.body.batches,
      laboursLadies: req.body?.laboursLadies,
      laboursGents: req.body?.laboursGents,
      sowDate: req.body?.sowDate,
    });
    return res.status(200).json(generateResponse("Success", "Lagwad saved", data));
  }
  const data = await sowBottles({
    batchId: req.body?.batchId,
    bottles: req.body?.bottles,
    expectedPlants: req.body?.expectedPlants,
    sowDate: req.body?.sowDate,
    size: req.body?.size,
    lines: req.body?.lines,
    laboursLadies: req.body?.laboursLadies,
    laboursGents: req.body?.laboursGents,
  });
  res.status(200).json(generateResponse("Success", "Sown", data));
});

export const postPrimarySend = catchAsync(async (req, res) => {
  const data = await sendPlants({
    batchId: req.body?.batchId,
    sowId: req.body?.sowId,
    plants: req.body?.plants,
  });
  res.status(200).json(generateResponse("Success", "Sent", data));
});
