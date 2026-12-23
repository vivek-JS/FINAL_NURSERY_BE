import express from "express";
import {
  createSowing,
  createMultipleSowings,
  getSowings,
  getSowingById,
  updateOfficeSowed,
  updatePrimarySowed,
  updateHarvest,
  getPendingReminders,
  getSowingStats,
  getSowingInsights,
  deleteSowing,
  deleteAllSowings,
  updateSowing,
  getSlotPlantReadyDays,
  getSowingAlerts,
  getSowingAlertsByStart,
  getTodaySowingSummary,
  getPlantReminders,
  getPlantAlerts,
  getPlantAvailability,
  getAllPlantsAvailability,
  getPlantsGapSummary,
  getSlotOrdersSummary,
  getTodaySowingData,
  getAllPlantsTodaySowingCards,
  getEasy30DaySowingCards,
  bulkUpdatePlantReadyDaysForFutureSlots,
  getSowingInsightsRecords,
} from "../controllers/sowing.controller.js";
import {
  createSowingRequest,
  getAllSowingRequests,
  getPendingSowingRequests,
  getSowingRequestById,
  updateSowingRequest,
  issueStockFromRequest,
  rejectSowingRequest,
  cancelSowingRequest,
  cancelAllSowingRequests,
  checkRequestExists,
} from "../controllers/sowingRequest.controller.js";
import { sendSowingRemindersWhatsApp } from "../controllers/sowingWhatsApp.controller.js";
import {
  getWhatsAppPendingSowings,
  approveWhatsAppPendingSowing,
  rejectWhatsAppPendingSowing,
  sendSowPlanWhatsApp,
  parseSowingMessageToPending,
  sendPendingSowingFollowupWhatsApp,
} from "../controllers/whatsappSowingPending.controller.js";
import {
  createExcessiveSowingRequest,
  getAvailablePlantsForExcessiveSowing,
  checkExcessiveSowingCard,
  getAllExcessiveSowingSlots,
  getDiagnosticInfo,
  fixExcessiveSowingData,
  checkInventoryStock,
  addTestInventoryStock,
  analyzeInventoryPurpose,
} from "../controllers/excessiveSowing.controller.js";
import {
  markRequestAsIssued,
  updateSowingProgress,
  getSowingRequestStatus,
  getActiveSowingRequests,
  recalculateSowingRemaining,
  cancelSowingRequest as cancelSowingAndRevertStock,
} from "../controllers/sowingRequestProgress.controller.js";
import {
  createRaisingIntake,
  updateRaisingIntake,
  getAvailableRaisingIntakes,
  getRaisingIntakeById,
  getRaisingIntakeByOrder,
  getPendingRaisingOrders,
  useCompanySeedForOrders,
  raisingUpload,
} from "../controllers/raisingSeed.controller.js";
import {
  getTodaySowingCardsLite,
  getOrderWiseSowing,
} from "../controllers/sowingCardsLite.controller.js";
import { getUnsownSowBoard } from "../controllers/unsownSowBoard.controller.js";
import { getSowingEntriesCollection } from "../modules/sowingEntries/listSowingEntries.controller.js";
import { getSowingEntryById } from "../modules/sowingEntries/getSowingEntry.controller.js";
import { postSowingEntryIrrelevant } from "../modules/sowingEntries/setSowingEntryIrrelevant.controller.js";
import {
  getLeftoverSowing,
  postMarkSellable,
  postTransferRemaining,
} from "../modules/sowingEntries/leftoverSowing.controller.js";
import {
  postCloseSowingStock,
  postFinishSowingAfterLoad,
} from "../modules/sowingEntries/closeSowingStock.controller.js";
import { postMixSowingRemainder } from "../modules/sowingEntries/mixRemainder.controller.js";
import {
  getCollectionExcess,
  getSowingEntriesForOrder,
} from "../modules/sowingEntries/collectionExcess.controller.js";
import { getEntriesBoardExcess } from "../modules/sowingEntries/boardExcess.controller.js";
import {
  optionalCompleteSowUpload,
  completeSowingRequest,
  editSowEntry,
  getIssuedSowingQueue,
  getSowingCompletions,
  getSowingDaySummary,
  getSowSlotPreview,
} from "../controllers/sowingRequestComplete.controller.js";
import { getDeliveryVsReadyAnalytics } from "../controllers/deliveryVsReady.controller.js";
import {
  listDirectSowOrders,
  submitDirectSow,
  submitReadyPlantsSow,
  submitReadyPlantsReceive,
  submitReadyPlantsReceiveComplete,
} from "../controllers/adminDirectSow.controller.js";
import { submitKombExcess } from "../controllers/kombExcess.controller.js";
import {
  getOrderSlotExcess,
  completeOrderFromSlotExcess,
} from "../controllers/orderSowFromExcess.controller.js";
import {
  getSlotCoverableOrders,
  allocateSlotToOrders,
} from "../controllers/slotExcessAllocation.controller.js";
import {
  getSlotTransferTargets,
  transferSlotToSlot,
} from "../controllers/slotTransfer.controller.js";
import {
  getCapacityBoard,
  getCapacitySlotDetail,
  getCapacityShedStock,
  getSmartShedCapacity,
} from "../controllers/capacitySheet.controller.js";
import { getSafeZone, getSafeZoneOrders, getVirtualCover } from "../controllers/safeZone.controller.js";
import { askCapacityAnalyst } from "../controllers/capacityAsk.controller.js";
import {
  getDispatchActualStock,
  getDispatchLagwadBoard,
  getDispatchLagwadCrops,
  getDispatchSchedule,
  getDispatchSlotLines,
} from "../controllers/dispatchLagwad.controller.js";
import { askDispatchAnalyst } from "../controllers/dispatchAsk.controller.js";
import { postDestroySowBatch } from "../controllers/sowBatchDestroy.controller.js";
import { postSowBatchIrrelevant } from "../controllers/sowBatchIrrelevant.controller.js";
import {
  postReleaseBatchMortality,
  postMoveExcessToMortality,
} from "../controllers/sowBatchMortalityRelease.controller.js";
import {
  getExcessBatches,
  coverOrderFromExcessBatches,
} from "../controllers/orderExcessBatchCover.controller.js";
import { postCoverFromEntries } from "../modules/sowingEntries/coverFromEntries.controller.js";
import {
  getMortalityCover,
  postCoverFromMortality,
} from "../modules/sowingEntries/coverFromMortality.controller.js";
import {
  getSowBatchStock,
  getSowBatchStockById,
  getSowBatchStockIntel,
} from "../controllers/sowBatchStock.controller.js";

