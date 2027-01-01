import express from "express";
import {
  addLabEntry,
  updateLabEntry,
  patchLabReviewStatus,
  getPlantOutwardByBatchId,
  getPrimaryMobileDashboard,
  getSecondaryMobileDashboard,
  getAcceptedLabLines,
  getAllPlantOutwards,
  addPrimaryInward,
  updatePrimaryInward,
  deletePrimaryInward,
  getPrimaryInwardByBatchId,
  labToPrimaryInward,
  primaryInwardFifoPreview,
  primaryInwardFifoPreviewGlobal,
  labToPrimaryInwardBulk,
  labToPrimaryInwardBulkGlobal,
  primaryToSecondaryInward,
  secondaryBatchLagwadFromPrimaryOutward,
  secondaryDirectLagwad,
  acknowledgePrimaryOutwardForSecondary,
  recordSecondaryPrimaryOutwardMortality,
  markSecondaryPrimaryOutwardSowingComplete,
  getTransferHistory,
  getShedActivityByBatch,
  getSecondaryInwardActivity,
  primaryInwardToPrimaryOutward,
  primaryBatchInwardToPrimaryOutward,
  patchPrimaryInwardReadinessBypass,
  secondaryInwardToSecondaryOutward,
  getPrimaryInwards,
  getPrimaryInwardLinesPaginated,
  getPrimaryOutwards,
  getSecondaryInwards,
  getSecondaryOutwards,
  getPrimaryInwardById,
  getPrimaryOutwardById,
  getSecondaryInwardById,
  getSecondaryOutwardById,
  getSecondaryOrdersReadyForDispatch,
  getSecondaryVehicleDispatches,
  getDispatchDaySummary,
  getVehicleDispatchAllocationSuggestions,
  getSowReadyEntries,
  getSowBatchOptions,
  postSowLoadPreview,
  getDispatchStockLines,
  getSecondaryPolyhouseStock,
  getSecondaryStockSummary,
  getSecondaryStockNotes,
  getFarmerDispatchPickupBatchSuggestions,
  patchSecondaryInwardReadinessBypass,
  previewSecondaryVehicleLoadHandler,
  postSecondaryVehicleLoad,
  getSecondaryVehicleLoadedLines,
  postSecondaryVehicleUnload,
} from "../controllers/plantOutward.controller.js";
import { postSecondaryVehicleReturn } from "../controllers/secondaryVehicleReturn.controller.js";
import {
  approveWhatsAppPendingLagwad,
  getWhatsAppPendingLagwads,
  parseLagwadMessageToPending,
  rejectWhatsAppPendingLagwad,
} from "../controllers/whatsappLagwadPending.controller.js";
import {
  approveWhatsAppHardeningPending,
  getWhatsAppHardeningPending,
  parseHardeningMessageToPending,
  rejectWhatsAppHardeningPending,
} from "../controllers/whatsappHardeningLoadPending.controller.js";
import {
  getWhatsAppUnlinkedShedLoadOne,
  getWhatsAppUnlinkedShedLoads,
  postCancelUnlinkedShedLoad,
  postLinkUnlinkedShedLoadToInstant,
} from "../controllers/whatsappUnlinkedShedLoad.controller.js";
import {
  getWhatsAppCompletedLoads,
  postEditWhatsAppCompletedLoad,
  postEditWhatsAppStockLog,
  postDeleteWhatsAppStockLog,
} from "../controllers/whatsappCompletedLoads.controller.js";
import {
  getActiveWhatsAppReturnNotices,
  postDismissWhatsAppReturnNotice,
} from "../controllers/whatsappReturnNotice.controller.js";
import { getVehicleReturns } from "../controllers/vehicleReturnList.controller.js";
import {
  postAssignVehicleDispatch,
  requireOwnAssignedDispatch,
} from "../controllers/dispatchAssignment.controller.js";
import {
  postSecondaryDestroyRemaining,
  postSecondaryInwardDestroy,
} from "../controllers/secondaryInwardDestroy.controller.js";
import { optionalVehicleLoadPhotosUpload, vehicleLoadPhotosUpload } from "../middleware/vehicleLoadPhotos.middleware.js";
import {
  getPrimaryBoard,
  getPendingPrimarySlips,
  getPrimaryLagwadEntries,
  patchPrimaryLagwad,
  postAcceptPrimarySlip,
  postPrimaryReceive,
  postPrimarySend,
  postPrimarySow,
  postRejectPrimarySlip,
} from "../controllers/primaryBatchLedger.controller.js";
import { requirePrimaryJob } from "../utility/primaryShedNotice.js";
import {
  postShootDispatchWhatsApp,
  postVehicleLoadPhotos,
} from "../controllers/vehicleLoadShare.controller.js";

const router = express.Router();

