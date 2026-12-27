import catchAsync from "../utility/catchAsync.js";
import AppError from "../utility/appError.js";
import generateResponse from "../utility/responseFormat.js";
import {
  listGlobalDocumentSequences,
  setGlobalDocumentSequence,
  migrateGlobalSequencesFromPlantKeys,
} from "../services/invoiceSequence.service.js";
import { getSequenceLedger } from "../services/sequenceLedger.service.js";
import { regenerateOrCreateDeliveryChallanPdf } from "../services/orderDeliveryChallanPdf.service.js";
import { cancelLedgerDeliveryChallan } from "../services/cancelDispatch.service.js";

const LEDGER_ROLES = new Set([
  "SUPER_ADMIN",
  "SUPERADMIN",
  "OFFICE_ADMIN",
  "OFFICEADMIN",
  "ACCOUNTANT",
]);

export const getSequenceLedgerHandler = catchAsync(async (req, res, next) => {
  const roles = [req.user?.role, req.user?.jobTitle].filter(Boolean);
  if (!roles.some((role) => LEDGER_ROLES.has(role))) {
    return next(new AppError("You are not allowed to view the sequence ledger", 403));
  }
  const data = await getSequenceLedger({
    kind: req.query?.kind,
    series: req.query?.series,
    filter: req.query?.filter,
    q: req.query?.q,
    page: req.query?.page,
    limit: req.query?.limit,
    from: req.query?.from,
    to: req.query?.to,
  });
  res.status(200).json(generateResponse("Success", "Sequence ledger", data));
});

export const regenerateLedgerDcHandler = catchAsync(async (req, res, next) => {
  const roles = [req.user?.role, req.user?.jobTitle].filter(Boolean);
  if (!roles.some((role) => LEDGER_ROLES.has(role))) {
    return next(new AppError("You are not allowed to regenerate delivery challans", 403));
  }
  const orderId = String(req.body?.orderId || "").trim();
  if (!orderId) return next(new AppError("orderId is required", 400));

  try {
    const data = await regenerateOrCreateDeliveryChallanPdf(orderId, {
      generatedBy: req.user?._id || null,
    });
    const { ensureOrderDispatchWhatsAppOnce } = await import(
      "../services/orderDispatchWhatsApp.service.js"
    );
    const whatsappDispatch = await ensureOrderDispatchWhatsAppOnce(orderId, {
      allowManualResend: false,
    });
    res.status(200).json(
      generateResponse("Success", data.message, { ...data, whatsappDispatch })
    );
  } catch (error) {
    return next(new AppError(error.message || "Failed to generate PDF", error.statusCode || 500));
  }
});

export const cancelLedgerDcHandler = catchAsync(async (req, res, next) => {
  const roles = [req.user?.role, req.user?.jobTitle].filter(Boolean);
  if (!roles.some((role) => LEDGER_ROLES.has(role))) {
    return next(new AppError("You are not allowed to cancel delivery challans", 403));
  }
  const orderId = String(req.body?.orderId || "").trim();
  if (!orderId) return next(new AppError("orderId is required", 400));
  const data = await cancelLedgerDeliveryChallan(orderId, req.user?._id || null);
  const message = data.alreadyCancelled
    ? `Delivery challan ${data.number} is already cancelled.`
    : `Delivery challan ${data.number} cancelled. The number is unchanged.`;
  res.status(200).json(generateResponse("Success", message, data));
});

export const getDeliveryChallanInvoiceSequence = catchAsync(async (req, res) => {
  const data = await listGlobalDocumentSequences();
  res.status(200).json(generateResponse("Success", "Document sequence settings", data));
});

export const putDeliveryChallanInvoiceSequence = catchAsync(async (req, res, next) => {
  const prefix = req.body?.prefix;
  const nextNumber = req.body?.nextNumber;
  const kindRaw = req.body?.kind ?? req.body?.sequenceKind ?? req.body?.type ?? "dc";
  const billableRaw = req.body?.billable ?? req.body?.bucket ?? true;
  let billable = true;
  if (billableRaw === false || billableRaw === "false" || billableRaw === "nonBillable") {
    billable = false;
  } else if (billableRaw === "billable") {
    billable = true;
  }

  if (nextNumber !== undefined && nextNumber !== null) {
    const nn = Number(nextNumber);
    if (!Number.isFinite(nn) || nn < 1 || !Number.isInteger(nn)) {
      return next(new AppError("nextNumber must be a positive integer", 400));
    }
  }

  if (prefix !== undefined && prefix !== null && String(prefix).trim() === "") {
    return next(new AppError("prefix cannot be empty (omit to keep current)", 400));
  }

  const data = await setGlobalDocumentSequence({
    kind: kindRaw,
    billable,
    prefix,
    nextNumber,
  });

  const message =
    data?.kind === "invoice"
      ? `Global invoice sequence (${billable ? "billable" : "non-billable"}) updated. Existing issued numbers on orders are unchanged.`
      : "Global DC sequence updated. Billable and non-billable challans share this counter. Existing issued numbers on orders are unchanged.";
  res.status(200).json(generateResponse("Success", message, data));
});

/** @deprecated Plant-scoped sequences removed — returns empty list */
export const getPlantInvoiceSequences = catchAsync(async (req, res) => {
  res.status(200).json(
    generateResponse("Success", "Plant sequences deprecated; use global invoice-sequence API", [])
  );
});

/** @deprecated Redirects to global bucket update when plantId omitted */
export const putPlantInvoiceSequence = catchAsync(async (req, res, next) => {
  const plantId = req.body?.plantId || req.params?.plantId;
  if (plantId) {
    return next(
      new AppError(
        "Per-plant sequences are no longer supported. Use PUT /invoice-sequence with kind and billable.",
        400
      )
    );
  }
  return putDeliveryChallanInvoiceSequence(req, res, next);
});

export const postMigrateGlobalSequences = catchAsync(async (req, res) => {
  await migrateGlobalSequencesFromPlantKeys();
  const data = await listGlobalDocumentSequences();
  res.status(200).json(
    generateResponse("Success", "Global sequences migrated from legacy plant counters", data)
  );
});