const router = express.Router();

// Sowing CRUD routes
router.post("/", createSowing); // Create new sowing record
router.post("/multiple", createMultipleSowings); // Create multiple sowing records
router.get("/", getSowings); // Get all sowings with filters
router.get("/stats", getSowingStats); // Get sowing statistics
router.get("/insights", (req, res) => {
  console.log("Insights route called");
  getSowingInsights(req, res);
}); // Get comprehensive sowing insights for CEO dashboard
// NEW APIs with plant selection (mandatory)
router.get("/plant-reminders", getPlantReminders); // Get plant reminders (plantId required, subtype-wise)
router.get("/plant-alerts", getPlantAlerts); // Get plant alerts (plantId required, subtype-wise)
router.get("/plant-availability", getPlantAvailability); // Get plant availability (plantId required, shows only available slots)
router.get("/all-plants-availability", getAllPlantsAvailability); // Get all plants availability (date range mandatory, shows all plants with all subtypes)
router.get("/plants-gap-summary", getPlantsGapSummary); // Get all plants with subtype-wise totalBookingGap summary
router.get("/capacity-sheet/slot/:slotId", getCapacitySlotDetail);
router.get("/capacity-sheet/shed-stock", getCapacityShedStock);
router.get("/capacity-sheet/smart-shed", getSmartShedCapacity);
router.get("/capacity-sheet/board", getCapacityBoard);
router.get("/capacity-sheet/virtual-cover", getVirtualCover);
router.get("/capacity-sheet/safe-zone/orders", getSafeZoneOrders);
router.get("/capacity-sheet/safe-zone", getSafeZone);
router.get("/dispatch-schedule", getDispatchSchedule); // Desktop: banana, papaya, watermelon by day windows
router.get("/dispatch-lagwad/actual-stock", getDispatchActualStock); // Ram Live: count-day stock + lagwad − actual dispatch
router.get("/dispatch-lagwad/crops", getDispatchLagwadCrops); // Ram Live: crop/variety picker for dispatch tab
router.get("/dispatch-lagwad/slot", getDispatchSlotLines); // Ram Live: orders and age-wise lagwad for one can-sell card
router.get("/dispatch-lagwad", getDispatchLagwadBoard); // Ram Live: dispatch due vs lagwad by day windows
router.post("/dispatch-lagwad/ask", askDispatchAnalyst); // Ram Live: booking insights; AI text includes the same span before and after
router.post("/capacity-ask", askCapacityAnalyst);
router.post("/sow-batch/destroy", postDestroySowBatch); // Destroy sown plants of a slot sowing batch
router.post("/sow-batch/irrelevant", postSowBatchIrrelevant); // Super admin: exclude batch excess from stock
router.post("/sow-batch/mortality-to-excess", postReleaseBatchMortality); // Super admin: move mortality hold-back into excess
router.post("/sow-batch/excess-to-mortality", postMoveExcessToMortality); // Super admin: move excess into mortality
router.get("/sow-batch-stock", getSowBatchStock); // SowingAllowed batch stock table
router.get("/sow-batch-stock/intel", getSowBatchStockIntel); // Delivery range vs sowed/excess
router.get("/sow-batch-stock/:batchId", getSowBatchStockById); // Batch stock-change timeline
router.get("/slot-orders/:slotId", getSlotOrdersSummary); // Get orders summary for a specific slot
router.get("/today-sowing-data", getTodaySowingData); // Get today's sowing data for all plants (due and current day)
router.get("/today-sowing-cards", getAllPlantsTodaySowingCards); // Get all plants subtype cards for today and overdue (flat structure, no accordion)
router.get("/today-sowing-cards-lite", getTodaySowingCardsLite); // Lean cards + order seed summary (fast UI)
router.get("/order-wise", getOrderWiseSowing); // Order-wise rows for Request Packets drawer
router.get("/unsown-sow-board", getUnsownSowBoard); // Not-sown and partial orders for the gap page
router.get("/completions", getSowingCompletions); // Completed sow history (paginated + order search)
router.get("/entries", getSowingEntriesCollection); // Compare list from sowingentries; does not replace /completions
router.get("/entries/excess", getCollectionExcess); // Excess window from sowingentries; does not replace /excess-batches
router.get("/entries/board-excess", getEntriesBoardExcess); // Capacity-tab compare; does not replace /capacity-sheet/board
router.get("/entries/for-order", getSowingEntriesForOrder); // Entries that list this order
router.get("/entries/:id", getSowingEntryById); // One entry + orders linked on that document
router.post("/entries/:id/irrelevant", postSowingEntryIrrelevant); // Super admin: mark this sowing entry old
router.post("/entries/:id/close-stock", postCloseSowingStock); // Shed: count plants left, or mark old
router.post("/entries/:id/finish-after-load", postFinishSowingAfterLoad); // Shed load: extra sowing finished, store leftover
router.post("/entries/:id/mix-remainder", postMixSowingRemainder); // Shed: pour a small remainder into the mix batch
router.get("/entries/:id/leftover", getLeftoverSowing); // Remaining, next sowing, and destroy batch
router.post("/entries/:id/transfer-remaining", postTransferRemaining); // Move leftover onto the next sowing as excess
router.post("/entries/:id/mark-sellable", postMarkSellable); // Stamp leftover as bookable excess here
router.get("/day-summary", getSowingDaySummary); // Sow entries for one day (WhatsApp day slip)
router.get("/analytics/delivery-vs-ready", getDeliveryVsReadyAnalytics); // Delivery vs ready/available chart
router.get("/admin-direct-sow/orders", listDirectSowOrders); // Office/Super Admin: orders by delivery date
router.post("/admin-direct-sow", submitDirectSow); // Office/Super Admin: sow entry bypassing packet issue
router.post("/komb-excess", submitKombExcess); // Shed + office: komb count or leftover plants
router.post("/ready-plants-sow", submitReadyPlantsSow); // Ready plants → sowing entry (+ pendingReceive)
router.post("/ready-plants-receive", submitReadyPlantsReceive); // Truck: add qty on a pending sowing
router.post("/ready-plants-receive-complete", submitReadyPlantsReceiveComplete); // Pending only: open the order size
router.get("/order/:orderId/slot-excess", getOrderSlotExcess); // Preview saleable excess on delivery slot
router.post("/order/:orderId/complete-from-excess", completeOrderFromSlotExcess); // Mark sow done from slot excess
router.get("/excess-batches", getExcessBatches); // Booking preview: batch excess within delivery ±5d
router.post("/order/:orderId/cover-from-batches", coverOrderFromExcessBatches); // Cover order from picked batches
router.post("/order/:orderId/cover-from-entries", postCoverFromEntries); // Cover order from sowing entries
router.get("/order/:orderId/mortality-cover", getMortalityCover); // Partial order: mortality on the sowing that holds it
router.post("/order/:orderId/cover-from-mortality", postCoverFromMortality); // Finish a partial from that mortality
router.get("/slot/:slotId/coverable-orders", getSlotCoverableOrders); // Slot-first: pending orders for surplus slot
router.post("/slot/:slotId/allocate-to-orders", allocateSlotToOrders); // Bulk allocate excess → orders
router.get("/slot/:slotId/transfer-targets", getSlotTransferTargets); // Slot-to-slot transfer targets
router.post("/slot/:fromSlotId/transfer-to-slot", transferSlotToSlot); // Move available plants between slots
router.get("/easy-30-days", getEasy30DaySowingCards); // Easy sowing cards for rolling day window
router.post("/easy-30-days/ready-days", bulkUpdatePlantReadyDaysForFutureSlots); // Update plant ready days for future slots only
router.get("/insights/records", getSowingInsightsRecords); // Unified sowing insights records for side drawer feed