router.post("/batch/labs", addLabEntry);
router.patch("/batch/:batchId/lab/:labId/review", patchLabReviewStatus);
router.put("/batch/outward/lab/:batchId/:outwardId/:labId", updateLabEntry);
router.get("/batch/:batchId", getPlantOutwardByBatchId);
router.get("/primary-mobile-dashboard", getPrimaryMobileDashboard);
router.get("/secondary-mobile-dashboard", getSecondaryMobileDashboard);
router.get("/accepted-lab-lines", getAcceptedLabLines);
router.get("/outwards", getAllPlantOutwards);
router.post("/plant-outward/primary-inward", addPrimaryInward);
router.patch(
  "/plant-outward/primary-inward/:batchId/:primaryInwardId",
  updatePrimaryInward
);
router.delete(
  "/plant-outward/:batchId/primary-inward/:primaryInwardId",
  deletePrimaryInward
);
router.get("/plant-outward/primary-inward/:batchId", getPrimaryInwardByBatchId);
router.post("/lab-to-primaryInward/:batchId", labToPrimaryInward);
router.post("/primary-inward-fifo-preview", primaryInwardFifoPreviewGlobal);
router.post("/primary-inward-bulk", labToPrimaryInwardBulkGlobal);
router.post("/primary-inward-fifo-preview/:batchId", primaryInwardFifoPreview);
router.post("/lab-to-primaryInward-bulk/:batchId", labToPrimaryInwardBulk);
router.post(
  "/primaryInward-to-primaryOutward/:batchId",
  primaryInwardToPrimaryOutward
);
router.post(
  "/primary-inward-to-primary-outward-batch/:batchId",
  primaryBatchInwardToPrimaryOutward
);
router.patch(
  "/primary-inward/:batchId/:primaryInwardId/readiness-bypass",
  patchPrimaryInwardReadinessBypass
);
router.post("/primary-to-secondary/:batchId", primaryToSecondaryInward);
router.post(
  "/secondaryInward-to-secondaryOutward/:batchId",
  secondaryInwardToSecondaryOutward
);
router.get("/primary/board", requirePrimaryJob, getPrimaryBoard);
router.get("/primary/lagwad/pending", getPendingPrimarySlips);
router.post("/primary/lagwad/:id/accept", postAcceptPrimarySlip);
router.post("/primary/lagwad/:id/reject", postRejectPrimarySlip);
router.patch("/primary/lagwad/:id", patchPrimaryLagwad);
router.get("/primary/lagwad", getPrimaryLagwadEntries);
router.post("/primary/receive", requirePrimaryJob, postPrimaryReceive);
router.post("/primary/sow", requirePrimaryJob, postPrimarySow);
router.post("/primary/send", requirePrimaryJob, postPrimarySend);