// Sowing Request routes
router.post("/request/create", createSowingRequest); // Create sowing request from today's sowing cards
router.get("/request/check", checkRequestExists); // Check if request exists for plant/subtype
router.get("/request/all", getAllSowingRequests); // Get all sowing requests (with optional status filter)
router.get("/request/pending", getPendingSowingRequests); // Get all pending sowing requests
router.get("/request/active", getActiveSowingRequests); // Get all active sowing requests (issued/in-progress)
router.get("/request/issued-queue", getIssuedSowingQueue); // Shed-ops: issued not yet completed
router.get("/request/:requestId/slot-preview", getSowSlotPreview); // Preview target slot by sow + ready days
router.get("/request/:id", getSowingRequestById); // Get sowing request by ID
router.get("/request/:requestId/status", getSowingRequestStatus); // Get request status with progress
router.put("/request/:id", updateSowingRequest); // Update sowing request (edit)
router.post("/request/:id/issue", issueStockFromRequest); // Issue stock from sowing request (exact quantity)
router.post(
  "/request/:requestId/complete-sow",
  optionalCompleteSowUpload,
  completeSowingRequest
); // Complete sow: plants + labour + optional photos (JSON or multipart)
router.patch("/request/:requestId/sow-entry", editSowEntry); // Edit sow date/ready days; reslot by ready date
router.put("/request/:requestId/mark-issued", markRequestAsIssued); // Mark request as issued (after inventory outward)
router.put("/request/:requestId/update-progress", updateSowingProgress); // Update sowing progress
router.post("/request/:requestId/recalculate", recalculateSowingRemaining); // Recalculate sowing remaining
router.post("/request/:id/reject", rejectSowingRequest); // Reject sowing request
router.post("/request/:id/cancel", cancelSowingRequest); // Cancel sowing request (old - just marks as cancelled)
router.post("/request/:requestId/cancel-and-revert", cancelSowingAndRevertStock); // Cancel and revert all changes (slots + inventory)
router.post("/request/cancel-all", cancelAllSowingRequests); // Cancel all pending sowing requests (for testing)

// Raising (customer-given) seed intake — Phase 1 until request
router.post(
  "/raising/intake",
  raisingUpload.array("photos", 8),
  createRaisingIntake
);
router.patch(
  "/raising/intake/:id",
  raisingUpload.array("photos", 8),
  updateRaisingIntake
);
router.get("/raising/available", getAvailableRaisingIntakes);
router.get("/raising/pending-orders", getPendingRaisingOrders);
router.patch("/raising/use-company-seed", useCompanySeedForOrders);
router.get("/raising/by-order/:orderId", getRaisingIntakeByOrder);
router.get("/raising/:id", getRaisingIntakeById);

// Excessive Sowing routes
router.post("/excessive/create-request", createExcessiveSowingRequest); // Create excessive sowing request (no orders)
router.get("/excessive/available-plants", getAvailablePlantsForExcessiveSowing); // Get plants available for excessive sowing
router.get("/excessive/check-card/:plantId/:subtypeId", checkExcessiveSowingCard); // Check if excessive sowing card exists
router.get("/excessive/all-slots", getAllExcessiveSowingSlots); // Get all slots with excessive sowing data
router.get("/excessive/diagnostic", getDiagnosticInfo); // Get diagnostic info for troubleshooting
router.post("/excessive/fix-data", fixExcessiveSowingData); // Fix data - enable sowing and set purposes
router.get("/excessive/check-inventory", checkInventoryStock); // Check inventory stock details
router.post("/excessive/add-test-stock", addTestInventoryStock); // Add test inventory stock (for testing)
router.get("/excessive/analyze-purpose/:productId", analyzeInventoryPurpose); // Analyze inventory purpose breakdown