/** Namespaced aliases (same handlers) — primary vs secondary mobile flows */
router.post("/primary/lab-to-primary-inward/:batchId", labToPrimaryInward);
router.post("/primary/primary-inward-fifo-preview", primaryInwardFifoPreviewGlobal);
router.post("/primary/primary-inward-bulk", labToPrimaryInwardBulkGlobal);
router.post("/primary/primary-inward-fifo-preview/:batchId", primaryInwardFifoPreview);
router.post("/primary/lab-to-primary-inward-bulk/:batchId", labToPrimaryInwardBulk);
router.post(
  "/primary/primary-inward-to-primary-outward/:batchId",
  primaryInwardToPrimaryOutward
);
router.post(
  "/primary/:batchId/primary-inward-to-primary-outward-batch",
  primaryBatchInwardToPrimaryOutward
);
router.patch(
  "/primary/:batchId/primary-inward/:primaryInwardId/readiness-bypass",
  patchPrimaryInwardReadinessBypass
);
router.post("/secondary/from-primary-outward/:batchId", primaryToSecondaryInward);
router.post(
  "/secondary/:batchId/batch-lagwad",
  secondaryBatchLagwadFromPrimaryOutward
);
router.post("/secondary/:batchId/direct-lagwad", secondaryDirectLagwad);
router.get("/whatsapp-lagwad-pending", getWhatsAppPendingLagwads);
router.post("/whatsapp-lagwad-pending/parse-message", parseLagwadMessageToPending);
router.post("/whatsapp-lagwad-pending/:id/approve", approveWhatsAppPendingLagwad);
router.post("/whatsapp-lagwad-pending/:id/reject", rejectWhatsAppPendingLagwad);
router.get("/whatsapp-hardening-pending", getWhatsAppHardeningPending);
router.post("/whatsapp-hardening-pending/parse-message", parseHardeningMessageToPending);
router.post("/whatsapp-hardening-pending/:id/approve", approveWhatsAppHardeningPending);
router.post("/whatsapp-hardening-pending/:id/reject", rejectWhatsAppHardeningPending);
router.get("/whatsapp-completed-loads", getWhatsAppCompletedLoads);
router.post("/whatsapp-completed-loads/edit", postEditWhatsAppCompletedLoad);
router.post("/whatsapp-stock-log/edit", postEditWhatsAppStockLog);
router.post("/whatsapp-stock-log/delete", postDeleteWhatsAppStockLog);
router.get("/whatsapp-unlinked-shed-loads", getWhatsAppUnlinkedShedLoads);
router.get("/whatsapp-unlinked-shed-loads/:id", getWhatsAppUnlinkedShedLoadOne);
router.post("/whatsapp-unlinked-shed-loads/link-instant", postLinkUnlinkedShedLoadToInstant);
router.post("/whatsapp-unlinked-shed-loads/:id/cancel", postCancelUnlinkedShedLoad);
router.get("/vehicle-returns", getVehicleReturns);
router.get("/whatsapp-return-notices/active", getActiveWhatsAppReturnNotices);
router.post("/whatsapp-return-notices/:id/dismiss", postDismissWhatsAppReturnNotice);
router.post(
  "/secondary/acknowledge-primary-outward/:batchId/:primaryOutwardId",
  acknowledgePrimaryOutwardForSecondary
);
router.post(
  "/secondary/primary-outward/:batchId/:primaryOutwardId/mortality",
  recordSecondaryPrimaryOutwardMortality
);
router.post(
  "/secondary/primary-outward/:batchId/:primaryOutwardId/sowing-complete",
  markSecondaryPrimaryOutwardSowingComplete
);
router.post(
  "/secondary/secondary-inward-to-outward/:batchId",
  secondaryInwardToSecondaryOutward
);
router.get("/secondary/vehicle-dispatches", getSecondaryVehicleDispatches);
router.get("/secondary/dispatch-day-summary", getDispatchDaySummary);
router.get(
  "/secondary/vehicle-dispatch/:dispatchId/allocation-suggestions",
  requireOwnAssignedDispatch,
  getVehicleDispatchAllocationSuggestions
);
router.get(
  "/secondary/vehicle-dispatch/:dispatchId/sow-ready-entries",
  requireOwnAssignedDispatch,
  getSowReadyEntries
);
router.get("/secondary/sow-ready-entries", getSowReadyEntries);
router.get(
  "/secondary/vehicle-dispatch/:dispatchId/sow-batch-options",
  requireOwnAssignedDispatch,
  getSowBatchOptions
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/sow-load-preview",
  requireOwnAssignedDispatch,
  postSowLoadPreview
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/load-preview",
  requireOwnAssignedDispatch,
  previewSecondaryVehicleLoadHandler
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/load",
  requireOwnAssignedDispatch,
  optionalVehicleLoadPhotosUpload,
  postSecondaryVehicleLoad
);
router.get(
  "/secondary/vehicle-dispatch/:dispatchId/loaded-lines",
  requireOwnAssignedDispatch,
  getSecondaryVehicleLoadedLines
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/load-photos",
  requireOwnAssignedDispatch,
  vehicleLoadPhotosUpload.array("photos", 10),
  postVehicleLoadPhotos
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/shoot-dispatch-whatsapp",
  requireOwnAssignedDispatch,
  postShootDispatchWhatsApp
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/unload",
  requireOwnAssignedDispatch,
  postSecondaryVehicleUnload
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/return",
  requireOwnAssignedDispatch,
  postSecondaryVehicleReturn
);
router.post(
  "/secondary/vehicle-dispatch/:dispatchId/assign",
  postAssignVehicleDispatch
);
router.get("/secondary/dispatch-stock-lines", getDispatchStockLines);
router.get("/secondary/polyhouse-stock", getSecondaryPolyhouseStock);
router.get("/secondary/stock-summary", getSecondaryStockSummary);
router.get("/secondary/stock-notes", getSecondaryStockNotes);
router.get(
  "/secondary/farmer-dispatch/pickup-batch-suggestions",
  getFarmerDispatchPickupBatchSuggestions
);
router.get(
  "/secondary/:batchId/orders-ready-for-dispatch",
  getSecondaryOrdersReadyForDispatch
);
router.patch(
  "/secondary/:batchId/secondary-inward/:secondaryInwardId/readiness-bypass",
  patchSecondaryInwardReadinessBypass
);
router.post(
  "/secondary/:batchId/secondary-inward/:secondaryInwardId/destroy",
  postSecondaryInwardDestroy
);
router.post("/secondary/:batchId/destroy-remaining", postSecondaryDestroyRemaining);
router.get("/transfers/:batchId", getTransferHistory);
router.get("/activity/:batchId", getShedActivityByBatch);
router.get(
  "/secondary-inward/:batchId/:secondaryInwardId/activity",
  getSecondaryInwardActivity
);

router.get("/primary-inwards", getPrimaryInwards);
router.get("/primary-inward-lines", getPrimaryInwardLinesPaginated);
router.get("/primary-outwards", getPrimaryOutwards);
router.get("/secondary-inwards", getSecondaryInwards);
router.get("/secondary-outwards", getSecondaryOutwards);

// GET routes for individual entries
router.get("/primary-inward/:batchId/:primaryInwardId", getPrimaryInwardById);
router.get("/primary-outward/:batchId/:primaryOutwardId", getPrimaryOutwardById);
router.get("/secondary-inward/:batchId/:secondaryInwardId", getSecondaryInwardById);
router.get("/secondary-outward/:batchId/:secondaryOutwardId", getSecondaryOutwardById);
export default router;