// WhatsApp integration for sowing reminders & pending slip approval
router.post("/whatsapp/reminders", sendSowingRemindersWhatsApp); // Generate and prepare sowing reminders for WhatsApp
router.post("/whatsapp/send-sow-plan", sendSowPlanWhatsApp);
router.post("/whatsapp/pending-followup", sendPendingSowingFollowupWhatsApp);
router.get("/whatsapp-pending", getWhatsAppPendingSowings);
router.post("/whatsapp-pending/parse-message", parseSowingMessageToPending);
router.post("/whatsapp-pending/:id/approve", approveWhatsAppPendingSowing);
router.post("/whatsapp-pending/:id/reject", rejectWhatsAppPendingSowing);

// OLD APIs - DEPRECATED (will be removed in future)
// router.get("/reminders", getPendingReminders); // DEPRECATED - Use /plant-reminders instead
// router.get("/alerts", getSowingAlerts); // DEPRECATED - Use /plant-alerts instead
// router.get("/sowing-alerts", getSowingAlertsByStart); // DEPRECATED - Use /plant-alerts instead
// router.get("/sowing-alerts/today", getTodaySowingSummary); // DEPRECATED
router.get("/slot-ready-days/:slotId", getSlotPlantReadyDays); // Fetch plant ready days for a slot
router.get("/:id", getSowingById); // Get single sowing by ID
router.put("/:id", updateSowing); // Update sowing record
router.delete("/:id", deleteSowing); // Delete sowing record
router.delete("/", deleteAllSowings); // Delete all sowing records

// Sowing update routes
router.post("/:id/office-sowed", updateOfficeSowed); // Update office sowed quantity
router.post("/:id/primary-sowed", updatePrimarySowed); // Update primary sowed quantity
router.post("/:id/harvest", updateHarvest); // Update harvest information

export default router;




