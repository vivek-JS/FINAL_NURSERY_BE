import catchAsync from "../utility/catchAsync.js";
import AppError from "../utility/appError.js";
import { allocateNextOrderId } from "../services/orderIdAllocation.service.js";
import generateResponse from "../utility/responseFormat.js";
import APIFeatures from "../utility/apiFeatures.js";
import mongoose from "mongoose";
import PlantSlot from "../models/slots.model.js";
import DealerWallet from "../models/dealerWallet.js";
import { validateDealerQuota, allocateDealerQuota, restoreDealerQuota } from "./quota.controller.js";
import DealerPlantInventoryLedger from "../models/dealerPlantInventoryLedger.model.js";
import User from "../models/user.model.js";
import Tray from "../models/tray.model.js";
import Farmer from "../models/farmer.model.js";
import {
  sendOrderAcceptedNotification,
  sendOrderRejectedNotification,
  sendOrderDispatchedNotification,
  sendOrderStatusNotification,
} from "../utility/pushNotification.js";
import {
  sendOrderAcceptedWhatsApp,
  sendOrderReadyWhatsApp,
  sendPaymentReminderWhatsApp
} from "../utility/watiMessaging.js";
import {
  ensureFarmerPlantOrderDebit,
  recordFarmerPlantLedgerPaymentTransition,
  syncFarmerPlantLedgerForOrderUpdate,
  archiveFarmerPlantOrderBeforeDelete,
} from "../utils/farmerPlantOrderLedgerHelper.js";
import {
  resolveOrderStatusTokens,
  buildOrderStatusDateMatch,
  parseOrderListDateDdMmYyyy,
} from "../utility/orderListQuery.js";
import escapeRegex from "../utility/escapeRegex.js";
import { appendOrderSearchPipelineStages } from "../utils/orderSearchMatch.util.js";
import {
  appendOrderSlotTrail,
  captureSlotSnapshot,
} from "../utility/orderSlotTrail.js";
import {
  syncDealerLedgerForOrder,
} from "../utils/dealerLedgerHelper.js";
import {
  getLastOutstandingAfterForCustomer,
  resolveFarmerIdentity,
  roundMoney,
} from "../utils/farmerPlantOrderLedgerHelper.js";
import { resolveSlotBufferFields } from "../utility/bufferUtils.js";
import {
  slotWindowToDeliveryUtcRange,
  getBookingSlotDetailsForOrderList,
  orderListBookingSlotStages,
} from "../utility/findDeliverySlot.js";
import { appendFastOrderExportStages } from "../services/orderExportList.service.js";
import {
  applyPaymentTimingToPayment,
  sanitizePaymentArrayForOrder,
} from "../utils/paymentTiming.js";
import { normalizeOrderForLocationFields } from "../utils/orderForNormalize.js";
import { sanitizeVoiceNotes } from "../utils/voiceNotes.js";
import { freightFieldsFromDispatchRow } from "../utils/orderFreight.js";
import {
  parsePlantLineItemsInput,
  normalizePlantLineItemsForCreate,
  applyPlantLineRollupToOrderData,
  enrichPlantLineSnapshots,
  singleLinePlantQtySet,
} from "../utils/plantLineItemsOrder.js";
import { bookingSlotId, sameBookingSlot } from "../utils/bookingSlotId.js";
import {
  isDealerUser,
  lookupCommissionRateForPlantSubtype,
} from "../services/dealerCommission.service.js";
import {
  getOrderUpdateUserContext,
  DISPATCH_MANAGER_ALLOWED_STATUSES,
  resolveUserForOrderUpdatePermissions,
  canApplyRateDirectly,
} from "../utils/orderUpdatePermissions.js";
import { canDispatchBeyondRemaining } from "../utility/dispatchOrderStatus.util.js";
import { SOWING_GAP_PIPELINE_STATUSES } from "../constants/sowingGapOrderStatuses.js";
import {
  buildOrderEditHistoryEntries,
  mergeEditHistoryIntoFilteredBody,
} from "../utils/orderEditHistoryBuilder.js";
import {
  validateOrderForBeneficiaryEdit,
  splitBeneficiaryEditHistoryNote,
} from "../utils/orderForEditValidation.js";
import {
  emitPlantOrderCreatedEvents,
  emitPlantOrderUpdateEvents,
} from "../utils/orderEventDualWrite.js";
import { istTodayBounds } from "../utility/queryDateRange.js";
import {
  assertBookingSlotOpenForNewAllocation,
  loadSlotForOrderUpdate,
} from "../utility/bookingSlotExpiryGuard.js";
import { buildSlotSnapshot } from "../utility/slotTransferTrail.js";

const getSlotAvailableForBooking = (slot) =>
  Math.max(0, resolveSlotBufferFields(slot).availablePlants);

/**
 * Abort only while the session is still in a transaction.
 * Calling abort after commit throws "Cannot call abortTransaction after calling commitTransaction"
 * and hides the real error.
 */
async function closeMongoSession(session, { abort = false } = {}) {
  if (!session) return;
  if (abort && typeof session.inTransaction === "function" && session.inTransaction()) {
    try {
      await session.abortTransaction();
    } catch (err) {
      console.error("Mongo session abort failed:", err?.message || err);
    }
  }
  try {
    await session.endSession();
  } catch (err) {
    console.error("Mongo session end failed:", err?.message || err);
  }
}

const CANCEL_LIKE_ORDER_STATUSES = new Set(["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"]);
function isCancelLikeOrderStatus(status) {
  return CANCEL_LIKE_ORDER_STATUSES.has(String(status || "").toUpperCase());
}
import { createRateChangeRequest } from "./rateChangeRequest.controller.js";
import {
  EXCESS_COVER_WINDOW_DAYS,
  EXCESS_COVER_PAST_DAYS,
  ExcessCoverError,
  coverOrderFromBatches,
  normalizePicks,
  ownSowTolerance,
  releaseOrderOwnSow,
  reverseOrderBatchCover,
  slotStartDateById,
  validateCoverPicks,
} from "../services/orderExcessBatchCover.service.js";
import {
  coverOrderFromEntries,
  validateEntryCoverPicks,
} from "../modules/sowingEntries/coverFromEntries.service.js";
import { normalizeEntryPicks } from "../modules/sowingEntries/coverFromEntriesMath.js";

const DISPATCH_DAY_KEY_TO_OFFSET = {
  TODAY: 0,
  TOMORROW: 1,
  DAY_AFTER: 2,
};

const normalizeToDayStart = (dateObj) => {
  const d = new Date(dateObj);
  d.setHours(0, 0, 0, 0);
  return d;
};

const getDispatchTargetDateFromKey = (dispatchDayKey) => {
  const offset = DISPATCH_DAY_KEY_TO_OFFSET[dispatchDayKey];
  if (offset === undefined) return null;
  const base = normalizeToDayStart(new Date());
  base.setDate(base.getDate() + offset);
  return base;
};

/** Office / super admin: new orders are created as ACCEPTED (instant orders stay DISPATCHED). */
const userCanCreateOrderAsAccepted = (user) => {
  if (!user) return false;
  const jt = String(user.jobTitle || "").toUpperCase().trim();
  const role = String(user.role || "").toUpperCase().trim();
  return (
    jt === "OFFICE_ADMIN" ||
    jt === "SUPERADMIN" ||
    jt === "SUPER_ADMIN" ||
    role === "OFFICE_ADMIN" ||
    role === "SUPERADMIN" ||
    role === "SUPER_ADMIN"
  );
};

const authUserObjectIdForOrderAudit = (user) => {
  if (!user) return null;
  const raw = user._id ?? user.id;
  if (raw == null || raw === "") return null;
  return raw;
};

/**
 * Staff / internal user placing an order on behalf of a farmer (nursery-mgmt, dealer app, etc.).
 * Farmer self-service orders use role FARMER — those must stay false for analytics "mobile" vs "office".
 * Previously only OFFICE_ADMIN was true, so SALES, OFFICE_STAFF, etc. were wrongly stored as false.
 */
const isInternalStaffPlacingOrder = (user) => {
  if (!user) return false;
  const role = String(user.role || "").toUpperCase().trim();
  if (!role) return false;
  return role !== "FARMER";
};
const updateDealerWalletBalance = async (dealerId, amount, description = "Manual wallet adjustment", performedBy = null) => {
  console.log(dealerId);
  const wallet = await DealerWallet.findOne({ dealer: dealerId });
  console.log(wallet);

  if (!wallet) {
    throw new Error("Dealer wallet not found");
  }

  // Convert both values to numbers for safe calculation
  const currentBalance = Number(wallet.availableAmount);
  const updateAmount = Number(amount);

  if (isNaN(currentBalance) || isNaN(updateAmount)) {
    throw new Error("Invalid amount values");
  }

  // Record transaction if amount is not zero
  if (updateAmount !== 0) {
    const transaction = await DealerWallet.addPayment(
      dealerId,
      updateAmount,
      description,
      performedBy || dealerId,
      "MANUAL_ADJUSTMENT",
      null
    );
    console.log("Transaction recorded:", transaction);
  }

  return wallet;
};
// Helper function to update dealer wallet entry
const updateDealerWallet = async (
  dealerId,
  plantType,
  subType,
  quantity,
  session
) => {
  let wallet = await DealerWallet.findOne({ dealer: dealerId }).session(
    session
  );

  if (!wallet) {
    wallet = new DealerWallet({
      dealer: dealerId,
      entries: [],
    });
  }

  const existingEntry = wallet.entries.find(
    (entry) =>
      entry.plantType.equals(plantType) && entry.subType.equals(subType)
  );

  if (existingEntry) {
    existingEntry.bookedQuantity += quantity;
  } else {
    wallet.entries.push({
      plantType,
      subType,
      quantity: 0,
      bookedQuantity: quantity,
      remainingQuantity: 0,
    });
  }

  await wallet.save({ session });
  return wallet;
};
export const updateSlot = async (
  bookingSlot,
  numberOfPlants,
  action = "subtract",
  allowOverflowOrSession = false,
  sessionParam = null
) => {
  // Handle parameter overloading - if 4th param is a session object, treat it as session
  let allowOverflow = false;
  let session = null;
  
  if (allowOverflowOrSession && typeof allowOverflowOrSession === 'object' && allowOverflowOrSession.startTransaction) {
    // 4th parameter is a session object
    session = allowOverflowOrSession;
    allowOverflow = false;
  } else if (typeof allowOverflowOrSession === 'boolean') {
    // 4th parameter is allowOverflow boolean
    allowOverflow = allowOverflowOrSession;
    session = sessionParam;
  }

  // console.log(
  //   `[updateSlot] START - Action: ${action}, Slot: ${bookingSlot}, Plants: ${numberOfPlants}, AllowOverflow: ${allowOverflow}`
  // );

  // Step 1: If subtracting, first check if enough plants are available (unless overflow is allowed OR sowing is allowed)
  if (action === "subtract" && !allowOverflow) {
    console.log("hii")
    const currentSlot = await PlantSlot.findOne(
      { "subtypeSlots.slots._id": bookingSlot },
      { "subtypeSlots.$": 1 }
    ).populate("plantId", "sowingAllowed");

    if (!currentSlot || !currentSlot.subtypeSlots[0]) {
      // console.error("[updateSlot] ERROR: Slot not found");
      throw new Error("Slot not found");
    }

    // Check if sowing is allowed for this plant - if yes, skip availability restrictions
    const isSowingAllowed = currentSlot.plantId?.sowingAllowed || false;
    
    if (!isSowingAllowed) {
      // Only check availability if sowing is NOT allowed
      const targetSlot = currentSlot.subtypeSlots[0].slots.find(
        (slot) => slot._id.toString() === bookingSlot.toString()
      );

      if (!targetSlot) {
        // console.error("[updateSlot] ERROR: Specific slot not found");
        throw new Error("Specific slot not found");
      }

      const availablePlants = getSlotAvailableForBooking(targetSlot);
      
      if (numberOfPlants > availablePlants) {
        const slotDateInfo =
          targetSlot.startDay && targetSlot.endDay
            ? `Slot period: ${targetSlot.startDay} to ${targetSlot.endDay}`
            : targetSlot.month
            ? `Slot month: ${targetSlot.month}`
            : "";
        
        const errorMessage = availablePlants > 0 
          ? `Not enough plants available. Only ${availablePlants} plants available. Please book in other slots. ${slotDateInfo}`
          : `No plants available in this slot. Please book in other slots. ${slotDateInfo}`;
        
        throw new Error(errorMessage);
      }
    } else {
      console.log("[updateSlot] Sowing allowed - skipping availability check");
    }
  }

  // Step 2: Build the update operation based on the action
  const updateOperation = {};
  const additionalUpdates = {};
  
  if (action === "subtract") {
    // FIXED: Don't modify totalPlants when orders are added
    // totalPlants represents capacity and should remain constant
    // totalBookedPlants is calculated dynamically from orders
    
    // If overflow is allowed, check if this will put the slot into overflow state
    if (allowOverflow) {
      const currentSlot = await PlantSlot.findOne(
        { "subtypeSlots.slots._id": bookingSlot },
        { "subtypeSlots.$": 1 }
      );
      
      if (currentSlot && currentSlot.subtypeSlots[0]) {
        const targetSlot = currentSlot.subtypeSlots[0].slots.find(
          (slot) => slot._id.toString() === bookingSlot.toString()
        );
        
        if (targetSlot) {
          const availablePlants = getSlotAvailableForBooking(targetSlot);
          
          // Check if this booking will cause overflow
          if (numberOfPlants > availablePlants) {
            additionalUpdates["subtypeSlots.$[subtypeSlot].slots.$[slot].isOverflow"] = true;
            additionalUpdates["subtypeSlots.$[subtypeSlot].slots.$[slot].overflow"] = true;
            console.warn(`Excel Import: Allowing overflow booking. Slot has ${targetSlot.totalPlants} plants capacity, ${availablePlants} available, booking ${numberOfPlants} plants. Slot period: ${targetSlot.startDay} to ${targetSlot.endDay}`);
          }
        }
      }
    }
  } else if (action === "add") {
    // FIXED: Don't modify totalPlants when orders are cancelled/removed
    // totalPlants represents capacity and should remain constant
    // totalBookedPlants is calculated dynamically from orders
    
    // If overflow is allowed, check if this will bring the slot out of overflow state
    if (allowOverflow) {
      const currentSlot = await PlantSlot.findOne(
        { "subtypeSlots.slots._id": bookingSlot },
        { "subtypeSlots.$": 1 }
      );
      
      if (currentSlot && currentSlot.subtypeSlots[0]) {
        const targetSlot = currentSlot.subtypeSlots[0].slots.find(
          (slot) => slot._id.toString() === bookingSlot.toString()
        );
        
        if (targetSlot) {
          const newAvailablePlants = getSlotAvailableForBooking(targetSlot) + numberOfPlants;
          
          if (newAvailablePlants >= 0 && targetSlot.isOverflow) {
            additionalUpdates["subtypeSlots.$[subtypeSlot].slots.$[slot].isOverflow"] = false;
            additionalUpdates["subtypeSlots.$[subtypeSlot].slots.$[slot].overflow"] = false;
          }
        }
      }
    }
  }

  // Step 3: Perform an atomic update in the database using $inc and $set
  const updateOptions = {
    arrayFilters: [
      { "subtypeSlot.slots._id": bookingSlot }, // Filter for the correct subtypeSlot
      { "slot._id": bookingSlot }, // Filter for the correct slot
    ],
  };

  // Add session to options if provided
  if (session) {
    updateOptions.session = session;
  }

  const updateResult = await PlantSlot.updateOne(
    { "subtypeSlots.slots._id": bookingSlot },
    {
      // FIXED: Don't modify totalPlants - it represents capacity and should remain constant
      // Only update overflow flags if needed
      ...(Object.keys(additionalUpdates).length > 0 && { $set: additionalUpdates })
    },
    updateOptions
  );

  // console.log(`[updateSlot] Update Result: ${JSON.stringify(updateResult)}`);

  // Step 4: Check if the update was successful
  if (updateResult.matchedCount === 0) {
    // console.error("[updateSlot] ERROR: Slot not found or update failed");
    throw new Error("Failed to update the PlantSlot details");
  }

  // console.log("[updateSlot] SUCCESS: Slot updated successfully");
  return updateResult; // Return the update result for reference
};

/**
 * Client sends cavity as either (a) Tray MongoDB _id (AddOrderForm uses value: tray._id) or
 * (b) numeric cavity count (e.g. 8) used by older clients. Old code only did parseInt on strings,
 * which breaks ObjectIds (parseInt("69c8e1ca...", 10) === 69).
 */
const resolveTrayIdFromCavityInput = async (cavity, session) => {
  if (cavity === undefined || cavity === null || cavity === "") {
    return null;
  }

  const str = typeof cavity === "string" ? cavity.trim() : "";

  if (str && /^[a-fA-F0-9]{24}$/.test(str)) {
    const byId = await Tray.findById(str).session(session);
    if (byId) {
      return byId._id;
    }
  }

  const cavityNum =
    typeof cavity === "number" && Number.isFinite(cavity)
      ? cavity
      : str !== ""
        ? parseInt(str, 10)
        : NaN;

  if (!Number.isNaN(cavityNum) && Number.isFinite(cavityNum)) {
    const tray = await Tray.findOne({ cavity: cavityNum }).session(session);
    if (tray) {
      return tray._id;
    }
  }

  return null;
};

// Modified createOne function to handle componyQuota flag
const createOne = (Model, modelName) =>
  catchAsync(async (req, res, next) => {
    if (modelName === "Order") {
      let {
        payment,
        bookingSlot,
        numberOfPlants,
        cavity,
        orderRemarks,
        componyQuota, // Added this field to destructure from request body
        ...orderData
      } = req.body;

      let paymentFromBody = payment;
      if (typeof paymentFromBody === "string") {
        try {
          paymentFromBody = JSON.parse(paymentFromBody);
        } catch (e) {
          paymentFromBody = undefined;
        }
      }
      console.log('📦 Request Body:', req?.body);
      console.log('📊 Order Status from request:', req.body?.orderStatus);
      console.log('📋 OrderData after destructuring:', orderData);

      // Normalize componyQuota to boolean (handle string "true"/"false" from JSON)
      const normalizedComponyQuota = 
        componyQuota === true || componyQuota === "true" || componyQuota === "True"
          ? true
          : componyQuota === false || componyQuota === "false" || componyQuota === "False"
          ? false
          : undefined;
      console.log('🎯 Quota normalization:', { 
        original: componyQuota, 
        type: typeof componyQuota, 
        normalized: normalizedComponyQuota 
      });

      // Parse productOrderSnapshot if sent as JSON string (from FormData)
      if (orderData.productOrderSnapshot && typeof orderData.productOrderSnapshot === 'string') {
        try {
          orderData.productOrderSnapshot = JSON.parse(orderData.productOrderSnapshot);
        } catch (e) {
          delete orderData.productOrderSnapshot;
        }
      }

      // Parse orderFor when multipart sends a single JSON string field (browser FormData)
      if (orderData.orderFor != null && typeof orderData.orderFor === "string") {
        const raw = orderData.orderFor.trim();
        if (raw === "" || raw === "null" || raw === "undefined") {
          delete orderData.orderFor;
        } else {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              orderData.orderFor = parsed;
            } else {
              delete orderData.orderFor;
            }
          } catch (e) {
            delete orderData.orderFor;
          }
        }
      }

      if (orderData.orderFor != null) {
        req.body.orderFor = orderData.orderFor;
      }

      if (orderData.voiceNotes != null) {
        orderData.voiceNotes = sanitizeVoiceNotes(orderData.voiceNotes, req.user, "BOOKING");
      }

      // Parse sowingPlan (seed source / company + raising packets) from FormData JSON
      if (orderData.sowingPlan != null && typeof orderData.sowingPlan === "string") {
        const raw = orderData.sowingPlan.trim();
        if (raw === "" || raw === "null" || raw === "undefined") {
          delete orderData.sowingPlan;
        } else {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              orderData.sowingPlan = parsed;
            } else {
              delete orderData.sowingPlan;
            }
          } catch (e) {
            delete orderData.sowingPlan;
          }
        }
      }

      // Booking-time excess cover choice from the ±5d batch popup
      const sowingCoverDecision = String(orderData.sowingCoverDecision || "")
        .trim()
        .toUpperCase();
      const entryCoverPicks = normalizeEntryPicks(orderData.sowingCoverPicks);
      const slotCoverPicks = normalizePicks(orderData.sowingCoverPicks);
      const coverUsesEntries = entryCoverPicks.length > 0;
      const sowingCoverPicks = coverUsesEntries ? entryCoverPicks : slotCoverPicks;
      const sowingCoverWindowDays = Math.max(
        1,
        Math.floor(Number(orderData.sowingCoverWindowDays) || EXCESS_COVER_WINDOW_DAYS)
      );
      const sowingCoverPastWindowDays = Math.max(
        0,
        Math.floor(Number(orderData.sowingCoverPastWindowDays) || 3)
      );
      const sowingCoverAllSowings = Boolean(orderData.sowingCoverAllSowings);
      const sowingCoverOffered = Math.max(0, Math.floor(Number(orderData.sowingCoverOffered) || 0));
      delete orderData.sowingCoverDecision;
      delete orderData.sowingCoverPicks;
      delete orderData.sowingCoverWindowDays;
      delete orderData.sowingCoverPastWindowDays;
      delete orderData.sowingCoverAllSowings;
      delete orderData.sowingCoverOffered;
      delete orderData.sowingCoverSources;
      delete orderData.sowingCoverReversedAt;

      // Instant multi-plant: parse plantLineItems, roll up root plant/qty/slot from lines
      let multiPlantLines = null;
      const rawPlantLines = parsePlantLineItemsInput(
        orderData.plantLineItems ?? req.body.plantLineItems
      );
      delete orderData.plantLineItems;
      if (rawPlantLines) {
        const normalized = normalizePlantLineItemsForCreate(rawPlantLines);
        if (normalized.error) {
          return res.status(400).json({ message: normalized.error });
        }
        multiPlantLines = normalized.lines;
        applyPlantLineRollupToOrderData(
          orderData,
          normalized.lines,
          normalized.totalPlants
        );
        bookingSlot = multiPlantLines[0].bookingSlot;
        numberOfPlants = normalized.totalPlants;
      }

      const numPlants = Number(numberOfPlants);
      /**
       * Field reassignment orders (refused delivery handed to another farmer) skip
       * all slot booking effects — the slot was already consumed by the original order.
       */
      const skipSlotBooking =
        orderData.isFieldReassignment === true ||
        orderData.isFieldReassignment === "true" ||
        orderData.skipSlotBooking === true ||
        orderData.skipSlotBooking === "true";
      const slotRulePlantId =
        orderData.plantName || multiPlantLines?.[0]?.plantName || null;
      let sowingAllowedOrder = false;
      if (slotRulePlantId && mongoose.isValidObjectId(String(slotRulePlantId))) {
        const slotRulePlant = await mongoose
          .model("PlantCms")
          .findById(slotRulePlantId)
          .select("sowingAllowed")
          .lean();
        sowingAllowedOrder = Boolean(slotRulePlant?.sowingAllowed);
      }
      // Sowing-allowed plants are fulfilled from a sowing batch. A delivery slot is not required.
      if ((!bookingSlot && !sowingAllowedOrder) || !Number.isFinite(numPlants) || numPlants < 0) {
        return res.status(400).json({
          message: "bookingSlot and a valid non-negative numberOfPlants are required",
        });
      }
      if (!orderData.dealerOrder && numPlants <= 0) {
        return res.status(400).json({
          message: "numberOfPlants must be greater than 0 for farmer orders",
        });
      }

      if (sowingCoverDecision === "COVER") {
        const isDealerOrder =
          orderData.dealerOrder === true || orderData.dealerOrder === "true";
        if (multiPlantLines?.length > 1 || isDealerOrder || orderData.productMappingId || skipSlotBooking) {
          return res.status(400).json({
            message: "Excess cover is only for single-plant sowing farmer orders",
            code: "COVER_NOT_ALLOWED",
          });
        }
        const coverPlant = await mongoose
          .model("PlantCms")
          .findById(orderData.plantName)
          .select("sowingAllowed")
          .lean();
        if (!coverPlant?.sowingAllowed) {
          return res.status(400).json({
            message: "Excess cover is only for sowing-allowed plants",
            code: "COVER_NOT_ALLOWED",
          });
        }
        try {
          const coverNeed = numPlants + (Number(orderData.additionalPlants) || 0);
          if (coverUsesEntries) {
            await validateEntryCoverPicks({
              plantId: orderData.plantName,
              subtypeId: orderData.plantSubtype,
              deliveryDate: orderData.deliveryDate,
              need: coverNeed,
              picks: entryCoverPicks,
              windowDays: sowingCoverWindowDays,
              pastWindowDays: sowingCoverPastWindowDays,
              allSowings: sowingCoverAllSowings,
            });
          } else {
            await validateCoverPicks({
              plantId: orderData.plantName,
              subtypeId: orderData.plantSubtype,
              deliveryDate: orderData.deliveryDate,
              need: coverNeed,
              picks: sowingCoverPicks,
            });
          }
        } catch (coverErr) {
          if (coverErr instanceof ExcessCoverError) {
            return res.status(400).json({
              message: `${coverErr.message}. Please re-open the excess popup.`,
              code: coverErr.code,
            });
          }
          throw coverErr;
        }
      } else if (sowingCoverDecision === "SOW" && sowingCoverOffered > 0) {
        const sowRemark = `Excess ${sowingCoverOffered.toLocaleString("en-IN")} within ±5d shown; chose "या order ची पूर्ण sowing करू"`;
        if (Array.isArray(orderRemarks)) orderRemarks = [...orderRemarks, sowRemark];
        else if (typeof orderRemarks === "string" && orderRemarks.trim()) {
          orderRemarks = [orderRemarks, sowRemark];
        } else orderRemarks = [sowRemark];
      }

      // Using session for transaction
      const session = await mongoose.startSession();
      session.startTransaction();
      let orderTxnCommitted = false;
      let createdOrderDoc = null;
      let createdPaymentArray = [];
      let createdWalletTransactions = [];
      const pendingSlotTrails = [];
      let inventoryLedgerRowsForAfter = [];

      try {
        // Check if salesPerson exists and get their details
        const salesPerson = await User.findById(orderData.salesPerson).session(
          session
        );
        if (!salesPerson) {
          await closeMongoSession(session, { abort: true });
          return res.status(400).json({
            message: "Sales person not found",
          });
        }

        const orderId = await allocateNextOrderId(Model, { session });

        const trayId = await resolveTrayIdFromCavityInput(
          multiPlantLines?.[0]?.cavity || cavity,
          session
        );

        /**
         * Book slot/quota for one plant line (farmer / dealer-attributed orders).
         * Used once for legacy single-plant creates, or once per plantLineItems row.
         */
        const bookFarmerLineInventory = async (
          linePlant,
          lineSubtype,
          lineSlot,
          lineQty
        ) => {
          let pendingLedger = null;
          const quotaPatch = {};

          let lineSowingAllowed = sowingAllowedOrder;
          if (linePlant && String(linePlant) !== String(slotRulePlantId)) {
            const linePlantDoc = await mongoose
              .model("PlantCms")
              .findById(linePlant)
              .select("sowingAllowed")
              .session(session)
              .lean();
            lineSowingAllowed = Boolean(linePlantDoc?.sowingAllowed);
          }
          // Expired delivery windows block slot stock only. Sowing-allowed plants skip that.
          if (!skipSlotBooking && lineQty > 0 && lineSlot && !lineSowingAllowed) {
            await assertBookingSlotOpenForNewAllocation(
              lineSlot,
              req.user,
              session
            );
          }
          const dealerSlotFlow =
            salesPerson.jobTitle === "DEALER" ||
            (orderData.dealer && normalizedComponyQuota === false);
          if ((lineSowingAllowed || !lineSlot) && !dealerSlotFlow) {
            return { pendingLedger, quotaPatch };
          }

          if (salesPerson.jobTitle === "DEALER" && normalizedComponyQuota === true) {
            await updateSlot(lineSlot, lineQty, "subtract", session);
          } else if (salesPerson.jobTitle === "DEALER") {
            if (normalizedComponyQuota === false) {
              const quotaValidation = await validateDealerQuota(
                salesPerson._id,
                linePlant,
                lineSubtype,
                lineSlot,
                lineQty
              );
              if (!quotaValidation.isValid) {
                throw new AppError(quotaValidation.message, 400);
              }
              const quotaAllocation = await allocateDealerQuota(
                salesPerson._id,
                linePlant,
                lineSubtype,
                lineSlot,
                lineQty,
                session
              );
              quotaPatch.quotaUsed = quotaAllocation.fromWallet;
              quotaPatch.quotaSource = "dealer";
              quotaPatch.walletEntryId = quotaAllocation.walletEntryId;
              if (quotaAllocation.ledgerParams) {
                pendingLedger = {
                  ...quotaAllocation.ledgerParams,
                  performedBy: req.user?._id || salesPerson._id,
                };
              }
            } else {
              const allocation = await handleQuantityAllocation(
                salesPerson._id,
                linePlant,
                lineSubtype,
                lineSlot,
                lineQty,
                session
              );
              if (allocation.fromSlot > 0) {
                await updateSlot(
                  lineSlot,
                  allocation.fromSlot,
                  "subtract",
                  session
                );
              }
              orderData.dealer = salesPerson._id;
            }
          } else if (orderData.dealer && normalizedComponyQuota === false) {
            const quotaValidation = await validateDealerQuota(
              orderData.dealer,
              linePlant,
              lineSubtype,
              lineSlot,
              lineQty
            );
            if (!quotaValidation.isValid) {
              throw new AppError(quotaValidation.message, 400);
            }
            const quotaAllocation = await allocateDealerQuota(
              orderData.dealer,
              linePlant,
              lineSubtype,
              lineSlot,
              lineQty,
              session
            );
            quotaPatch.quotaUsed = quotaAllocation.fromWallet;
            quotaPatch.quotaSource = "dealer";
            quotaPatch.walletEntryId = quotaAllocation.walletEntryId;
            if (quotaAllocation.ledgerParams) {
              pendingLedger = {
                ...quotaAllocation.ledgerParams,
                performedBy: req.user?._id || orderData.dealer,
              };
            }
            if (quotaAllocation.fromSlot > 0) {
              await updateSlot(
                lineSlot,
                quotaAllocation.fromSlot,
                "subtract",
                session
              );
            }
          } else if (skipSlotBooking) {
            console.log(
              `🌾 Field reassignment order: skipping slot subtract for ${lineQty} plants (slot already consumed by refused order)`
            );
          } else {
            await updateSlot(lineSlot, lineQty, "subtract", session);
          }

          return { pendingLedger, quotaPatch };
        };

        // Case 1: dealer bulk (single plant) — multi-plant not supported on dealerOrder
        let pendingInventoryLedgerEntry = null;
        let pendingInventoryLedgerEntries = [];
        if (orderData.dealerOrder) {
          if (multiPlantLines?.length) {
            await closeMongoSession(session, { abort: true });
            return res.status(400).json({
              message: "plantLineItems is not supported for dealer bulk orders",
            });
          }
          if (numPlants > 0) {
            try {
              await assertBookingSlotOpenForNewAllocation(
                bookingSlot,
                req.user,
                session
              );
              await updateSlot(bookingSlot, numPlants, "subtract", session);
            } catch (slotError) {
              await closeMongoSession(session, { abort: true });
              return res.status(400).json({
                message: slotError.message || "Failed to update slot",
              });
            }

            let wallet = await DealerWallet.findOne({
              dealer: orderData.dealer,
            }).session(session);
            if (!wallet) {
              wallet = new DealerWallet({
                dealer: orderData.dealer,
                entries: [],
              });
            }

            const entry = wallet.entries.find(
              (e) =>
                e.plantType?.equals(orderData.plantName) &&
                e.subType?.equals(orderData.plantSubtype) &&
                e.bookingSlot?.equals(bookingSlot)
            );

            const balanceBefore = entry ? entry.quantity - (entry.bookedQuantity || 0) : 0;
            if (entry) {
              entry.quantity += numPlants;
            } else {
              wallet.entries.push({
                plantType: orderData.plantName,
                subType: orderData.plantSubtype,
                bookingSlot,
                quantity: numPlants,
                bookedQuantity: 0,
                remainingQuantity: numPlants,
              });
            }
            const balanceAfter = balanceBefore + numPlants;

            await wallet.save({ session });

            pendingInventoryLedgerEntry = {
              transactionType: "INVENTORY_ADD",
              dealer: orderData.dealer,
              plantType: orderData.plantName,
              subType: orderData.plantSubtype,
              bookingSlot,
              quantity: numPlants,
              balanceBefore,
              balanceAfter,
              description: `Dealer bulk order: +${numPlants} plants`,
              performedBy: req.user?._id || orderData.dealer,
            };
            pendingInventoryLedgerEntries = [pendingInventoryLedgerEntry];
          }
        } else if (multiPlantLines?.length) {
          // Instant (or farmer) multi-plant: book each line independently
          try {
            await enrichPlantLineSnapshots(multiPlantLines, session);
            for (const line of multiPlantLines) {
              const lineTrayId = line.cavity
                ? await resolveTrayIdFromCavityInput(line.cavity, session)
                : trayId;
              if (lineTrayId) line.cavity = lineTrayId;

              const { pendingLedger, quotaPatch } = await bookFarmerLineInventory(
                line.plantName,
                line.plantSubtype,
                line.bookingSlot,
                line.numberOfPlants
              );
              Object.assign(line, quotaPatch);
              if (pendingLedger) pendingInventoryLedgerEntries.push(pendingLedger);
            }
            const firstDealerQuota = multiPlantLines.find(
              (l) => l.quotaSource === "dealer"
            );
            if (firstDealerQuota) {
              orderData.quotaUsed = firstDealerQuota.quotaUsed;
              orderData.quotaSource = firstDealerQuota.quotaSource;
              orderData.walletEntryId = firstDealerQuota.walletEntryId;
            }
            orderData.plantLineItems = multiPlantLines;
            pendingInventoryLedgerEntry = pendingInventoryLedgerEntries[0] || null;
          } catch (lineBookErr) {
            await closeMongoSession(session, { abort: true });
            const status = lineBookErr.statusCode || 400;
            return res.status(status).json({
              message: lineBookErr.message || "Failed to book plant line items",
            });
          }
        } else {
          try {
            const { pendingLedger, quotaPatch } = await bookFarmerLineInventory(
              orderData.plantName,
              orderData.plantSubtype,
              bookingSlot,
              numPlants
            );
            if (quotaPatch.quotaSource === "dealer") {
              orderData.quotaUsed = quotaPatch.quotaUsed;
              orderData.quotaSource = quotaPatch.quotaSource;
              orderData.walletEntryId = quotaPatch.walletEntryId;
            }
            pendingInventoryLedgerEntry = pendingLedger;
            if (pendingLedger) pendingInventoryLedgerEntries = [pendingLedger];
          } catch (lineBookErr) {
            await closeMongoSession(session, { abort: true });
            const status = lineBookErr.statusCode || 400;
            return res.status(status).json({
              message: lineBookErr.message || "Failed to update slot",
            });
          }
        }

        const isWhatsAppBooking =
          orderData.orderSource === "WHATSAPP" ||
          orderData.bookedViaWhatsApp === true ||
          orderData.bookedViaWhatsApp === "true";

        // A DISPATCHED order must either be attached to a dispatch (vehicle) right away or
        // explicitly declare itself an instant dispatch. Otherwise it becomes an orphan
        // that shows as dispatched with no vehicle behind it.
        if (!isWhatsAppBooking && req.body.orderStatus === "DISPATCHED") {
          const hasDispatch = Boolean(String(req.body.dispatchId || "").trim());
          const isInstantDispatch =
            req.body.instantDispatch === true ||
            String(req.body.instantDispatch || "").toLowerCase() === "true";
          if (!hasDispatch && !isInstantDispatch) {
            throw new AppError(
              "Cannot create a DISPATCHED order without a vehicle. Provide dispatchId to attach it to a dispatch, or set instantDispatch for an instant order.",
              400
            );
          }
        }

        const resolvedOrderStatus = isWhatsAppBooking
          ? "PENDING"
          : req.body.orderStatus === "DISPATCHED"
            ? "DISPATCHED"
            : userCanCreateOrderAsAccepted(req.user)
              ? "ACCEPTED"
              : "PENDING";

        const statusChanges = [];
        if (resolvedOrderStatus === "DISPATCHED") {
          statusChanges.push({
            previousStatus: "PENDING",
            newStatus: "DISPATCHED",
            reason: orderData.statusChangeReason || "Instant order",
            changedBy: req.user ? req.user._id : null,
            notes: orderData.statusChangeNotes || "",
          });
        } else if (resolvedOrderStatus === "ACCEPTED") {
          statusChanges.push({
            previousStatus: "PENDING",
            newStatus: "ACCEPTED",
            reason: orderData.statusChangeReason || "Created as accepted (office/super admin)",
            changedBy: req.user ? req.user._id : null,
            notes: orderData.statusChangeNotes || "",
          });
        }

        // Prepare remarks array if provided
        let processedRemarks = [];
        if (orderRemarks) {
          if (typeof orderRemarks === "string") {
            // If a single string, convert to array
            processedRemarks = [orderRemarks];
          } else if (Array.isArray(orderRemarks)) {
            // If already an array, use as is
            processedRemarks = orderRemarks;
          }
        }

        // Initialize remaining plants
        const remainingPlants = numPlants;

        // Process payment data if provided
        let paymentArray = [];
        if (paymentFromBody && Array.isArray(paymentFromBody) && paymentFromBody.length > 0) {
          const timingContext = {
            dispatchHistory: [],
            statusChanges,
            dispatchTargetDate: orderData.dispatchTargetDate,
          };
          paymentArray = paymentFromBody.map((paymentItem) => {
            const row = {
              paidAmount: Number(paymentItem.paidAmount) || 0,
              paymentStatus: "PENDING", // Always PENDING for new payments
              paymentDate: paymentItem.paymentDate || new Date(),
              bankName: paymentItem.bankName || "",
              transactionId: paymentItem.transactionId || undefined,
              receiptPhoto: paymentItem.receiptPhoto || [],
              modeOfPayment: paymentItem.modeOfPayment || "",
              remark: paymentItem.remark || "",
              isWalletPayment: paymentItem.isWalletPayment || false,
            };
            applyPaymentTimingToPayment(row, timingContext);
            return row;
          });
        }

        // Handle uploaded screenshots with Cloudinary
        let screenshots = [];
        if (req.files && req.files.length > 0) {
          const { uploadMultipleImagesToLocalStorage } = await import('../utils/localStorageUtils.js');
          
          try {
            // Upload all files to local storage
            const uploadResults = await uploadMultipleImagesToLocalStorage(
              req.files.map(file => file.buffer),
              `nursery-orders/order-${orderId}`
            );
            
            // Extract successful uploads
            screenshots = uploadResults
              .filter(result => result.success)
              .map(result => result.url);
              
            console.log('📸 Screenshots uploaded to local storage:', screenshots);
          } catch (error) {
            console.error('Error uploading files to local storage:', error);
            // Continue with order creation even if image upload fails
          }
        }

        // Prepare order document - explicitly preserve orderStatus
        const orderDocument = {
          ...orderData,
          bookingSlot,
          numberOfPlants: numPlants,
          remainingPlants, // Initialize with same as numberOfPlants
          orderId,
          cavity: trayId, // Use the looked up tray ID
          statusChanges, // Include initial status change if applicable
          orderRemarks: processedRemarks, // Include remarks if provided
          returnedPlants: 0, // Initialize with zero returned plants
          returnHistory: [], // Initialize with empty return history
          deliveryChanges: [], // Initialize with empty delivery changes history
          componyQuota: normalizedComponyQuota, // Include the normalized componyQuota flag in the order document
          payment: paymentArray, // Include payment data if provided
          // Persist parsed orderFor from orderData — booking farmer is saved with new Farmer(req.body),
          // which can strip non-schema keys like orderFor from req.body before we build this document.
          orderFor:
            orderData.orderFor &&
            typeof orderData.orderFor === "object" &&
            !Array.isArray(orderData.orderFor)
              ? normalizeOrderForLocationFields(orderData.orderFor)
              : undefined,
          screenshots: screenshots, // Include uploaded screenshots
        };
        
        orderDocument.orderStatus = resolvedOrderStatus;

        // Who placed the order (API user) vs attributed salesPerson — set server-side so clients cannot spoof
        orderDocument.orderSubmittedBy =
          authUserObjectIdForOrderAudit(req.user) ?? null;
        orderDocument.placedByOfficeAdmin = isInternalStaffPlacingOrder(req.user);
        
        // Lock dealer commission rate at order placement so future rate changes do not back-effect
        const salesPersonId = orderDocument.salesPerson || orderData.salesPerson;
        if (salesPersonId) {
          const salesPersonUser = await User.findById(salesPersonId)
            .select("jobTitle role")
            .session(session)
            .lean();
          if (isDealerUser(salesPersonUser)) {
            orderDocument.commissionRatePerPlant = await lookupCommissionRateForPlantSubtype(
              orderDocument.plantName || orderData.plantName,
              orderDocument.plantSubtype || orderData.plantSubtype
            );
          } else {
            delete orderDocument.commissionRatePerPlant;
          }
        } else {
          delete orderDocument.commissionRatePerPlant;
        }

        console.log('🎯 Final order document orderStatus:', orderDocument.orderStatus);
        
        // Create the Order with all new fields
        const order = await Model.create([orderDocument], { session });

        // Inventory ledger is append-only audit. Write it after commit so a
        // duplicate/validation error cannot abort the order transaction.
        const ledgerRows =
          pendingInventoryLedgerEntries.length > 0
            ? pendingInventoryLedgerEntries
            : pendingInventoryLedgerEntry
              ? [pendingInventoryLedgerEntry]
              : [];
        inventoryLedgerRowsForAfter = ledgerRows.map((ledgerRow) => ({
          ...ledgerRow,
          referenceId: order[0]._id,
        }));

        // Check if this is a ready plants order (single-product path; not used with multi-plant lines)
        const isReadyPlantsOrder = !!(orderData.productMappingId && orderData.productName);

        /** Push order id + booking counters onto one booking slot. */
        const applySlotOrderBookingCounters = async (slotId, plantsForSlot) => {
          if (!slotId) return;
          const slotForUpdate = await PlantSlot.findOne(
            { "subtypeSlots.slots._id": slotId },
            { "subtypeSlots.$": 1 }
          )
            .populate("plantId", "sowingAllowed")
            .session(session);

          const isSowingAllowed = slotForUpdate?.plantId?.sowingAllowed || false;
          const beforeSnap = await captureSlotSnapshot(slotId, session);
          const slotUpdateOperation = {
            $push: {
              "subtypeSlots.$[subtypeSlot].slots.$[slot].orders": order[0]._id,
            },
            $inc: {
              "subtypeSlots.$[subtypeSlot].slots.$[slot].totalBookedPlants":
                plantsForSlot,
            },
          };

          if (isReadyPlantsOrder && String(slotId) === String(bookingSlot)) {
            slotUpdateOperation.$inc[
              "subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"
            ] = plantsForSlot;
          } else if (!isSowingAllowed) {
            slotUpdateOperation.$inc[
              "subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"
            ] = -plantsForSlot;
          }

          if (skipSlotBooking) {
            console.log(
              `🌾 Field reassignment order: skipping slot booking counters for slot ${slotId}`
            );
            return;
          }

          const slotUpdateResult = await PlantSlot.updateOne(
            { "subtypeSlots.slots._id": slotId },
            slotUpdateOperation,
            {
              arrayFilters: [
                { "subtypeSlot.slots._id": slotId },
                { "slot._id": slotId },
              ],
              session: session,
            }
          );
          console.log(
            `✅ Slot update result (${slotId}): matched=${slotUpdateResult.matchedCount}, modified=${slotUpdateResult.modifiedCount}`
          );

          if (slotUpdateResult.modifiedCount > 0 && beforeSnap) {
            // Same slot document as the booking update. A failed trail write
            // aborts the whole transaction, so record it after commit.
            pendingSlotTrails.push({
              slotId,
              orderId: order[0]._id,
              quantity: plantsForSlot,
              direction: "book",
              performedBy: req.user?._id,
              isSowingAllowed,
              affectsAvailable: isReadyPlantsOrder || !isSowingAllowed,
              beforeSnap,
            });
          }
        };

        // Update PlantProductMapping and slot productStock if productMappingId is provided
        if (isReadyPlantsOrder) {
          try {
            const PlantProductMapping = (await import('../models/plantProductMapping.model.js')).default;
            const mapping = await PlantProductMapping.findById(orderData.productMappingId).session(session);
            
            if (mapping) {
              // Find the slot document to update productStock
              const slotDoc = await PlantSlot.findOne({
                "subtypeSlots.slots._id": bookingSlot
              }).session(session);
              
              if (slotDoc) {
                for (const subtypeSlot of slotDoc.subtypeSlots || []) {
                  const slot = subtypeSlot.slots.find(s => s._id && s._id.toString() === bookingSlot.toString());
                  if (slot) {
                    // Initialize productStock if it doesn't exist
                    if (!slot.productStock) {
                      slot.productStock = [];
                    }
                    
                    // Find productStock entry by productName or productMappingId
                    let productStock = slot.productStock.find(
                      ps => ps.productName === orderData.productName || 
                            (ps.productMappingId && ps.productMappingId.toString() === orderData.productMappingId.toString())
                    );
                    
                    if (productStock) {
                      // Ready plants are already available, so increment both available and booked
                      productStock.available = (productStock.available || 0) + numPlants;
                      productStock.booked = (productStock.booked || 0) + numPlants;
                      productStock.poQuantity = (productStock.poQuantity || 0) + numPlants;
                      
                      console.log(`✅ Updated productStock for "${orderData.productName}": available +${numPlants}, booked +${numPlants}`);
                    } else {
                      // Create new productStock entry when first order is placed for this slot
                      slot.productStock.push({
                        productName: orderData.productName,
                        available: numPlants, // Ready plants are already available
                        booked: numPlants, // Booked quantity from this order
                        poQuantity: numPlants, // Tracks total allocated to this slot
                        received: true, // Ready plants are already received (from other nursery)
                        startDate: mapping.dateRange.startDate,
                        endDate: mapping.dateRange.endDate,
                        displayTitle: mapping.displayTitle,
                        productMappingId: mapping._id,
                      });
                      
                      console.log(`✅ Created productStock entry for "${orderData.productName}" in slot ${bookingSlot} with available: ${numPlants}, booked: ${numPlants}`);
                    }
                    
                    // Mark as modified and save
                    slotDoc.markModified(`subtypeSlots.${slotDoc.subtypeSlots.indexOf(subtypeSlot)}.slots`);
                    await slotDoc.save({ validateBeforeSave: false, session });
                    break;
                  }
                }
              }
              
              // Increment mapping's allocated quantity (reduces available quantity in mapping)
              mapping.allocatedQuantity = (mapping.allocatedQuantity || 0) + numPlants;
              
              // Store slot reference for dynamic calculation (if slotReferences array doesn't exist, initialize it)
              if (!mapping.slotReferences) {
                mapping.slotReferences = [];
              }
              
              // Check if slot reference already exists
              const slotRefExists = mapping.slotReferences.some(
                ref => ref.slotId && ref.slotId.toString() === bookingSlot.toString()
              );
              
              if (!slotRefExists) {
                mapping.slotReferences.push({
                  slotId: bookingSlot,
                  bookedQuantity: numPlants
                });
              } else {
                // Update existing slot reference
                const slotRef = mapping.slotReferences.find(
                  ref => ref.slotId && ref.slotId.toString() === bookingSlot.toString()
                );
                if (slotRef) {
                  slotRef.bookedQuantity = (slotRef.bookedQuantity || 0) + numPlants;
                }
              }
              
              await mapping.save({ session });
              
              console.log(`📦 Ready Plants Product Order: "${orderData.productName}" (productMappingId: ${orderData.productMappingId})`);
              console.log(`✅ Updated mapping allocatedQuantity: ${mapping.allocatedQuantity} (added ${numPlants})`);
              console.log(`✅ Updated slot productStock: available +${numPlants}, booked +${numPlants}`);
              console.log(`ℹ️  Mapping Available quantity: ${(mapping.totalQuantity || 0) - mapping.allocatedQuantity}`);
            } else {
              console.warn(`⚠️  PlantProductMapping not found for productMappingId: ${orderData.productMappingId}`);
            }
          } catch (productMappingError) {
            console.error('❌ Error updating PlantProductMapping and productStock:', productMappingError);
            // A failed write inside the transaction aborts it. Continuing and
            // then committing surfaces "Cannot call abortTransaction after calling commitTransaction".
            throw productMappingError;
          }
        }

        if (multiPlantLines?.length) {
          for (const line of multiPlantLines) {
            await applySlotOrderBookingCounters(
              line.bookingSlot,
              line.numberOfPlants
            );
          }
        } else {
          await applySlotOrderBookingCounters(bookingSlot, numPlants);
        }

        // Create farmer from orderFor only when name + usable 10-digit mobile (optional book-for flow has no mobile)
        // Use orderData.orderFor (parsed object) — multipart may leave req.body.orderFor as a JSON string.
        const of = orderData.orderFor;
        const ofMobileDigits =
          of?.mobileNumber != null && of.mobileNumber !== ""
            ? String(of.mobileNumber).replace(/\D/g, "")
            : "";
        const hasUsableOrderForMobile = ofMobileDigits.length >= 10;
        const orderForMobileNum = hasUsableOrderForMobile
          ? Number(ofMobileDigits.slice(-10))
          : null;

        console.log("🔍 Checking orderFor data:", {
          hasOrderFor: !!of,
          hasName: of?.name,
          hasUsableOrderForMobile,
          orderForData: of,
        });

        if (of && of.name && hasUsableOrderForMobile && orderForMobileNum != null) {
          try {
            console.log("✅ OrderFor validation passed - Creating farmer from orderFor data:", of);

            let orderForFarmer = await Farmer.findOne({
              mobileNumber: orderForMobileNum,
            });

            console.log("🔍 Existing farmer check result:", orderForFarmer ? "FOUND" : "NOT FOUND");

            if (!orderForFarmer) {
              const addressFallback = (of.address && String(of.address).trim()) || "To be updated";
              const farmerData = {
                name: of.name,
                mobileNumber: orderForMobileNum,
                village: (of.village && String(of.village).trim()) || addressFallback,
                taluka: (of.taluka && String(of.taluka).trim()) || "To be updated",
                district: (of.district && String(of.district).trim()) || "To be updated",
                state: (of.state && String(of.state).trim()) || "To be updated",
                stateName: (of.stateName && String(of.stateName).trim()) || "To be updated",
                talukaName: (of.talukaName && String(of.talukaName).trim()) || "To be updated",
                districtName: (of.districtName && String(of.districtName).trim()) || "To be updated",
              };
              
              console.log("📝 Creating new farmer with data:", farmerData);
              
              // Create the farmer
              const newFarmer = await Farmer.create([farmerData]);
              orderForFarmer = newFarmer[0];
              
              console.log("✅ Successfully created new farmer from orderFor! ID:", orderForFarmer._id, "Name:", orderForFarmer.name);
            } else {
              console.log("ℹ️ Farmer already exists with mobile number:", orderForMobileNum, "- Skipping creation");
            }
          } catch (error) {
            console.error("❌ Error creating farmer from orderFor:", error.message);
            console.error("Full error:", error);
            // Don't fail the order creation if farmer creation fails
          }
        } else {
          console.log("⚠️ OrderFor validation failed - farmer will NOT be created");
        }

        // Update referral with order ID if this farmer was referred
        if (orderData.farmer && req.body.referredBy) {
          try {
            await Farmer.updateOne(
              { 
                _id: req.body.referredBy,
                "referredTo.farmerId": orderData.farmer,
                "referredTo.orderId": null
              },
              {
                $set: { "referredTo.$.orderId": order[0]._id }
              }
            );
          } catch (error) {
            console.error("Error updating referral with order ID:", error);
            // Don't fail the order creation if referral update fails
          }
        }

        // Process wallet transactions for payments if any
        let walletTransactions = [];
        if (paymentArray.length > 0) {
          // Get dealer ID from order
          let dealerId = order[0].dealer;
          
          // If no dealer field, check if salesPerson is a dealer
          if (!dealerId && order[0].salesPerson) {
            try {
              const salesPerson = await User.findById(order[0].salesPerson).session(session);
              if (salesPerson && salesPerson.jobTitle === 'DEALER') {
                dealerId = salesPerson._id;
              }
            } catch (error) {
              console.error("Error fetching sales person:", error);
            }
          }

          if (dealerId) {
            for (const paymentItem of paymentArray) {
              try {
                // Determine transaction type and amount
                let walletAmount = 0;
                let description = "";

                // Wallet impact based on payment type and status
                if (paymentItem.isWalletPayment && (paymentItem.paymentStatus === "PENDING" || paymentItem.paymentStatus === "COLLECTED")) {
                  // Deduct from wallet (negative amount) - when dealer pays from wallet (pending or collected)
                  walletAmount = -paymentItem.paidAmount;
                  description = `Wallet payment ${paymentItem.paymentStatus.toLowerCase()} for Order #${order[0]._id}`;
                }

                // If there's a wallet impact, record the transaction
                if (walletAmount !== 0) {
                  const performedBy = req.user?._id || dealerId;
                  
                  const transaction = await DealerWallet.addPayment(
                    dealerId,
                    walletAmount,
                    description,
                    performedBy,
                    "ORDER_PAYMENT",
                    order[0]._id,
                    session
                  );

                  if (transaction) {
                    walletTransactions.push(transaction);
                  }
                }
              } catch (walletError) {
                console.error("Error processing wallet transaction for payment:", walletError);
                throw walletError;
              }
            }
          }
        }

        createdOrderDoc = order[0];
        createdPaymentArray = paymentArray;
        createdWalletTransactions = walletTransactions;

        await session.commitTransaction();
        orderTxnCommitted = true;
      } catch (error) {
        console.error("Order create failed:", error);
        await closeMongoSession(session, { abort: !orderTxnCommitted });
        return res.status(400).json({
          message: error?.message || "Failed to create order",
          type: error?.name === "AppError" ? error.type : "UNKNOWN_ERROR",
        });
      }

      await closeMongoSession(session, { abort: false });

      let sowingCover = null;
      if (createdOrderDoc && sowingCoverDecision === "COVER") {
        try {
          const coverResult = coverUsesEntries
            ? await coverOrderFromEntries({
                order: createdOrderDoc._id,
                picks: entryCoverPicks,
                userId: req.user?._id,
                windowDays: sowingCoverWindowDays,
                pastWindowDays: sowingCoverPastWindowDays,
                allSowings: sowingCoverAllSowings,
              })
            : await coverOrderFromBatches({
                order: createdOrderDoc._id,
                picks: sowingCoverPicks,
                userId: req.user?._id,
              });
          sowingCover = {
            ok: true,
            message: coverResult.remark,
            sources: coverResult.sources,
            requestNumber: coverResult.requestNumber,
          };
          createdOrderDoc.sowingDone = true;
          createdOrderDoc.sowingDoneAt = new Date();
          createdOrderDoc.sowingCoverSources = coverResult.sources;
        } catch (coverErr) {
          console.error("Order excess cover after create failed:", coverErr?.message || coverErr);
          sowingCover = {
            ok: false,
            code: coverErr?.code || "COVER_FAILED",
            message: `Order booked, but excess cover failed: ${coverErr?.message || "unknown error"}. It will go through sowing.`,
          };
        }
      }

      if (createdOrderDoc) {
        for (const ledgerRow of inventoryLedgerRowsForAfter) {
          try {
            await DealerPlantInventoryLedger.createLedgerEntry(ledgerRow, null);
          } catch (ledgerErr) {
            console.error("DealerPlantInventoryLedger create failed:", ledgerErr);
          }
        }
        for (const trail of pendingSlotTrails) {
          try {
            await appendOrderSlotTrail(trail);
          } catch (trailErr) {
            console.error("Order booked slot trail failed:", trailErr);
          }
        }
        try {
          await ensureFarmerPlantOrderDebit(createdOrderDoc, {
            userId: req.user?._id,
          });
          for (const paymentItem of createdOrderDoc.payment || createdPaymentArray) {
            try {
              await recordFarmerPlantLedgerPaymentTransition(
                createdOrderDoc,
                paymentItem,
                null,
                paymentItem.paymentStatus,
                { userId: req.user?._id }
              );
            } catch (payLedgerErr) {
              console.error(
                "FarmerPlantOrderLedger payment on create:",
                payLedgerErr
              );
            }
          }
        } catch (ledgerErr) {
          console.error("FarmerPlantOrderLedger ORDER debit failed:", ledgerErr);
        }
        try {
          await syncDealerLedgerForOrder(createdOrderDoc, {
            userId: req.user?._id,
          });
        } catch (dealerAuditErr) {
          console.error("Dealer ledger sync on create failed:", dealerAuditErr);
        }

        emitPlantOrderCreatedEvents(createdOrderDoc, {
          userId: req.user?._id,
          actorName: req.user?.name,
        }).catch((e) =>
          console.error("[OrderEvent] create emit failed:", e?.message || e)
        );

        if (createdOrderDoc.orderStatus === "DISPATCHED") {
          (async () => {
            try {
              const { ensureFeedbackCallForOrder } = await import("../services/feedbackCallScheduling.js");
              await ensureFeedbackCallForOrder(createdOrderDoc, { isInstantDispatch: true });
            } catch (e) {
              console.error("voice-feedback ensure (order create):", e?.message || e);
            }
          })();
          try {
            const { isInstantOrderRequest, ensureInstantPickupDispatch } = await import(
              "../services/instantPickupDispatch.service.js"
            );
            if (isInstantOrderRequest(req.body)) {
              await ensureInstantPickupDispatch(createdOrderDoc);
            }
          } catch (e) {
            console.error("instant pickup dispatch (create):", e?.message || e);
          }
        }

        const createdOrderId = createdOrderDoc._id;
        setTimeout(() => {
          (async () => {
            try {
              // Admin "New Order Placed" WhatsApp disabled — keep big-order + farmer WATI only.
              const { evaluateOrderAlertsOnCreate } = await import(
                "../services/whatsappAlertEngine.service.js"
              );
              await evaluateOrderAlertsOnCreate(createdOrderId);
              const { tryAutoSendOrderPlacedWhatsApp } = await import(
                "./order.controller.js"
              );
              await tryAutoSendOrderPlacedWhatsApp(createdOrderId);
            } catch (e) {
              console.error("whatsapp-alert (order create):", e?.message || e);
            }
          })();
        }, 500);
      }

      const response = generateResponse(
        "Success",
        `${modelName} created successfully with ${createdPaymentArray.length} payment(s)`,
        {
          order: createdOrderDoc,
          payments: createdPaymentArray,
          walletTransactions: createdWalletTransactions,
          ...(sowingCover ? { sowingCover } : {}),
        },
        undefined
      );

      return res.status(201).json(response);
    }

    const doc = await Model.create(req.body);
    if (doc.password) doc.password = undefined;

    const response = generateResponse(
      "Success",
      `${modelName} created successfully`,
      doc,
      undefined
    );

    return res.status(201).json(response);
  });
const { isValidObjectId } = mongoose;

/** Same rule as orderDeliveryChallanPdf.service isFinalDcPdf — keep factory off the PDF stack. */
function isFinalOrderDcPdf(url) {
  const value = String(url || "").trim();
  if (!/^https?:\/\//i.test(value)) return false;
  if (/mock-reports\.example\.com|example\.com|YOUR_DOMAIN|localhost|127\.0\.0\.1/i.test(value)) {
    return false;
  }
  return true;
}

const updateOne = (Model, modelName, allowedFields) =>
  catchAsync(async (req, res, next) => {
    const { id } = req.body;

    if (!isValidObjectId(id)) {
      return next(new AppError("Invalid ID format", 400));
    }

    if (modelName !== "Order") {
      const doc = await Model.findByIdAndUpdate(id, req.body, {
        new: true,
        runValidators: true,
      });

      if (!doc) {
        return next(new AppError("No document found with that ID", 404));
      }

      return res
        .status(200)
        .json(
          generateResponse("Success", `${modelName} updated successfully`, doc)
        );
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      // Mutable bag for post-commit event emit (object ref avoids let TDZ on booking-slot updates)
      const orderUpdateEventCtx = { deliveryChange: null };

      const existingDoc = await Model.findById(id)
        .populate("plantName")
        .populate("farmer", "name village taluka")
        .populate("salesPerson")
        .session(session);

      // Find the matching subtype from the populated plantName document
      let plantSubtypeData = null;
      if (existingDoc.plantName && existingDoc.plantSubtype) {
        plantSubtypeData = existingDoc.plantName.subtypes.find(
          (subtype) =>
            subtype._id.toString() === existingDoc.plantSubtype.toString()
        );
      }
      if (!existingDoc) {
        throw new AppError("No document found with that ID", 404);
      }

      const filteredBody = Object.keys(req.body)
        .filter((key) => allowedFields.includes(key))
        .reduce((obj, key) => {
          obj[key] = req.body[key];
          return obj;
        }, {});

      /** Fields requested but not applied (permissions); returned on success for client visibility */
      const rejectedFields = [];

      if (Object.prototype.hasOwnProperty.call(req.body, "officialDeliveryChallanNumber")) {
        rejectedFields.push({
          field: "officialDeliveryChallanNumber",
          reason: "NOT_EDITABLE",
          detail: "Official delivery challan number is system-generated and cannot be set via API.",
          value: req.body.officialDeliveryChallanNumber,
        });
      }

      const terminalOrderMetaLock = new Set([
        "COMPLETED",
        "PARTIALLY_COMPLETED",
        "CANCELLED",
        "REJECTED",
      ]);
      if (terminalOrderMetaLock.has(String(existingDoc.orderStatus || "").toUpperCase())) {
        if (filteredBody.orderFor !== undefined) {
          rejectedFields.push({
            field: "orderFor",
            reason: "ORDER_TERMINAL",
            detail:
              "orderFor cannot be changed after the order is completed, partially completed, cancelled, or rejected.",
          });
          delete filteredBody.orderFor;
        }
        if (filteredBody.expectedNursery !== undefined) {
          rejectedFields.push({
            field: "expectedNursery",
            reason: "ORDER_TERMINAL",
            detail:
              "expectedNursery cannot be changed after the order is completed, partially completed, cancelled, or rejected.",
          });
          delete filteredBody.expectedNursery;
        }
      }

      const orderUpdateHintFields = ["salesPerson", "dealer"];
      for (const k of orderUpdateHintFields) {
        if (
          Object.prototype.hasOwnProperty.call(req.body, k) &&
          req.body[k] !== undefined &&
          !allowedFields.includes(k)
        ) {
          rejectedFields.push({
            field: k,
            reason: "FIELD_NOT_IN_ALLOWLIST",
            detail:
              "This server build does not accept this field on updateOrder; deploy a current API or remove it from the payload.",
            value: req.body[k],
          });
        }
      }

      if (
        filteredBody.orderFor != null &&
        typeof filteredBody.orderFor === "object" &&
        !Array.isArray(filteredBody.orderFor)
      ) {
        filteredBody.orderFor = normalizeOrderForLocationFields(filteredBody.orderFor);
      }

      if (
        existingDoc.isSplit === true &&
        filteredBody.orderFor != null &&
        typeof filteredBody.orderFor === "object" &&
        !Array.isArray(filteredBody.orderFor)
      ) {
        const beneficiaryValidation = validateOrderForBeneficiaryEdit(
          existingDoc.orderFor,
          filteredBody.orderFor
        );
        if (!beneficiaryValidation.ok) {
          throw new AppError(
            beneficiaryValidation.message || "Invalid beneficiary details for split order",
            beneficiaryValidation.noChanges ? 400 : 400
          );
        }
      }

      console.log("=== UPDATE ORDER DEBUG ===");
      console.log("Received body:", req.body);
      console.log("Filtered body:", filteredBody);
      console.log("deliveryDate in request:", req.body.deliveryDate);
      console.log("deliveryDate in filtered body:", filteredBody.deliveryDate);
      console.log("Allowed fields:", allowedFields);

      // Rate/qty/slot/delivery and related fields: office roles + DISPATCH_MANAGER (dispatch UI)
      const {
        userRole,
        isDispatchManagerUser,
        canEditOrderCore,
        canChangeOrderStatusFull,
      } = getOrderUpdateUserContext(resolveUserForOrderUpdatePermissions(req));
      const isSalesUser =
        userRole === "SALES" ||
        req.user?.jobTitle === "SALES" ||
        userRole === "RAM_AGRI_SALES" ||
        req.user?.jobTitle === "RAM_AGRI_SALES";
      const isDealerUser =
        userRole === "DEALER" || req.user?.jobTitle === "DEALER";
      const salesPersonOnOrder =
        existingDoc.salesPerson?._id || existingDoc.salesPerson;
      const dealerIdOnOrder = existingDoc.dealer?._id || existingDoc.dealer;
      const salesOwnsOrder =
        Boolean(isSalesUser && req.user && salesPersonOnOrder) &&
        String(salesPersonOnOrder) === String(req.user._id);
      /** Dealer’s own order: dealer field and/or salesPerson matches logged-in dealer. */
      const dealerOwnsOrder =
        Boolean(isDealerUser && req.user) &&
        ((dealerIdOnOrder &&
          String(dealerIdOnOrder) === String(req.user._id)) ||
          (salesPersonOnOrder &&
            String(salesPersonOnOrder) === String(req.user._id)));
      const orderCoreEditFields = [
        "rate",
        "numberOfPlants",
        "quantity",
        "bookingSlot",
        "deliveryDate",
        "dispatchDayKey",
        "dispatchTargetDate",
        "farmReadyDate",
        "farmReadyDateChangeReason",
        "farmReadyDateChangeNotes",
        "orderPaymentStatus",
        "notes",
      ];
      if (!canEditOrderCore) {
        for (const key of orderCoreEditFields) {
          if (filteredBody[key] === undefined) continue;
          if (
            salesOwnsOrder &&
            (key === "numberOfPlants" || key === "quantity")
          ) {
            continue;
          }
          rejectedFields.push({
            field: key,
            reason: "INSUFFICIENT_PERMISSION",
            detail:
              "Only OFFICE_ADMIN, SUPER_ADMIN, ACCOUNTANT, or DISPATCH_MANAGER can change this field (sales may only change plant quantity on their own orders)",
          });
          delete filteredBody[key];
        }
      }

      // Canonicalize quantity aliases so all downstream logic uses one field.
      if (filteredBody.quantity !== undefined && filteredBody.numberOfPlants === undefined) {
        filteredBody.numberOfPlants = filteredBody.quantity;
      }
      if (filteredBody.quantity !== undefined) {
        delete filteredBody.quantity;
      }

      if (filteredBody.freight !== undefined || filteredBody.freightCharges !== undefined) {
        const freightFields = freightFieldsFromDispatchRow(filteredBody, {
          userId: req.user?._id,
          order: {
            ...((existingDoc.toObject && existingDoc.toObject()) || existingDoc),
            numberOfPlants:
              filteredBody.numberOfPlants !== undefined
                ? filteredBody.numberOfPlants
                : existingDoc.numberOfPlants,
            rate: filteredBody.rate !== undefined ? filteredBody.rate : existingDoc.rate,
          },
        });
        if (freightFields) Object.assign(filteredBody, freightFields);
      }

      // Resolve tray/cavity on update (same as create — accepts tray _id or numeric cavity count).
      if (filteredBody.cavity !== undefined) {
        const resolvedCavity = await resolveTrayIdFromCavityInput(
          filteredBody.cavity,
          session
        );
        if (
          filteredBody.cavity !== null &&
          filteredBody.cavity !== "" &&
          resolvedCavity == null
        ) {
          throw new AppError(
            "Invalid tray/cavity — no matching tray found for the selected value.",
            400
          );
        }
        filteredBody.cavity = resolvedCavity;
      }

      // Plant quantity stays editable through READY_FOR_DISPATCH and DISPATCHED.
      // cavity and salesPerson are NOT gated here — office roles may change them through DISPATCHED.
      const statusesBlockingQuantityEdit = new Set([
        "COMPLETED",
        "CANCELLED",
        "REJECTED",
      ]);
      if (
        filteredBody.numberOfPlants !== undefined &&
        Number(filteredBody.numberOfPlants) !== Number(existingDoc.numberOfPlants) &&
        statusesBlockingQuantityEdit.has(String(existingDoc.orderStatus || ""))
      ) {
        throw new AppError(
          "Plant quantity cannot be changed on completed or cancelled orders.",
          400
        );
      }

      // Handle special fields updates

      // Special handling for orderRemarks - append if it's an array or a string
      if (filteredBody.orderRemarks !== undefined) {
        // If we're adding a single remark (string)
        if (typeof filteredBody.orderRemarks === "string") {
          // Use $push to add to existing array or create new array
          filteredBody.$push = {
            orderRemarks: filteredBody.orderRemarks,
          };
          // Remove the original field to avoid conflict
          delete filteredBody.orderRemarks;
        }
        // If we're replacing the entire array (array), keep as is
      }

      // Special handling for callHistory - append if it's an object
      if (filteredBody.callHistory !== undefined) {
        // If we're adding a single call record (object)
        if (typeof filteredBody.callHistory === "object" && !Array.isArray(filteredBody.callHistory)) {
          // Ensure date is a Date object
          const callHistoryEntry = {
            ...filteredBody.callHistory,
            date: filteredBody.callHistory.date ? new Date(filteredBody.callHistory.date) : new Date(),
          };
          
          // Use $push to add to existing array or create new array
          if (!filteredBody.$push) filteredBody.$push = {};
          filteredBody.$push.callHistory = callHistoryEntry;
          
          console.log("=== CALL HISTORY UPDATE ===");
          console.log("Call history entry:", JSON.stringify(callHistoryEntry, null, 2));
          console.log("$push operation:", JSON.stringify(filteredBody.$push, null, 2));
          
          // Remove the original field to avoid conflict
          delete filteredBody.callHistory;
        }
        // If we're replacing the entire array (array), keep as is
      }

      // Order status: full access for SUPERADMIN / SUPER_ADMIN / OFFICE_ADMIN;
      // DISPATCH_MANAGER may only set workflow statuses (see orderUpdatePermissions.js).
      const isDispatchManager = isDispatchManagerUser;

      if (filteredBody.orderStatus !== undefined) {
        const prevOrderStatus = String(existingDoc.orderStatus || "").toUpperCase();
        const farmReadyOwnerOk =
          (salesOwnsOrder && isSalesUser) || (dealerOwnsOrder && isDealerUser);

        if (filteredBody.orderStatus === "FARM_READY") {
          if (!farmReadyOwnerOk) {
            rejectedFields.push({
              field: "orderStatus",
              reason: "FARM_READY_RESTRICTED",
              detail:
                "Only the sales person or dealer who owns the order can set Ready to farm (Accepted orders only).",
              value: filteredBody.orderStatus,
            });
            delete filteredBody.orderStatus;
          } else if (prevOrderStatus !== "ACCEPTED") {
            throw new AppError(
              "अजून ऑर्डर स्वीकार झालेली नाही।",
              400
            );
          }
          // else: sales/dealer on own order, current status ACCEPTED — allow FARM_READY
        } else if (req.user && canChangeOrderStatusFull) {
          // keep orderStatus (non–farm-ready transitions for office/super admin)
        } else if (
          isDispatchManager &&
          DISPATCH_MANAGER_ALLOWED_STATUSES.has(filteredBody.orderStatus)
        ) {
          // keep orderStatus (dispatch queue)
        } else {
          rejectedFields.push({
            field: "orderStatus",
            reason: isDispatchManager
              ? "DISPATCH_STATUS_NOT_ALLOWED"
              : "INSUFFICIENT_PERMISSION",
            detail: isDispatchManager
              ? `DISPATCH_MANAGER may only set: ${[...DISPATCH_MANAGER_ALLOWED_STATUSES].join(", ")}`
              : "Only SUPER_ADMIN, OFFICE_ADMIN, or ADMIN may change order status",
            value: filteredBody.orderStatus,
          });
          delete filteredBody.orderStatus;
        }
      }

      // Enforce dispatch day and server-side target date mapping for READY_FOR_DISPATCH transitions.
      const isReadyForDispatchTransition =
        filteredBody.orderStatus === "READY_FOR_DISPATCH" &&
        existingDoc.orderStatus !== "READY_FOR_DISPATCH";
      const hasIncomingDispatchDayKey = filteredBody.dispatchDayKey !== undefined;

      if (isReadyForDispatchTransition && !hasIncomingDispatchDayKey) {
        throw new AppError(
          "dispatchDayKey is required when changing status to READY_FOR_DISPATCH",
          400
        );
      }

      if (hasIncomingDispatchDayKey) {
        const normalizedDispatchDayKey = String(filteredBody.dispatchDayKey || "").trim().toUpperCase();
        const mappedDispatchDate = getDispatchTargetDateFromKey(normalizedDispatchDayKey);
        if (!mappedDispatchDate) {
          throw new AppError(
            "Invalid dispatchDayKey. Allowed values: TODAY, TOMORROW, DAY_AFTER",
            400
          );
        }
        filteredBody.dispatchDayKey = normalizedDispatchDayKey;
        // Always derive target date on server to avoid client tampering.
        filteredBody.dispatchTargetDate = mappedDispatchDate;
      } else if (filteredBody.dispatchTargetDate !== undefined) {
        throw new AppError(
          "dispatchTargetDate cannot be set directly. Please send dispatchDayKey instead.",
          400
        );
      }

      // Cross-slot early / overdue dispatch (READY_FOR_DISPATCH outside booking slot window)
      if (modelName === "Order") {
        const {
          applyEarlyDispatch,
          revertEarlyDispatch,
          shouldRevertEarlyDispatch,
        } = await import("../services/earlyDispatch.service.js");

        const prevStatus = existingDoc.orderStatus;
        const nextStatus =
          filteredBody.orderStatus !== undefined
            ? filteredBody.orderStatus
            : prevStatus;
        const dispatchTarget =
          filteredBody.dispatchTargetDate ?? existingDoc.dispatchTargetDate;
        const dispatchDayChanged =
          hasIncomingDispatchDayKey &&
          String(filteredBody.dispatchDayKey || "") !==
            String(existingDoc.dispatchDayKey || "");

        if (
          nextStatus !== prevStatus &&
          shouldRevertEarlyDispatch(prevStatus, nextStatus, existingDoc)
        ) {
          await revertEarlyDispatch({
            order: existingDoc,
            session,
            filteredBody,
            userId: req.user?._id,
          });
        }

        const enteringOrUpdatingReady =
          dispatchTarget &&
          nextStatus === "READY_FOR_DISPATCH" &&
          (prevStatus !== "READY_FOR_DISPATCH" ||
            (prevStatus === "READY_FOR_DISPATCH" && dispatchDayChanged));

        if (enteringOrUpdatingReady) {
          await applyEarlyDispatch({
            order: existingDoc,
            dispatchTargetDate: dispatchTarget,
            session,
            filteredBody,
            userId: req.user?._id,
          });
        }

        const { applyPostDispatchDeliveryDateSync } = await import(
          "../utility/syncDeliveryDateToDispatchDay.js"
        );
        await applyPostDispatchDeliveryDateSync({
          previousOrder: existingDoc,
          nextStatus,
          setFields: filteredBody,
          session,
          userId: req.user?._id,
        });
      }

      // Special handling for statusChanges - update with user info
      if (
        filteredBody.orderStatus &&
        filteredBody.orderStatus !== existingDoc.orderStatus
      ) {
        // Allow direct updating of statusChanges array if provided
        if (!filteredBody.statusChanges) {
          // Create a status change record if none provided
          const statusChange = {
            previousStatus: existingDoc.orderStatus,
            newStatus: filteredBody.orderStatus,
            reason: filteredBody.statusChangeReason || "",
            notes: filteredBody.statusChangeNotes || "",
            changedBy: req.user ? req.user._id : null,
          };

          // Use $push to add to existing array
          if (!filteredBody.$push) filteredBody.$push = {};
          filteredBody.$push.statusChanges = statusChange;

          // Remove temporary fields
          delete filteredBody.statusChangeReason;
          delete filteredBody.statusChangeNotes;
        }

        // Send push notification for order status change
        const newStatus = filteredBody.orderStatus;
        console.log(`📱 Order status changing from ${existingDoc.orderStatus} to ${newStatus}`);
        
        // Determine who to notify based on order type
        let userToNotify = null;
        if (existingDoc.dealer) {
          userToNotify = await User.findById(existingDoc.dealer).session(session);
          console.log(`📱 Dealer order - notify dealer: ${userToNotify?.name}`);
        } else if (existingDoc.salesPerson) {
          userToNotify = await User.findById(existingDoc.salesPerson).session(session);
          console.log(`📱 Farmer order - notify sales person: ${userToNotify?.name}`);
        }

        if (userToNotify && userToNotify.expoPushToken) {
          // Send notification asynchronously (don't wait for it)
          (async () => {
            try {
              const orderId = existingDoc.orderId || existingDoc._id;
              const orderDetails = {
                plantName: existingDoc.plantName?.name || 'plants',
                quantity: existingDoc.numberOfPlants,
              };

              if (newStatus === 'ACCEPTED' || newStatus === 'CONFIRMED') {
                await sendOrderAcceptedNotification(userToNotify.expoPushToken, orderId, orderDetails);
                console.log(`✅ Order accepted notification sent for Order #${orderId}`);
              } else if (isCancelLikeOrderStatus(newStatus)) {
                const reason = filteredBody.statusChangeReason || statusChange.reason || '';
                await sendOrderRejectedNotification(userToNotify.expoPushToken, orderId, reason);
                console.log(`❌ Order rejected notification sent for Order #${orderId}`);
              } else if (newStatus === 'FARM_READY') {
                // Get farmer details for notification
                const farmerDetails = existingDoc.farmer ? await mongoose.model('Farmer').findById(existingDoc.farmer).session(session) : null;
                const farmerName = farmerDetails?.name || 'Unknown Farmer';
                const farmerVillage = farmerDetails?.village || 'Unknown Village';
                
                const message = `Order #${orderId} is ready for dispatch!\nFarmer: ${farmerName}\nVillage: ${farmerVillage}`;
                await sendOrderStatusNotification(userToNotify.expoPushToken, orderId, 'FARM_READY', message);
                console.log(`🌾 Farm ready notification sent for Order #${orderId}`);
              } else if (newStatus === 'DISPATCHED') {
                await sendOrderDispatchedNotification(userToNotify.expoPushToken, orderId, {});
                console.log(`🚚 Order dispatched notification sent for Order #${orderId}`);
              }
            } catch (notificationError) {
              console.error('❌ Error sending order status notification:', notificationError);
            }
          })();
        } else {
          console.log('⚠️ No push token found for user, skipping order status notification');
        }

        // WhatsApp farm-ready (delivery_final_second): manual only from ERP — not on status change.
        if (newStatus === 'FARM_READY') {
          console.log(
            `[order] FARM_READY status set — farm-ready WhatsApp is manual-only (ACCEPTED orders from ERP)`
          );
        }

        if (
          (newStatus === 'CANCELLED' || newStatus === 'TEMPORARY_CANCELLED') &&
          !isCancelLikeOrderStatus(existingDoc.orderStatus)
        ) {
          (async () => {
            try {
              const farmerDetails = existingDoc.farmer
                ? await mongoose.model('Farmer').findById(existingDoc.farmer)
                : null;
              if (!farmerDetails?.mobileNumber) {
                console.log('⚠️ No farmer mobile for cancel WhatsApp');
                return;
              }
              const orderId = existingDoc.orderId || existingDoc._id;
              console.log(`📱 Sending cancel-revive WhatsApp to farmer: ${farmerDetails.name} (${farmerDetails.mobileNumber})`);
              const { sendOrderCancelledWhatsAppForOrder } = await import(
                '../services/whatsappOrderCancelRevive.service.js'
              );
              const result = await sendOrderCancelledWhatsAppForOrder(existingDoc);
              if (result.success) {
                console.log(`✅ Cancel WhatsApp sent for Order #${orderId}`);
              } else if (result.alreadySent) {
                console.log(`ℹ️ Cancel WhatsApp already sent for Order #${orderId}`);
              } else {
                console.log(`⚠️ Cancel WhatsApp failed for Order #${orderId}:`, result.error || result.reason);
              }
            } catch (whatsappError) {
              console.error('❌ Error sending cancel WhatsApp:', whatsappError.message);
            }
          })();
        }
      }

      // Special handling for deliveryChanges - track booking slot changes.
      // A missing stored slot must not throw (sowing orders can have no slot).
      if (
        filteredBody.bookingSlot &&
        !sameBookingSlot(filteredBody.bookingSlot, existingDoc.bookingSlot)
      ) {
        // Get the original and new booking slot details
        const oldSlotDetails = await mongoose
          .model("PlantSlot")
          .findOne(
            { "subtypeSlots.slots._id": existingDoc.bookingSlot },
            { "subtypeSlots.slots.$": 1 }
          )
          .session(session);

        const newSlotDetails = await mongoose
          .model("PlantSlot")
          .findOne(
            { "subtypeSlots.slots._id": filteredBody.bookingSlot },
            { "subtypeSlots.slots.$": 1 }
          )
          .session(session);

        if (oldSlotDetails && newSlotDetails) {
          const oldSlot = oldSlotDetails.subtypeSlots[0].slots[0];
          const newSlot = newSlotDetails.subtypeSlots[0].slots[0];

          const deliveryChange = {
            previousDeliveryDate: {
              startDay: oldSlot.startDay,
              endDay: oldSlot.endDay,
              month: oldSlot.month,
              year: new Date().getFullYear(),
            },
            newDeliveryDate: {
              startDay: newSlot.startDay,
              endDay: newSlot.endDay,
              month: newSlot.month,
              year: new Date().getFullYear(),
            },
            previousSlot: existingDoc.bookingSlot,
            newSlot: filteredBody.bookingSlot,
            reasonForChange:
              filteredBody.deliveryChangeReason ||
              (filteredBody.plantSubtype != null &&
              String(filteredBody.plantSubtype) !==
                String(existingDoc.plantSubtype?._id || existingDoc.plantSubtype || "")
                ? "Plant subtype changed"
                : "Delivery date changed"),
            changedBy: req.user ? req.user._id : null,
          };

          // Use $push to add to existing array
          if (!filteredBody.$push) filteredBody.$push = {};
          filteredBody.$push.deliveryChanges = deliveryChange;
          orderUpdateEventCtx.deliveryChange = deliveryChange;

          // Remove temporary field
          delete filteredBody.deliveryChangeReason;
        }

        const hasExcessCover =
          existingDoc.sowingCoverSources?.length && !existingDoc.sowingCoverReversedAt;
        if (modelName === "Order" && (hasExcessCover || existingDoc.sowingDone)) {
          const newDeliveryForSow =
            filteredBody.deliveryDate ||
            (await slotStartDateById(filteredBody.bookingSlot, session));
          const prevSubtypeId = String(existingDoc.plantSubtype?._id || existingDoc.plantSubtype || "");
          const subtypeChanging =
            canChangeOrderStatusFull &&
            filteredBody.plantSubtype != null &&
            String(filteredBody.plantSubtype) !== prevSubtypeId;
          const tolerance = subtypeChanging
            ? { withinTolerance: false }
            : await ownSowTolerance(existingDoc, newDeliveryForSow, session);
          const keepOwnSowing =
            req.body?.keepOwnSowing === true || req.body?.keepOwnSowing === "true";
          const releaseOwnSowing =
            req.body?.releaseOwnSowing === true || req.body?.releaseOwnSowing === "true";
          if ((keepOwnSowing && !releaseOwnSowing) || (tolerance.withinTolerance && !releaseOwnSowing)) {
            console.log(
              `🌱 Order #${existingDoc.orderId} keeps its sowing (ready ${tolerance.readyDate}, ${tolerance.offsetDays}d)`
            );
          } else if (hasExcessCover) {
            const coverReverse = await reverseOrderBatchCover({
              order: existingDoc,
              userId: req.user?._id,
              session,
            });
            console.log(
              `🔙 Excess cover reversed on delivery change for order #${existingDoc.orderId}: ${coverReverse.plants || 0} plants`
            );
          } else {
            const ownRelease = await releaseOrderOwnSow({
              order: existingDoc,
              userId: req.user?._id,
              session,
            });
            console.log(
              `🔙 Own sowing released on delivery change for order #${existingDoc.orderId}: ${ownRelease.plants || 0} plants`
            );
          }
        }
      }

      // Special handling for farmReadyDate - track farm ready date changes
      if (
        filteredBody.farmReadyDate &&
        (!existingDoc.farmReadyDate || 
         new Date(filteredBody.farmReadyDate).toDateString() !== existingDoc.farmReadyDate.toDateString())
      ) {
        const farmReadyDateChange = {
          previousDate: existingDoc.farmReadyDate || null,
          newDate: new Date(filteredBody.farmReadyDate),
          reason: filteredBody.farmReadyDateChangeReason || "Farm ready date updated",
          changedBy: req.user ? req.user._id : null,
          notes: filteredBody.farmReadyDateChangeNotes || "",
        };

        // Use $push to add to existing array
        if (!filteredBody.$push) filteredBody.$push = {};
        filteredBody.$push.farmReadyDateChanges = farmReadyDateChange;

        // Remove temporary fields
        delete filteredBody.farmReadyDateChangeReason;
        delete filteredBody.farmReadyDateChangeNotes;
      }

      // Track general order field edits (rate, numberOfPlants, deliveryDate)
      const editHistoryEntries = [];

      // Rate change approval gate: roles outside RATE_DIRECT_APPLY_ROLES trigger a pending
      // approval request instead of applying the rate immediately.
      let pendingRateApprovalCreated = false;
      if (
        filteredBody.rate !== undefined &&
        Number(filteredBody.rate) !== Number(existingDoc.rate) &&
        !canApplyRateDirectly(resolveUserForOrderUpdatePermissions(req))
      ) {
        try {
          await createRateChangeRequest({
            orderId: existingDoc._id,
            previousRate: Number(existingDoc.rate),
            requestedRate: Number(filteredBody.rate),
            requestedBy: req.user?._id,
            notes: req.body.rateChangeNotes || "",
            session,
          });
          pendingRateApprovalCreated = true;
        } catch (rateReqErr) {
          console.error("[updateOne] Failed to create rate change request:", rateReqErr?.message || rateReqErr);
          throw new AppError("Failed to submit rate change request. Please try again.", 500);
        }
        // Remove rate from filteredBody so it is NOT applied now
        delete filteredBody.rate;
      }

      // Rate applied directly (no approval needed): track in edit history
      if (filteredBody.rate && filteredBody.rate !== existingDoc.rate) {
        editHistoryEntries.push({
          field: "rate",
          previousValue: existingDoc.rate,
          newValue: filteredBody.rate,
          changedBy: req.user ? req.user._id : null,
          notes: `Rate changed from ₹${existingDoc.rate} to ₹${filteredBody.rate}`,
        });
      }

      // Track quantity changes (numeric compare so "500" vs 500 does not double-log or miss).
      if (filteredBody.numberOfPlants !== undefined) {
        const prevQty = Number(existingDoc.numberOfPlants);
        const nextQty = Number(filteredBody.numberOfPlants);
        if (Number.isFinite(nextQty) && nextQty !== prevQty) {
          editHistoryEntries.push({
            field: "numberOfPlants",
            previousValue: prevQty,
            newValue: nextQty,
            changedBy: req.user ? req.user._id : null,
            notes: `Quantity changed from ${prevQty} to ${nextQty} plants`,
          });
        }
      }

      // Track deliveryDate changes (specific delivery date)
      if (filteredBody.deliveryDate !== undefined) {
        const oldDate = existingDoc.deliveryDate ? new Date(existingDoc.deliveryDate) : null;
        const newDate = filteredBody.deliveryDate
          ? new Date(filteredBody.deliveryDate)
          : null;

        if (
          (oldDate && newDate && oldDate.toISOString() !== newDate.toISOString()) ||
          Boolean(oldDate) !== Boolean(newDate)
        ) {
          editHistoryEntries.push({
            field: "deliveryDate",
            previousValue: oldDate,
            newValue: newDate,
            changedBy: req.user ? req.user._id : null,
            notes: `Delivery date changed from ${oldDate ? oldDate.toLocaleDateString('en-IN') : 'Not set'} to ${newDate ? newDate.toLocaleDateString('en-IN') : 'Not set'}`,
          });
        }
      }

      // Reassign sales person: SUPER_ADMIN / OFFICE_ADMIN only (same gate as full status changes)
      if (filteredBody.salesPerson !== undefined) {
        if (!canChangeOrderStatusFull) {
          rejectedFields.push({
            field: "salesPerson",
            reason: "INSUFFICIENT_PERMISSION",
            detail: "Only SUPER_ADMIN or OFFICE_ADMIN may change sales person",
            value: filteredBody.salesPerson,
          });
          delete filteredBody.salesPerson;
        } else {
          const newSpId = filteredBody.salesPerson;
          const oldSpId = existingDoc.salesPerson?._id || existingDoc.salesPerson;
          if (!newSpId || String(newSpId) === String(oldSpId || "")) {
            delete filteredBody.salesPerson;
          } else if (!mongoose.isValidObjectId(newSpId)) {
            rejectedFields.push({
              field: "salesPerson",
              reason: "INVALID_ID",
              detail: "Invalid sales person id",
              value: filteredBody.salesPerson,
            });
            delete filteredBody.salesPerson;
          } else {
            const newUser = await User.findById(newSpId).session(session);
            if (!newUser) {
              rejectedFields.push({
                field: "salesPerson",
                reason: "USER_NOT_FOUND",
                detail: "Sales person user not found",
                value: filteredBody.salesPerson,
              });
              delete filteredBody.salesPerson;
            } else {
              const oldName = existingDoc.salesPerson?.name || String(oldSpId);
              const newName = newUser.name || String(newSpId);
              editHistoryEntries.push({
                field: "salesPerson",
                previousValue: oldSpId || null,
                newValue: newSpId,
                changedBy: req.user ? req.user._id : null,
                notes: `Sales person changed from ${oldName} to ${newName}`,
              });
              if (!existingDoc.dealerOrder) {
                if (newUser.jobTitle === "DEALER") {
                  filteredBody.dealer = newSpId;
                } else if (
                  existingDoc.salesPerson?.jobTitle === "DEALER" &&
                  existingDoc.dealer &&
                  String(existingDoc.dealer) === String(oldSpId)
                ) {
                  filteredBody.dealer = null;
                }
              }
            }
          }
        }
      }

      // Plant subtype: SUPER_ADMIN / OFFICE_ADMIN only; changing subtype requires a new booking slot
      if (filteredBody.plantSubtype !== undefined) {
        if (!canChangeOrderStatusFull) {
          rejectedFields.push({
            field: "plantSubtype",
            reason: "INSUFFICIENT_PERMISSION",
            detail:
              "Only SUPER_ADMIN or OFFICE_ADMIN may change plant subtype",
            value: filteredBody.plantSubtype,
          });
          delete filteredBody.plantSubtype;
        } else {
          const newStRaw = filteredBody.plantSubtype;
          if (!mongoose.isValidObjectId(newStRaw)) {
            rejectedFields.push({
              field: "plantSubtype",
              reason: "INVALID_ID",
              detail: "Invalid plant subtype id",
              value: newStRaw,
            });
            delete filteredBody.plantSubtype;
          } else {
            const newStId = new mongoose.Types.ObjectId(newStRaw);
            const prevSt = existingDoc.plantSubtype;
            if (String(newStId) === String(prevSt)) {
              delete filteredBody.plantSubtype;
            } else {
              const plantDoc = existingDoc.plantName;
              const okSubtype = plantDoc?.subtypes?.some(
                (s) => String(s._id) === String(newStId)
              );
              if (!okSubtype) {
                throw new AppError(
                  "Plant subtype does not belong to this plant",
                  400
                );
              }
              if (
                !filteredBody.bookingSlot ||
                String(filteredBody.bookingSlot) ===
                  String(existingDoc.bookingSlot)
              ) {
                throw new AppError(
                  "When changing plant subtype, select a new delivery slot (bookingSlot) for the new subtype.",
                  400
                );
              }
              filteredBody.plantSubtype = newStId;
              const prevName =
                plantSubtypeData?.name ||
                existingDoc.plantName?.subtypes?.find(
                  (s) => String(s._id) === String(prevSt)
                )?.name ||
                String(prevSt);
              const nextName =
                plantDoc.subtypes.find((s) => String(s._id) === String(newStId))
                  ?.name || String(newStId);
              editHistoryEntries.push({
                field: "plantSubtype",
                previousValue: prevSt,
                newValue: newStId,
                changedBy: req.user ? req.user._id : null,
                notes: `Plant subtype changed from ${prevName} to ${nextName}`,
              });
            }
          }
        }
      }

      // Optional manual DC label (`deliveryChallanInvoiceNumber`). May coexist with system
      // `officialDeliveryChallanNumber`; challan display order is official → manual → history leg.
      if (filteredBody.deliveryChallanInvoiceNumber !== undefined) {
        if (!canEditOrderCore) {
          rejectedFields.push({
            field: "deliveryChallanInvoiceNumber",
            reason: "INSUFFICIENT_PERMISSION",
            detail:
              "Only OFFICE_ADMIN, SUPER_ADMIN, ACCOUNTANT, or DISPATCH_MANAGER may change the DC invoice label.",
            value: filteredBody.deliveryChallanInvoiceNumber,
          });
          delete filteredBody.deliveryChallanInvoiceNumber;
        } else if (String(existingDoc.deliveryChallanPdfUrl || "").trim()) {
          rejectedFields.push({
            field: "deliveryChallanInvoiceNumber",
            reason: "DC_ALREADY_GENERATED",
            detail:
              "This delivery challan is already generated. It cannot be edited or regenerated.",
            value: filteredBody.deliveryChallanInvoiceNumber,
          });
          delete filteredBody.deliveryChallanInvoiceNumber;
        } else {
          const raw = filteredBody.deliveryChallanInvoiceNumber;
          const normalized =
            raw === null || raw === undefined || raw === ""
              ? null
              : String(raw).trim() || null;
          const prevRaw = existingDoc.deliveryChallanInvoiceNumber;
          const prev =
            prevRaw === null || prevRaw === undefined || prevRaw === ""
              ? null
              : String(prevRaw).trim() || null;
          // Always keep normalized in $set when the client sent this field. Dropping it on
          // "no-op" made PATCH look successful while Mongo applied only $inc __v (no $set),
          // which breaks expectations and PDFs if any path was out of sync with `prev`.
          filteredBody.deliveryChallanInvoiceNumber = normalized;
          if (normalized !== prev) {
            editHistoryEntries.push({
              field: "deliveryChallanInvoiceNumber",
              previousValue: prev,
              newValue: normalized === null ? "" : normalized,
              changedBy: req.user ? req.user._id : null,
              notes: `Delivery challan invoice label changed from ${prev ?? "—"} to ${
                normalized ?? "—"
              }`,
            });
          }
        }
      }

      if (filteredBody.printAdvanceOnDc !== undefined) {
        if (!canEditOrderCore) {
          rejectedFields.push({
            field: "printAdvanceOnDc",
            reason: "INSUFFICIENT_PERMISSION",
            detail:
              "Only OFFICE_ADMIN, SUPER_ADMIN, ACCOUNTANT, or DISPATCH_MANAGER may change whether advance prints on the delivery challan.",
            value: filteredBody.printAdvanceOnDc,
          });
          delete filteredBody.printAdvanceOnDc;
        } else if (isFinalOrderDcPdf(existingDoc.deliveryChallanPdfUrl)) {
          rejectedFields.push({
            field: "printAdvanceOnDc",
            reason: "DC_ALREADY_GENERATED",
            detail:
              "This delivery challan is already generated. It cannot be edited or regenerated.",
            value: filteredBody.printAdvanceOnDc,
          });
          delete filteredBody.printAdvanceOnDc;
        } else {
          const raw = filteredBody.printAdvanceOnDc;
          const next =
            raw === true || raw === "true" || raw === 1 || raw === "1"
              ? true
              : raw === false || raw === "false" || raw === 0 || raw === "0"
                ? false
                : null;
          if (next === null) {
            rejectedFields.push({
              field: "printAdvanceOnDc",
              reason: "INVALID_VALUE",
              detail: "printAdvanceOnDc must be true or false.",
              value: raw,
            });
            delete filteredBody.printAdvanceOnDc;
          } else {
            const prev = existingDoc.printAdvanceOnDc !== false;
            filteredBody.printAdvanceOnDc = next;
            if (next !== prev) {
              editHistoryEntries.push({
                field: "printAdvanceOnDc",
                previousValue: prev,
                newValue: next,
                changedBy: req.user ? req.user._id : null,
                notes: `Delivery challan print advance changed from ${prev ? "yes" : "no"} to ${
                  next ? "yes" : "no"
                }`,
              });
            }
          }
        }
      }

      // Track orderStatus changes in orderEditHistory (same audit trail as rate/qty edits).
      if (
        filteredBody.orderStatus !== undefined &&
        String(filteredBody.orderStatus) !== String(existingDoc.orderStatus)
      ) {
        const prevStatus = existingDoc.orderStatus;
        const nextStatus = filteredBody.orderStatus;
        const noteParts = [`Status changed from ${prevStatus} to ${nextStatus}`];
        const statusChangePush = filteredBody.$push?.statusChanges;
        if (statusChangePush?.reason) {
          noteParts.push(`Reason: ${statusChangePush.reason}`);
        }
        if (statusChangePush?.notes) {
          noteParts.push(statusChangePush.notes);
        }
        if (filteredBody.dispatchDayKey) {
          noteParts.push(`Dispatch day: ${filteredBody.dispatchDayKey}`);
        }
        editHistoryEntries.push({
          field: "orderStatus",
          previousValue: prevStatus,
          newValue: nextStatus,
          changedBy: req.user ? req.user._id : null,
          notes: noteParts.join(". "),
        });
      }

      // Catch-all: any other allowed $set field not already logged above
      const manualHistoryFields = new Set(
        editHistoryEntries.map((e) => e.field).filter(Boolean)
      );
      const autoHistoryEntries = buildOrderEditHistoryEntries({
        existingDoc,
        pendingSet: filteredBody,
        userId: req.user?._id,
        skipFields: manualHistoryFields,
        notesForField: (field, previousValue, newValue) => {
          if (field !== "orderFor" || existingDoc.isSplit !== true) return undefined;
          return splitBeneficiaryEditHistoryNote(previousValue, newValue);
        },
      });
      if (autoHistoryEntries.length > 0) {
        editHistoryEntries.push(...autoHistoryEntries);
      }

      mergeEditHistoryIntoFilteredBody(filteredBody, editHistoryEntries);

      // Qty change: remaining = previous remaining + delta (not full qty − returns).
      // Full reset broke “+500 on a loaded order” — remaining stayed wrong so dispatch Edit could not load more.
      if (
        filteredBody.numberOfPlants != null &&
        Number(filteredBody.numberOfPlants) !== Number(existingDoc.numberOfPlants)
      ) {
        const prevRem = Number(existingDoc.remainingPlants);
        const baseRem = Number.isFinite(prevRem)
          ? prevRem
          : Math.max(
              0,
              (Number(existingDoc.numberOfPlants) || 0) +
                (Number(existingDoc.additionalPlants) || 0) -
                (Number(existingDoc.returnedPlants) || 0)
            );
        const delta =
          Number(filteredBody.numberOfPlants) - Number(existingDoc.numberOfPlants);
        filteredBody.remainingPlants = Math.max(0, baseRem + delta);
        // Keep the single plant line in step with the root. A later save rolls
        // the root back to the line total, which made 3000 → 3300 look unchanged.
        const lineQty = singleLinePlantQtySet(
          existingDoc.plantLineItems,
          filteredBody.numberOfPlants
        );
        if (lineQty) Object.assign(filteredBody, lineQty);
      }

      // Handle dealer wallet updates for rejected orders
      if (
        !existingDoc.dealerOrder &&
        existingDoc.salesPerson?.jobTitle === "DEALER" &&
        filteredBody.orderStatus === "REJECTED"
      ) {
        let wallet = await DealerWallet.findOne({
          dealer: existingDoc.salesPerson._id,
        }).session(session);

        if (wallet) {
          // Find entry for this plant type and subtype combination
          const entry = wallet.entries.find(
            (e) =>
              e.plantType?.equals(existingDoc.plantName._id) &&
              e.subType?.equals(existingDoc.plantSubtype._id) &&
              e.bookingSlot?.equals(existingDoc.bookingSlot)
          );

          if (entry) {
            // Calculate total collected payments
            const totalCollectedAmount = existingDoc.payment
              .filter((payment) => payment.paymentStatus === "COLLECTED")
              .reduce(
                (sum, payment) => sum + (Number(payment.paidAmount) || 0),
                0
              );

            if (totalCollectedAmount > 0) {
              // Reduce booked quantity and add back to quantity
              if (entry.bookedQuantity >= existingDoc.numberOfPlants) {
                const balanceBefore = entry.quantity - entry.bookedQuantity;
                const balanceAfter = balanceBefore + existingDoc.numberOfPlants;
                entry.bookedQuantity -= existingDoc.numberOfPlants;
                // Create ledger entry (INVENTORY_RELEASE)
                try {
                  const orderIdD = existingDoc.orderId ?? existingDoc._id?.toString?.() ?? "";
                  const farmerN = existingDoc.farmer?.name ?? (existingDoc.dealerOrder ? "Dealer order" : "—");
                  const plantN = existingDoc.plantName?.name ?? "Plant";
                  const desc = `Release added to dealer quota. Order ID: ${orderIdD}, Farmer: ${farmerN}, Plant: ${plantN}, Qty: ${existingDoc.numberOfPlants}, Reason: Order rejected.`;
                  await DealerPlantInventoryLedger.createLedgerEntry(
                    {
                      transactionType: "INVENTORY_RELEASE",
                      dealer: existingDoc.salesPerson._id,
                      plantType: existingDoc.plantName._id,
                      subType: existingDoc.plantSubtype._id,
                      bookingSlot: existingDoc.bookingSlot,
                      quantity: existingDoc.numberOfPlants,
                      balanceBefore,
                      balanceAfter,
                      referenceId: existingDoc._id,
                      description: desc,
                      performedBy: req.user?._id,
                    },
                    session
                  );
                } catch (ledgerErr) {
                  console.error("DealerPlantInventoryLedger INVENTORY_RELEASE failed:", ledgerErr);
                }
              }
            }
            await wallet.save({ session });
          }
        }
      }

      // Handle quota restoration for dealer orders when rejected or cancelled
      if (
        existingDoc.dealerOrder &&
        isCancelLikeOrderStatus(filteredBody.orderStatus) &&
        !existingDoc.quotaRestored
      ) {
        try {
          const reason = filteredBody.orderStatus === "CANCELLED"
            ? "cancelled"
            : filteredBody.orderStatus === "TEMPORARY_CANCELLED"
              ? "temporarily cancelled"
              : "rejected";
          const quotaRestoration = await restoreDealerQuota(existingDoc._id, session, req.user?._id, reason);
          if (quotaRestoration.success) {
            console.log(`✅ Quota restored for order ${existingDoc._id}: ${quotaRestoration.message}`);
          } else {
            console.log(`⚠️  Quota restoration failed for order ${existingDoc._id}: ${quotaRestoration.message}`);
          }
        } catch (error) {
          console.error(`❌ Error restoring quota for order ${existingDoc._id}:`, error);
          // Don't throw error here, just log it
        }
      }

      // Sowing-allowed plants keep stock on the sowing batch, not on the slot counters.
      const sowingAllowedPlant = Boolean(existingDoc.plantName?.sowingAllowed);

      // Update slot when order is rejected or cancelled. Skip for dealer orders (plants return to dealer quota, not slot).
      if (
        !sowingAllowedPlant &&
        !existingDoc.dealerOrder &&
        filteredBody.orderStatus && 
        isCancelLikeOrderStatus(filteredBody.orderStatus) &&
        !isCancelLikeOrderStatus(existingDoc.orderStatus)
      ) {
        // Fetch slot to check if sowing is allowed
        const cancelSlot = await PlantSlot.findOne(
          { "subtypeSlots.slots._id": existingDoc.bookingSlot },
          { "subtypeSlots.$": 1 }
        ).populate("plantId", "sowingAllowed").session(session);

        const isSowingAllowed = cancelSlot?.plantId?.sowingAllowed || false;
        const beforeSnap = await captureSlotSnapshot(existingDoc.bookingSlot, session);

        let cancelUpdateOperation = {
          $inc: {
            "subtypeSlots.$[subtypeSlot].slots.$[slot].totalBookedPlants": -existingDoc.numberOfPlants
          }
        };

        // For regular plants (non-sowing-allowed), also increment availablePlants
        if (!isSowingAllowed) {
          cancelUpdateOperation.$inc["subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"] = existingDoc.numberOfPlants;
          console.log(`🔙 Regular plant: Order cancelled - decrementing totalBookedPlants by ${existingDoc.numberOfPlants}, incrementing availablePlants by ${existingDoc.numberOfPlants}`);
        } else {
          console.log(`🔙 Sowing-allowed plant: Order cancelled - ONLY decrementing totalBookedPlants by ${existingDoc.numberOfPlants} (availablePlants unchanged)`);
        }

        await PlantSlot.updateOne(
          { "subtypeSlots.slots._id": existingDoc.bookingSlot },
          cancelUpdateOperation,
          {
            arrayFilters: [
              { "subtypeSlot.slots._id": existingDoc.bookingSlot },
              { "slot._id": existingDoc.bookingSlot }
            ],
            session: session
          }
        );
        console.log(`✅ Slot update completed for cancelled order`);

        if (beforeSnap) {
          try {
            await appendOrderSlotTrail({
              slotId: existingDoc.bookingSlot,
              orderId: existingDoc._id,
              quantity: existingDoc.numberOfPlants,
              direction: "release",
              performedBy: req.user?._id,
              session,
              isSowingAllowed,
              affectsAvailable: !isSowingAllowed,
              beforeSnap,
              reason: `Order #${existingDoc.orderId ?? "—"} cancelled — ${existingDoc.numberOfPlants} plants released`,
            });
          } catch (trailErr) {
            console.error("Order cancel slot trail failed:", trailErr);
          }
        }
      }

      if (
        isCancelLikeOrderStatus(filteredBody.orderStatus) &&
        !isCancelLikeOrderStatus(existingDoc.orderStatus) &&
        existingDoc.sowingCoverSources?.length &&
        !existingDoc.sowingCoverReversedAt
      ) {
        const coverReverse = await reverseOrderBatchCover({
          order: existingDoc,
          userId: req.user?._id,
          session,
        });
        console.log(
          `🔙 Excess batch cover reversed for order #${existingDoc.orderId}: ${coverReverse.plants || 0} plants`
        );
      }

      // Re-deduct slot when order status changes from CANCELLED/REJECTED back to PENDING (or any non-cancelled status)
      const wasCancelledOrRejected = isCancelLikeOrderStatus(existingDoc.orderStatus);
      const isNowActive = filteredBody.orderStatus && !isCancelLikeOrderStatus(filteredBody.orderStatus);
      if (wasCancelledOrRejected && isNowActive && !existingDoc.dealerOrder && !sowingAllowedPlant) {
        try {
          const reopenSlot = await PlantSlot.findOne(
            { "subtypeSlots.slots._id": existingDoc.bookingSlot },
            { "subtypeSlots.$": 1 }
          ).populate("plantId", "sowingAllowed").session(session);

          const isSowingAllowed = reopenSlot?.plantId?.sowingAllowed || false;
          const beforeSnap = await captureSlotSnapshot(existingDoc.bookingSlot, session);

          const reopenUpdateOperation = {
            $inc: {
              "subtypeSlots.$[subtypeSlot].slots.$[slot].totalBookedPlants":
                existingDoc.numberOfPlants,
            },
          };

          if (!isSowingAllowed) {
            reopenUpdateOperation.$inc[
              "subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"
            ] = -existingDoc.numberOfPlants;
          }

          const reopenResult = await PlantSlot.updateOne(
            { "subtypeSlots.slots._id": existingDoc.bookingSlot },
            reopenUpdateOperation,
            {
              arrayFilters: [
                { "subtypeSlot.slots._id": existingDoc.bookingSlot },
                { "slot._id": existingDoc.bookingSlot },
              ],
              session: session,
            }
          );

          if (beforeSnap && reopenResult.modifiedCount > 0) {
            await appendOrderSlotTrail({
              slotId: existingDoc.bookingSlot,
              orderId: existingDoc._id,
              quantity: existingDoc.numberOfPlants,
              direction: "book",
              performedBy: req.user?._id,
              session,
              isSowingAllowed,
              affectsAvailable: !isSowingAllowed,
              beforeSnap,
              reason: `Order #${existingDoc.orderId ?? "—"} re-opened — ${existingDoc.numberOfPlants} plants booked`,
            });
          }

          console.log(
            `✅ Slot re-booked for order re-opened from ${existingDoc.orderStatus} → ${filteredBody.orderStatus}`
          );
        } catch (slotErr) {
          console.error("Slot re-deduct failed (cancel→pending):", slotErr);
          await closeMongoSession(session, { abort: true });
          return next(new AppError(slotErr.message || "Failed to re-allocate slot", 400));
        }
      }

      // Handle payment updates
      if (
        !existingDoc.dealerOrder &&
        existingDoc.salesPerson?.jobTitle === "DEALER" &&
        filteredBody.payment
      ) {
        const newPayments = filteredBody.payment;
        for (const payment of newPayments) {
          if (payment.paymentStatus === "COLLECTED") {
            let wallet = await DealerWallet.findOne({
              dealer: existingDoc.salesPerson._id,
            }).session(session);
            if (wallet) {
              const entry = wallet.entries.find(
                (e) =>
                  e.plantType?.equals(existingDoc.plantName._id) &&
                  e.subType?.equals(existingDoc.plantSubtype._id) &&
                  e.bookingSlot?.equals(existingDoc.bookingSlot)
              );

              if (entry) {
                entry.bookedQuantity += existingDoc.numberOfPlants;
                await wallet.save({ session });
              }
            }
          }
        }
      }

      // --- AUTOMATIC DEALER QUOTA UPDATE LOGIC ---
      // For dealer orders OR any order that used dealer quota (quotaSource === "dealer") so cancel creates ledger and restores quota
      const isDealerQuotaOrder = existingDoc.dealerOrder || (existingDoc.quotaSource === "dealer" && (existingDoc.dealer || existingDoc.salesPerson));
      if (modelName === "Order" && isDealerQuotaOrder && filteredBody.orderStatus && filteredBody.orderStatus !== existingDoc.orderStatus) {
        const raw = existingDoc.dealer || existingDoc.salesPerson?._id || existingDoc.salesPerson;
        const dealerId = raw && (typeof raw === "object" && raw._id != null) ? raw._id : raw;
        const dealerIdQuery = dealerId && mongoose.Types.ObjectId.isValid(dealerId)
          ? (typeof dealerId === "string" ? new mongoose.Types.ObjectId(dealerId) : dealerId)
          : null;
        if (dealerIdQuery) {
          let dealerWallet = await DealerWallet.findOne({ dealer: dealerIdQuery }).session(session);
          if (!dealerWallet) {
            dealerWallet = new DealerWallet({ dealer: dealerIdQuery, entries: [] });
          }
          const plantId = existingDoc.plantName?._id || existingDoc.plantName;
          // Helper to find matching entry
          const findEntryIndex = () => dealerWallet.entries.findIndex(e =>
            e.plantType?.toString() === (plantId?.toString?.() || plantId) &&
            e.subType?.toString() === existingDoc.plantSubtype?.toString() &&
            e.bookingSlot?.toString() === existingDoc.bookingSlot?.toString()
          );
          const entryIdx = findEntryIndex();
          // PENDING → ACCEPTED: do NOT deduct again — quota was already reduced at order creation (book from quota + ledger). No wallet change here.
          // CANCELLED/REJECTED → active (re-open): farmer quota → bookedQuantity += n + INVENTORY_BOOK. Dealer bulk → quantity += n + INVENTORY_ADD (sellable allocation restored).
          if (wasCancelledOrRejected && isNowActive) {
            const n = existingDoc.numberOfPlants;
            let balanceBefore = 0;
            let balanceAfter = 0;
            const orderIdDisplay = existingDoc.orderId ?? existingDoc._id?.toString?.() ?? "";
            const farmerName = existingDoc.farmer?.name ?? (existingDoc.dealerOrder ? "Dealer order" : "—");
            const plantNameDisplay = existingDoc.plantName?.name ?? "Plant";

            if (existingDoc.dealerOrder) {
              if (entryIdx === -1) {
                dealerWallet.entries.push({
                  plantType: plantId,
                  subType: existingDoc.plantSubtype,
                  bookingSlot: existingDoc.bookingSlot,
                  quantity: n,
                  bookedQuantity: 0,
                  remainingQuantity: n,
                });
                balanceBefore = 0;
                balanceAfter = n;
              } else {
                const entry = dealerWallet.entries[entryIdx];
                balanceBefore = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                entry.quantity = (entry.quantity || 0) + n;
                entry.remainingQuantity = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                balanceAfter = balanceBefore + n;
              }
              dealerWallet.markModified("entries");
              const reopenBulkDescription = `Dealer bulk allocation restored (order re-opened: ${existingDoc.orderStatus} → ${filteredBody.orderStatus}). Order ID: ${orderIdDisplay}, ${farmerName}, Plant: ${plantNameDisplay}, Qty: ${n}.`;
              try {
                await DealerPlantInventoryLedger.createLedgerEntry(
                  {
                    transactionType: "INVENTORY_ADD",
                    dealer: dealerIdQuery,
                    plantType: plantId,
                    subType: existingDoc.plantSubtype,
                    bookingSlot: existingDoc.bookingSlot,
                    quantity: n,
                    balanceBefore,
                    balanceAfter,
                    referenceId: existingDoc._id,
                    description: reopenBulkDescription,
                    performedBy: req.user?._id,
                  },
                  session
                );
              } catch (ledgerErr) {
                console.error("DealerPlantInventoryLedger INVENTORY_ADD (bulk re-open) failed:", ledgerErr);
              }
            } else {
              if (entryIdx === -1) {
                dealerWallet.entries.push({
                  plantType: plantId,
                  subType: existingDoc.plantSubtype,
                  bookingSlot: existingDoc.bookingSlot,
                  quantity: n,
                  bookedQuantity: n,
                  remainingQuantity: 0,
                });
                balanceBefore = 0;
              } else {
                const entry = dealerWallet.entries[entryIdx];
                balanceBefore = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                entry.bookedQuantity = (entry.bookedQuantity || 0) + n;
                entry.remainingQuantity = (entry.quantity || 0) - entry.bookedQuantity;
              }
              balanceAfter = balanceBefore - n;
              dealerWallet.markModified("entries");
              const reopenDescription = `Quantity reduced from dealer quota (order re-opened: ${existingDoc.orderStatus} → ${filteredBody.orderStatus}). Order ID: ${orderIdDisplay}, Farmer: ${farmerName}, Plant: ${plantNameDisplay}, Qty: ${n}.`;
              try {
                await DealerPlantInventoryLedger.createLedgerEntry(
                  {
                    transactionType: "INVENTORY_BOOK",
                    dealer: dealerIdQuery,
                    plantType: plantId,
                    subType: existingDoc.plantSubtype,
                    bookingSlot: existingDoc.bookingSlot,
                    quantity: -n,
                    balanceBefore,
                    balanceAfter,
                    referenceId: existingDoc._id,
                    description: reopenDescription,
                    performedBy: req.user?._id,
                  },
                  session
                );
              } catch (ledgerErr) {
                console.error("DealerPlantInventoryLedger INVENTORY_BOOK (re-open) failed:", ledgerErr);
              }
            }
          }
          // When changing TO CANCELLED/REJECTED: farmer quota → release booked (INVENTORY_RELEASE). Dealer bulk → remove allocation (quantity -= n, INVENTORY_ADD negative).
          if (isCancelLikeOrderStatus(filteredBody.orderStatus)) {
            const n = existingDoc.numberOfPlants;
            let balanceBefore = 0;
            let balanceAfter = 0;
            const actionLabel = filteredBody.orderStatus === "CANCELLED"
              ? "cancelled"
              : filteredBody.orderStatus === "TEMPORARY_CANCELLED"
                ? "temporarily cancelled"
                : "rejected";
            const orderIdDisplay = existingDoc.orderId ?? existingDoc._id?.toString?.() ?? "";
            const farmerName = existingDoc.farmer?.name ?? (existingDoc.dealerOrder ? "Dealer order" : "—");
            const plantNameDisplay = existingDoc.plantName?.name ?? "Plant";

            if (existingDoc.dealerOrder) {
              if (entryIdx !== -1) {
                const entry = dealerWallet.entries[entryIdx];
                balanceBefore = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                entry.quantity = (entry.quantity || 0) - n;
                entry.remainingQuantity = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                if (entry.quantity <= 0) {
                  dealerWallet.entries.splice(entryIdx, 1);
                }
                balanceAfter = balanceBefore - n;
                dealerWallet.markModified("entries");
                const bulkCancelDescription = `Dealer bulk allocation removed (order ${actionLabel}). Order ID: ${orderIdDisplay}, ${farmerName}, Plant: ${plantNameDisplay}, Qty: ${n}.`;
                const ledgerDealer = dealerIdQuery;
                const ledgerPlantType = plantId && mongoose.Types.ObjectId.isValid(plantId) ? (typeof plantId === "string" ? new mongoose.Types.ObjectId(plantId) : plantId) : null;
                const ledgerSubType = existingDoc.plantSubtype && mongoose.Types.ObjectId.isValid(existingDoc.plantSubtype) ? (typeof existingDoc.plantSubtype === "string" ? new mongoose.Types.ObjectId(existingDoc.plantSubtype) : existingDoc.plantSubtype) : null;
                const ledgerSlot = existingDoc.bookingSlot && mongoose.Types.ObjectId.isValid(existingDoc.bookingSlot) ? (typeof existingDoc.bookingSlot === "string" ? new mongoose.Types.ObjectId(existingDoc.bookingSlot) : existingDoc.bookingSlot) : null;
                if (ledgerDealer && ledgerPlantType && ledgerSubType && ledgerSlot) {
                  try {
                    await DealerPlantInventoryLedger.createLedgerEntry(
                      {
                        transactionType: "INVENTORY_ADD",
                        dealer: ledgerDealer,
                        plantType: ledgerPlantType,
                        subType: ledgerSubType,
                        bookingSlot: ledgerSlot,
                        quantity: -n,
                        balanceBefore,
                        balanceAfter,
                        referenceId: existingDoc._id,
                        description: bulkCancelDescription,
                        performedBy: req.user?._id,
                      },
                      session
                    );
                  } catch (ledgerErr) {
                    console.error("DealerPlantInventoryLedger INVENTORY_ADD reversal (bulk cancel) failed:", ledgerErr?.message || ledgerErr);
                  }
                }
              } else {
                console.warn("Dealer bulk cancel: no wallet entry for plant/slot line", { orderId: existingDoc._id });
              }
            } else {
              if (entryIdx !== -1) {
                const entry = dealerWallet.entries[entryIdx];
                balanceBefore = (entry.quantity || 0) - (entry.bookedQuantity || 0);
                const currentBooked = entry.bookedQuantity || 0;
                if (currentBooked >= n) {
                  entry.bookedQuantity = currentBooked - n;
                  entry.remainingQuantity = (entry.quantity || 0) - entry.bookedQuantity;
                } else {
                  entry.quantity = (entry.quantity || 0) + n;
                  entry.remainingQuantity = (entry.remainingQuantity || 0) + n;
                }
              } else {
                dealerWallet.entries.push({
                  plantType: plantId,
                  subType: existingDoc.plantSubtype,
                  bookingSlot: existingDoc.bookingSlot,
                  quantity: n,
                  bookedQuantity: 0,
                  remainingQuantity: n,
                });
              }
              dealerWallet.markModified("entries");
              balanceAfter = balanceBefore + n;
              const releaseDescription = `Release added to dealer quota. Order ID: ${orderIdDisplay}, Farmer: ${farmerName}, Plant: ${plantNameDisplay}, Qty: ${n}, Reason: Order ${actionLabel}.`;
              const ledgerDealer = dealerIdQuery;
              const ledgerPlantType = plantId && mongoose.Types.ObjectId.isValid(plantId) ? (typeof plantId === "string" ? new mongoose.Types.ObjectId(plantId) : plantId) : null;
              const ledgerSubType = existingDoc.plantSubtype && mongoose.Types.ObjectId.isValid(existingDoc.plantSubtype) ? (typeof existingDoc.plantSubtype === "string" ? new mongoose.Types.ObjectId(existingDoc.plantSubtype) : existingDoc.plantSubtype) : null;
              const ledgerSlot = existingDoc.bookingSlot && mongoose.Types.ObjectId.isValid(existingDoc.bookingSlot) ? (typeof existingDoc.bookingSlot === "string" ? new mongoose.Types.ObjectId(existingDoc.bookingSlot) : existingDoc.bookingSlot) : null;
              if (ledgerDealer && ledgerPlantType && ledgerSubType && ledgerSlot) {
                try {
                  await DealerPlantInventoryLedger.createLedgerEntry(
                    {
                      transactionType: "INVENTORY_RELEASE",
                      dealer: ledgerDealer,
                      plantType: ledgerPlantType,
                      subType: ledgerSubType,
                      bookingSlot: ledgerSlot,
                      quantity: n,
                      balanceBefore,
                      balanceAfter,
                      referenceId: existingDoc._id,
                      description: releaseDescription,
                      performedBy: req.user?._id,
                    },
                    session
                  );
                } catch (ledgerErr) {
                  console.error("DealerPlantInventoryLedger INVENTORY_RELEASE (cancel/reject) failed:", ledgerErr?.message || ledgerErr, { ledgerDealer, ledgerPlantType, ledgerSubType, ledgerSlot, n });
                  throw ledgerErr;
                }
              } else {
                console.warn("Dealer plant ledger skip: missing required ids", { ledgerDealer: !!ledgerDealer, ledgerPlantType: !!ledgerPlantType, ledgerSubType: !!ledgerSubType, ledgerSlot: !!ledgerSlot });
              }
            }
          }
          // When changing FROM ACCEPTED to something other than CANCELLED/REJECTED (e.g. PENDING): remove farmer quota allocation — not used for dealer bulk (bulk uses quantity as purchased stock, not this path).
          if (
            !existingDoc.dealerOrder &&
            existingDoc.orderStatus === "ACCEPTED" &&
            filteredBody.orderStatus !== "ACCEPTED" &&
            !isCancelLikeOrderStatus(filteredBody.orderStatus)
          ) {
            if (entryIdx !== -1) {
              dealerWallet.entries[entryIdx].quantity -= existingDoc.numberOfPlants;
              dealerWallet.entries[entryIdx].remainingQuantity -= existingDoc.numberOfPlants;
              if (dealerWallet.entries[entryIdx].quantity <= 0) {
                dealerWallet.entries.splice(entryIdx, 1);
              }
            }
          }
          await dealerWallet.save({ session });
        }
      }
      // --- END DEALER QUOTA LOGIC ---

      // Sowing-allowed plants: delivery/variety change only releases or keeps sowing.
      // Slot booked/available counters are not used for these plants.
      if (
        !sowingAllowedPlant &&
        (filteredBody.bookingSlot || filteredBody.numberOfPlants) &&
        !filteredBody.__earlyDispatchSlotHandled
      ) {
        try {
          // Modified handleSlotUpdates to use the session
          await handleSlotUpdatesWithSession(
            existingDoc,
            filteredBody,
            session,
            { req, allowOverflow: canDispatchBeyondRemaining(req) }
          );
        } catch (error) {
          await closeMongoSession(session, { abort: true });
          return next(error);
        }
      }
      delete filteredBody.__earlyDispatchSlotHandled;

      // Update document: use explicit $set for scalar fields so MongoDB applies them alongside $push/$inc
      const { $push, ...setFields } = filteredBody;
      const setDoc = { ...setFields };
      if (wasCancelledOrRejected && isNowActive) {
        setDoc.quotaRestored = false;
      }
      const updateOperation = { $inc: { __v: 1 } };
      if (Object.keys(setDoc).length > 0) {
        updateOperation.$set = setDoc;
      }
      if ($push) {
        updateOperation.$push = $push;
      }

      console.log("=== FINAL UPDATE OPERATION ===");
      console.log("Update operation:", JSON.stringify(updateOperation, null, 2));
      console.log("deliveryDate in update operation:", updateOperation.$set?.deliveryDate);
      console.log("$push in update operation:", updateOperation.$push);

      let updatedDoc = await Model.findOneAndUpdate(
        {
          _id: id,
          __v: existingDoc.__v,
        },
        updateOperation,
        {
          new: true,
          runValidators: true,
          session,
        }
      ).populate("callHistory.calledBy", "name phoneNumber");

      if (!updatedDoc) {
        throw new AppError(
          "Document was modified by another process. Please try again.",
          409
        );
      }

      console.log("=== UPDATED DOCUMENT ===");
      console.log("Updated deliveryDate:", updatedDoc.deliveryDate);
      console.log("Updated bookingSlot:", updatedDoc.bookingSlot);
      console.log("Updated rate:", updatedDoc.rate);
      console.log("Updated numberOfPlants:", updatedDoc.numberOfPlants);

      if (modelName === "Order") {
        console.log("Order ledger sync start", {
          orderId: String(updatedDoc?._id || id),
          oldRate: Number(existingDoc?.rate || 0),
          newRate: Number(updatedDoc?.rate || 0),
          oldQuantity: Number(existingDoc?.numberOfPlants || 0) + Number(existingDoc?.additionalPlants || 0),
          newQuantity: Number(updatedDoc?.numberOfPlants || 0) + Number(updatedDoc?.additionalPlants || 0),
          oldStatus: existingDoc?.orderStatus,
          newStatus: updatedDoc?.orderStatus,
        });
        try {
          await syncFarmerPlantLedgerForOrderUpdate(
            existingDoc,
            updatedDoc,
            req.user?._id,
            session,
            { strict: true }
          );
        } catch (ledgerErr) {
          console.error("Order ledger sync failed", {
            orderId: String(updatedDoc?._id || id),
            error: ledgerErr?.message || ledgerErr,
          });
          throw new AppError(
            "Order update reverted because ledger sync failed. Please retry.",
            500
          );
        }
        console.log("Order ledger sync completed", {
          orderId: String(updatedDoc?._id || id),
        });
      }

      let ledgerMessage = null;
      if (modelName === "Order") {
        const prevStatus = existingDoc?.orderStatus;
        const nextStatus = updatedDoc?.orderStatus;
        const statusChanged = prevStatus && nextStatus && prevStatus !== nextStatus;
        const isRejectOrCancel = isCancelLikeOrderStatus(nextStatus);
        if (statusChanged && isRejectOrCancel) {
          try {
            const { customerMobile } = await resolveFarmerIdentity(updatedDoc);
            if (customerMobile) {
              const outstanding = roundMoney(
                await getLastOutstandingAfterForCustomer(customerMobile, session)
              );
              const abs = Math.abs(Number(outstanding) || 0);
              ledgerMessage =
                outstanding > 0
                  ? `Ledger updated: Due ₹${abs.toLocaleString("en-IN")}`
                  : outstanding < 0
                    ? `Ledger updated: Advance ₹${abs.toLocaleString("en-IN")}`
                    : "Ledger updated: Settled ₹0";
            }
          } catch (e) {
            console.error("Failed to compute ledger message:", e);
          }
        }
      }

      // Order plant count changed on a shed vehicle → update the dispatch line and move it
      // between pending and loaded. The shed card says how many plants went up or down.
      let dispatchQtySync = null;
      if (
        modelName === "Order" &&
        updatedDoc &&
        Number(updatedDoc.numberOfPlants) !== Number(existingDoc.numberOfPlants)
      ) {
        try {
          const { syncDispatchAfterOrderQtyIncrease } = await import(
            "../services/syncDispatchAfterOrderQty.service.js"
          );
          dispatchQtySync = await syncDispatchAfterOrderQtyIncrease({
            order: updatedDoc,
            previousNumberOfPlants: existingDoc.numberOfPlants,
            nextNumberOfPlants: updatedDoc.numberOfPlants,
            userId: req.user?._id,
            session,
          });
          if (dispatchQtySync) {
            const remFresh = await Model.findById(updatedDoc._id)
              .select("remainingPlants orderStatus vehicleLoaded vehicleLoadedQuantity")
              .session(session)
              .lean();
            if (remFresh) {
              updatedDoc.remainingPlants = remFresh.remainingPlants;
              updatedDoc.orderStatus = remFresh.orderStatus;
              updatedDoc.vehicleLoaded = remFresh.vehicleLoaded;
              updatedDoc.vehicleLoadedQuantity = remFresh.vehicleLoadedQuantity;
            }
          }
        } catch (syncErr) {
          console.error("syncDispatchAfterOrderQtyIncrease failed:", {
            orderId: String(updatedDoc?._id || id),
            error: syncErr?.message || syncErr,
          });
          throw new AppError(
            "Order quantity update failed because dispatch load sync failed. Please retry.",
            500
          );
        }
      }

      await session.commitTransaction();
      session.endSession();

      if (dispatchQtySync?.hadShedLoad && dispatchQtySync?.qtyDeltas?.length) {
        try {
          const { notifyDispatchLoadEdited } = await import(
            "../utility/dispatchFleetNotify.js"
          );
          notifyDispatchLoadEdited(
            dispatchQtySync.dispatch?.toObject?.() || dispatchQtySync.dispatch,
            {
              qtyDeltas: dispatchQtySync.qtyDeltas,
              changedBy: req.user?.name || req.user?.email || "Unknown",
              editedAt: dispatchQtySync.editedAt,
            }
          );
        } catch (e) {
          console.error("notifyDispatchLoadEdited after order qty:", e?.message || e);
        }
      }

      let excessCover = null;
      let mortalityCover = null;
      const mortalityTakePlants = Math.floor(Number(req.body?.mortalityCoverPlants) || 0);
      const mortalityEntryId = String(req.body?.mortalityCoverEntryId || "").trim();
      if (modelName === "Order" && updatedDoc && mortalityTakePlants > 0) {
        try {
          const { coverOrderFromMortality } = await import(
            "../modules/sowingEntries/coverFromMortality.service.js"
          );
          const mort = await coverOrderFromMortality({
            orderId: updatedDoc._id,
            entryId: mortalityEntryId || undefined,
            userId: req.user?._id,
            plants: mortalityTakePlants,
          });
          mortalityCover = {
            success: true,
            plants: mort.take,
            entryId: mort.entryId,
            remark: mort.remark,
          };
          // Transaction already committed — refresh without the ended session.
          updatedDoc = await Model.findById(updatedDoc._id);
        } catch (mortErr) {
          console.error(
            `[mortalityCover] after order update failed for order #${existingDoc.orderId}:`,
            mortErr?.message || mortErr
          );
          mortalityCover = {
            success: false,
            code: mortErr?.code || null,
            message: mortErr?.message || "Cover from mortality failed",
          };
        }
      }
      const entryCoverPicks =
        modelName === "Order" && updatedDoc ? normalizeEntryPicks(req.body?.excessCoverPicks) : [];
      const excessCoverPicks = entryCoverPicks.length
        ? entryCoverPicks
        : modelName === "Order" && updatedDoc
          ? normalizePicks(req.body?.excessCoverPicks)
          : [];
      if (excessCoverPicks.length) {
        const rawCoverWindow = Math.floor(
          Number(req.body?.excessCoverWindowDays) || EXCESS_COVER_WINDOW_DAYS
        );
        const rawCoverPast = Math.floor(
          Number(req.body?.excessCoverPastWindowDays) || 3
        );
        const coverAllSowings = Boolean(req.body?.excessCoverAllSowings);
        const rawCoverNeed = Math.floor(Number(req.body?.excessCoverNeed) || 0);
        try {
          const cover = entryCoverPicks.length
            ? await coverOrderFromEntries({
                order: updatedDoc._id,
                picks: entryCoverPicks,
                userId: req.user?._id,
                windowDays: Math.max(1, rawCoverWindow),
                pastWindowDays: Math.max(0, rawCoverPast),
                additionalNeed: rawCoverNeed > 0 ? rawCoverNeed : null,
                allSowings: coverAllSowings,
              })
            : await coverOrderFromBatches({
                order: updatedDoc._id,
                picks: excessCoverPicks,
                userId: req.user?._id,
                windowDays: Math.max(1, rawCoverWindow),
                pastWindowDays: Math.max(0, rawCoverPast),
                additionalNeed: rawCoverNeed > 0 ? rawCoverNeed : null,
              });
          excessCover = {
            success: true,
            plants: cover.need,
            sources: cover.sources.length,
            requestNumber: cover.requestNumber,
            remark: cover.remark,
          };
        } catch (coverErr) {
          console.error(
            `[excessCover] cover after delivery change failed for order #${existingDoc.orderId}:`,
            coverErr?.message || coverErr
          );
          excessCover = {
            success: false,
            code: coverErr?.code || null,
            message: coverErr?.message || "Cover from excess failed",
          };
        }
      }

      if (modelName === "Order" && updatedDoc) {
        const statusChangePush = filteredBody.$push?.statusChanges;
        emitPlantOrderUpdateEvents({
          orderId: updatedDoc._id,
          editHistoryEntries,
          deliveryChange: orderUpdateEventCtx.deliveryChange,
          statusChangePush,
          userId: req.user?._id,
          actorName: req.user?.name,
          correlationId: req.headers["x-correlation-id"] || undefined,
        }).catch((e) =>
          console.error("[OrderEvent] update emit failed:", e?.message || e)
        );
      }

      if (modelName === "Order") {
        const prevStatus = existingDoc?.orderStatus;
        const nextStatus = updatedDoc?.orderStatus;
        if (prevStatus !== "DISPATCHED" && nextStatus === "DISPATCHED") {
          (async () => {
            try {
              const { ensureFeedbackCallForOrder } = await import("../services/feedbackCallScheduling.js");
              const plain = updatedDoc?.toObject ? updatedDoc.toObject() : updatedDoc;
              await ensureFeedbackCallForOrder(plain, { isInstantDispatch: false });
            } catch (e) {
              console.error("voice-feedback ensure (order update):", e?.message || e);
            }
          })();
        }
      }

      if (modelName === "Order" && updatedDoc && editHistoryEntries.length > 0) {
        (async () => {
          try {
            const {
              sendOrderEditedAlert,
              sendOrderDispatchedAlert,
              filterEditHistoryForWhatsAppAlert,
            } = await import("../services/whatsappAlertService.js");
            const { evaluateOrderAlertsOnUpdate } = await import(
              "../services/whatsappAlertEngine.service.js"
            );
            const plain = updatedDoc?.toObject ? updatedDoc.toObject() : updatedDoc;
            const changedBy = req.user?.name || req.user?.email || "Unknown";
            const alertableEntries = filterEditHistoryForWhatsAppAlert(editHistoryEntries);
            if (alertableEntries.length > 0) {
              await sendOrderEditedAlert(
                plain,
                changedBy,
                alertableEntries,
                existingDoc
              );
              await evaluateOrderAlertsOnUpdate(plain, alertableEntries);
            }

            const prevStatus = String(existingDoc?.orderStatus || "").toUpperCase();
            const nextStatus = String(plain?.orderStatus || "").toUpperCase();
            const statusEdited = editHistoryEntries.some((e) => e.field === "orderStatus");
            if (
              statusEdited &&
              prevStatus !== "DISPATCHED" &&
              nextStatus === "DISPATCHED"
            ) {
              await sendOrderDispatchedAlert(plain, changedBy);
            }
          } catch (e) {
            console.error("whatsapp-alert (order update):", e?.message || e);
          }
        })();
      }

      const responseDoc =
        modelName === "Order" && ledgerMessage
          ? {
              ...(updatedDoc?.toObject ? updatedDoc.toObject() : updatedDoc),
              ledgerMessage,
            }
          : updatedDoc;

      const msg =
        modelName === "Order" && pendingRateApprovalCreated
          ? `${modelName} updated successfully; rate change is pending Super Admin approval`
          : modelName === "Order" && rejectedFields.length > 0
          ? `${modelName} updated successfully; ${rejectedFields.length} field(s) were not applied (see rejectedFields)`
          : `${modelName} updated successfully`;

      return res.status(pendingRateApprovalCreated ? 202 : 200).json(
        generateResponse("Success", msg, responseDoc, undefined, {
          ...(pendingRateApprovalCreated ? { pendingRateApproval: true } : {}),
          ...(modelName === "Order" && rejectedFields.length > 0
            ? { rejectedFields }
            : {}),
          ...(excessCover ? { excessCover } : {}),
          ...(mortalityCover ? { mortalityCover } : {}),
        })
      );
    } catch (error) {
      await closeMongoSession(session, { abort: true });
      return next(error);
    }
  });

// Modified helper function that works with a session
const handleSlotUpdatesWithSession = async (
  existingDoc,
  filteredBody,
  session,
  { req = null, allowOverflow = false } = {}
) => {
  const { bookingSlot, numberOfPlants } = filteredBody;
  if (existingDoc.plantName?.sowingAllowed) return;

  try {
    // Check slot availability before any updates
    const checkSlotAvailability = async (slotId, plantsNeeded) => {
      // Privileged roles may overbook a slot on order edit (slot goes negative on purpose).
      if (allowOverflow) {
        return;
      }
      const loaded = await loadSlotForOrderUpdate(slotId, session);
      const slot = loaded?.slot;

      if (!slot) {
        throw new AppError("Slot not found", 404);
      }

      if (plantsNeeded > 0) {
        await assertBookingSlotOpenForNewAllocation(
          slotId,
          req?.user,
          session,
          slot
        );
      }

      // Skip availability check for sowing-allowed plants
      const isSowingAllowed = loaded?.sowingAllowed || false;
      if (isSowingAllowed) {
        console.log(`✅ Sowing-allowed plant: Skipping availability check for slot ${slotId}`);
        return;
      }

      const availablePlants = getSlotAvailableForBooking(slot);
      
      if (plantsNeeded > availablePlants) {
        const slotDateInfo =
          slot.startDay && slot.endDay
            ? `Slot period: ${slot.startDay} to ${slot.endDay}`
            : slot.month
            ? `Slot month: ${slot.month}`
            : "";
        
        const errorMessage = availablePlants > 0 
          ? `Not enough plants available in slot. Only ${availablePlants} plants available. Please book in other slots. ${slotDateInfo}`
          : `No plants available in this slot. Please book in other slots. ${slotDateInfo}`;
        
        throw new AppError(errorMessage, 400);
      }
    };

    // Modified updateSlot function that works with a session
    const updateSlotWithSession = async (slotId, plantsCount, action, orderIdForTrail = null) => {
      // Counters only — the plant-year document also stores every sowing batch.
      const loaded = await loadSlotForOrderUpdate(slotId, session);
      const isSowingAllowed = Boolean(loaded?.sowingAllowed);
      const beforeSnap =
        orderIdForTrail && loaded?.slot ? buildSlotSnapshot(loaded.slot) : null;
      
      // Update totalBookedPlants based on action (add = decrement booked, subtract = increment booked)
      const bookingIncrement = action === "add" ? -plantsCount : plantsCount;
      
      let updateOperation = {
        $inc: {
          "subtypeSlots.$[subtypeSlot].slots.$[slot].totalBookedPlants": bookingIncrement
        }
      };

      // For regular plants (non-sowing-allowed), also update availablePlants
      if (!isSowingAllowed) {
        const availableIncrement = action === "add" ? plantsCount : -plantsCount;
        updateOperation.$inc["subtypeSlots.$[subtypeSlot].slots.$[slot].availablePlants"] = availableIncrement;
        console.log(`🔄 Regular plant: Updating slot ${slotId} - totalBookedPlants ${bookingIncrement > 0 ? '+' : ''}${bookingIncrement}, availablePlants ${availableIncrement > 0 ? '+' : ''}${availableIncrement}`);
      } else {
        console.log(`🔄 Sowing-allowed plant: Updating slot ${slotId} - ONLY totalBookedPlants ${bookingIncrement > 0 ? '+' : ''}${bookingIncrement} (availablePlants unchanged)`);
      }
      
      const updateResult = await PlantSlot.updateOne(
        { "subtypeSlots.slots._id": slotId },
        updateOperation,
        {
          arrayFilters: [
            { "subtypeSlot.slots._id": slotId },
            { "slot._id": slotId }
          ],
          session: session
        }
      );
      
      console.log(`✅ Slot update result: matched=${updateResult.matchedCount}, modified=${updateResult.modifiedCount}`);

      if (orderIdForTrail && beforeSnap && updateResult.modifiedCount > 0) {
        try {
          await appendOrderSlotTrail({
            slotId,
            orderId: orderIdForTrail,
            quantity: plantsCount,
            direction: action === "subtract" ? "book" : "release",
            performedBy: req?.user?._id,
            session,
            isSowingAllowed,
            affectsAvailable: !isSowingAllowed,
            beforeSnap,
          });
        } catch (trailErr) {
          console.error("Order slot qty trail failed:", trailErr);
        }
      }

      return updateResult;
    };

    const previousSlotId = bookingSlotId(existingDoc.bookingSlot);
    if (bookingSlot && !sameBookingSlot(bookingSlot, existingDoc.bookingSlot)) {
      // Check new slot availability before switching
      await checkSlotAvailability(
        bookingSlot,
        numberOfPlants || existingDoc.numberOfPlants
      );

      // Variety change moves two slots on the same plant-year document.
      // Parallel updates inside this transaction write-conflict and abort it
      // (the failure shows up after a sown order's batch release, which is slow).
      if (previousSlotId) {
        await updateSlotWithSession(
          existingDoc.bookingSlot,
          existingDoc.numberOfPlants,
          "add",
          existingDoc._id
        );
      }
      await updateSlotWithSession(
        bookingSlot,
        numberOfPlants || existingDoc.numberOfPlants,
        "subtract",
        existingDoc._id
      );
    } else if (numberOfPlants && previousSlotId) {
      const quantityDifference =
        Number(numberOfPlants) - Number(existingDoc.numberOfPlants || 0);
      if (quantityDifference > 0) {
        // Only check availability if increasing quantity
        await checkSlotAvailability(
          existingDoc.bookingSlot,
          quantityDifference
        );
      }

      if (quantityDifference !== 0) {
        await updateSlotWithSession(
          existingDoc.bookingSlot,
          Math.abs(quantityDifference),
          quantityDifference < 0 ? "add" : "subtract",
          existingDoc._id
        );
      }
    }
  } catch (error) {
    throw new AppError(
      error.message || "Failed to update booking slots",
      error.statusCode || 500
    );
  }
};
// Helper function to handle slot updates
const handleSlotUpdates = async (existingDoc, filteredBody, user = null) => {
  const { bookingSlot, numberOfPlants } = filteredBody;

  try {
    // Check slot availability before any updates
    const checkSlotAvailability = async (slotId, plantsNeeded) => {
      const currentSlot = await PlantSlot.findOne(
        { "subtypeSlots.slots._id": slotId },
        { "subtypeSlots.$": 1 }
      ).populate("plantId", "sowingAllowed");

      if (!currentSlot?.subtypeSlots?.[0]?.slots) {
        throw new AppError("Slot not found", 404);
      }

      const slot = currentSlot.subtypeSlots[0].slots.find(
        (s) => s._id.toString() === slotId.toString()
      );

      if (!slot) {
        throw new AppError("Specific slot not found", 404);
      }

      if (plantsNeeded > 0) {
        await assertBookingSlotOpenForNewAllocation(slotId, user);
      }

      // Skip availability check for sowing-allowed plants
      const isSowingAllowed = currentSlot?.plantId?.sowingAllowed || false;
      if (isSowingAllowed) {
        console.log(`✅ Sowing-allowed plant: Skipping availability check for slot ${slotId}`);
        return;
      }

      const availablePlants = getSlotAvailableForBooking(slot);
      
      if (plantsNeeded > availablePlants) {
        const slotDateInfo =
          slot.startDay && slot.endDay
            ? `Slot period: ${slot.startDay} to ${slot.endDay}`
            : slot.month
            ? `Slot month: ${slot.month}`
            : "";
        
        const errorMessage = availablePlants > 0 
          ? `Not enough plants available in slot. Only ${availablePlants} plants available. Please book in other slots. ${slotDateInfo}`
          : `No plants available in this slot. Please book in other slots. ${slotDateInfo}`;
        
        throw new AppError(errorMessage, 400);
      }
    };

    const previousSlotId = bookingSlotId(existingDoc.bookingSlot);
    if (bookingSlot && !sameBookingSlot(bookingSlot, existingDoc.bookingSlot)) {
      // Check new slot availability before switching
      await checkSlotAvailability(
        bookingSlot,
        numberOfPlants || existingDoc.numberOfPlants
      );

      const slotWrites = [];
      if (previousSlotId) {
        slotWrites.push(
          updateSlot(existingDoc.bookingSlot, existingDoc.numberOfPlants, "add")
        );
      }
      slotWrites.push(
        updateSlot(
          bookingSlot,
          numberOfPlants || existingDoc.numberOfPlants,
          "subtract"
        )
      );
      await Promise.all(slotWrites);
    } else if (numberOfPlants && previousSlotId) {
      const quantityDifference =
        Number(numberOfPlants) - Number(existingDoc.numberOfPlants || 0);
      if (quantityDifference > 0) {
        // Only check availability if increasing quantity
        await checkSlotAvailability(
          existingDoc.bookingSlot,
          quantityDifference
        );
      }

      if (quantityDifference !== 0) {
        await updateSlot(
          existingDoc.bookingSlot,
          Math.abs(quantityDifference),
          quantityDifference < 0 ? "add" : "subtract"
        );
      }
    }
  } catch (error) {
    throw new AppError(
      error.message || "Failed to update booking slots",
      error.statusCode || 500
    );
  }
};

const updateOneNestedData = (Model, modelName) =>
  catchAsync(async (req, res, next) => {
    const { id, ...updateData } = req.body;

    // Find the document by ID
    let doc = await Model.findById(id);

    if (!doc) {
      return next(new AppError(`No document found with that ID`, 404));
    }

    // Update nested properties based on updateData keys
    for (let key in updateData) {
      doc[key] = updateData[key];
    }

    // Save the updated document
    doc = await doc.save();

    const response = generateResponse(
      "Success",
      `${modelName} updated successfully`,
      doc,
      undefined
    );

    return res.status(200).json(response);
  });

const updateOneAndPushElement = (Model, modelName) =>
  catchAsync(async (req, res, next) => {
    const { id, paymentAmount } = req.body;

    const updateObj = { ...req.body };

    if (paymentAmount !== undefined) {
      const paymentRow = {
        paidAmount: paymentAmount,
        paymentStatus: "PENDING",
        paymentDate: new Date(),
        modeOfPayment: "",
      };
      sanitizePaymentArrayForOrder([paymentRow], {});
      updateObj.$push = { payment: paymentRow };
    }

    const doc = await Model.findByIdAndUpdate(id, updateObj, {
      new: true,
      runValidators: true,
    });

    if (!doc) {
      return next(new AppError(`No ${modelName} found with that ID`, 404));
    }

    const response = generateResponse(
      "Success",
      `${modelName} updated successfully`,
      doc,
      undefined
    );

    return res.status(200).json(response);
  });

const deleteOne = (Model, modelName) =>
  catchAsync(async (req, res, next) => {
    if (modelName === "Order" && req.body.id) {
      const existing = await Model.findById(req.body.id).populate([
        { path: "farmer", select: "name village mobileNumber" },
        { path: "plantName", select: "name" },
        { path: "salesPerson", select: "name jobTitle" },
      ]);
      if (!existing) {
        return next(new AppError("No document found with that ID", 404));
      }
      try {
        await archiveFarmerPlantOrderBeforeDelete(existing, req.user?._id);
      } catch (archErr) {
        console.error("FarmerPlantOrderArchive failed:", archErr);
      }
      await Model.findByIdAndDelete(req.body.id);
    } else {
      const doc = await Model.findByIdAndDelete(req.body.id);
      if (!doc) {
        return next(new AppError("No document found with that ID", 404));
      }
    }

    const response = generateResponse(
      "Success",
      `${modelName} deleted successfully`,
      undefined,
      undefined
    );

    return res.status(204).json(response);
  });

const getOne = (Model, modelName, popOptions) =>
  catchAsync(async (req, res, next) => {
    let query = Model.findById(req.params.id);
    if (popOptions) query = query.populate(popOptions);
    const doc = await query;

    if (!doc) {
      return next(new AppError("No document found with that ID", 404));
    }

    const response = generateResponse(
      "Success",
      `${modelName} found successfully`,
      doc,
      undefined
    );

    return res.status(200).json(response);
  });

const getAll = (Model, modelName) =>
  catchAsync(async (req, res, next) => {
    // Accept 'q' as an alias for 'search' to support clients sending 'q'
    if (req.query) {
      if ("q" in req.query) {
        if (req.query.q && !req.query.search) {
          req.query.search = req.query.q;
        }
        // Remove 'q' so it doesn't accidentally become a Mongo filter when empty
        delete req.query.q;
      }
      // Remove any empty-string query params to avoid accidental filtering
      Object.keys(req.query).forEach((k) => {
        if (req.query[k] === "") delete req.query[k];
      });
    }
    // GET /order/getOrders: when searching, relax date/slot/location filters so matches aren't
    // over-constrained — but keep tab-scoping params (ready_for_dispatch, status, dispatched)
    // and sales/dealer attribution so "All sales & dealers" still applies with search.
    if (modelName === "Order" && req.query) {
      const searchTrimmed =
        req.query.search != null ? String(req.query.search).trim() : "";
      if (searchTrimmed) {
        [
          "startDate",
          "endDate",
          "dateRangeField",
          "plantId",
          "subtypeId",
          "slotId",
          "monthName",
          "startDay",
          "endDay",
          "village",
          "district",
          "taluka",
          "includePastDueBeyondRange",
          "orderIds",
        ].forEach((k) => {
          delete req.query[k];
        });
      }
    }
    if (modelName !== "Order") {
      let filter = {};

      let query = Model.find(filter);
      const pageRaw = parseInt(req.query.page, 10);
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
      const limitRaw = parseInt(req.query.limit, 10);
      const limitUncapped = Number.isFinite(limitRaw) && limitRaw >= 1 ? limitRaw : 50;
      const limit = Math.min(200, limitUncapped);

      const features = new APIFeatures(query, { ...req.query, page, limit }, modelName)
        .filter()
        .sort()
        .limitFields();

      const total = await Model.countDocuments(features.query.getFilter());
      features.paginate();

      const doc = await features.query.lean();

      const transformedDoc = doc.map((item) => {
        const { _id, ...rest } = item;
        return { id: _id, _id: _id, ...rest };
      });

      const totalPages = Math.ceil(total / limit) || 1;
      const hasNextPage = page < totalPages;
      const nextPage = hasNextPage ? page + 1 : null;
      const hasPrevPage = page > 1;
      const prevPage = hasPrevPage ? page - 1 : null;

      const payload =
        modelName === "Farmer"
          ? {
              farmers: transformedDoc,
              pagination: {
                page,
                limit,
                total,
                totalPages,
                hasNextPage,
                nextPage,
                hasPrevPage,
                prevPage,
              },
            }
          : transformedDoc;

      const response = generateResponse(
        "Success",
        `${modelName} found successfully`,
        payload,
        undefined
      );

      return res.status(200).json(response);
    }

    const hasPaginationParams =
      Object.prototype.hasOwnProperty.call(req.query || {}, "page") ||
      Object.prototype.hasOwnProperty.call(req.query || {}, "limit");

    const {
      sortKey: sortKeyRaw = "createdAt",
      sortOrder: sortOrderRaw = "desc",
      search,
      startDate,
      endDate,
      dispatched = false, // New parameter
      salesPerson, // Added salesPerson parameter
      dealer, // Added dealer parameter (legacy: filters salesPerson)
      orderDealer, // Dealer-account orders: match order.dealer (admin MIS drawer)
      village, // Added village parameter
      district, // Added district parameter
      taluka, // Taluka filter (matches farmer.taluka / farmer.talukaName)
      page: pageQuery,
      limit: limitQuery,
      status: statusRaw,
      slotId, // Add this to handle the slotId filtering case
      monthName, // For slot date validation
      startDay, // For slot date validation
      endDay, // For slot date validation
      farmReady, // New parameter to filter orders with farm ready date
      ready_for_dispatch, // New parameter to filter orders ready for dispatch
      plantId, // Filter by plant
      subtypeId, // Filter by plant subtype
      orderIds, // NEW: Filter by specific order IDs
      includePastDueBeyondRange, // true: delivery in [start,end] OR delivery before start (older past-due backlog)
      dateRangeField, // "booking" | "delivery" — which date field startDate/endDate apply to (defaults: booking when dispatched=false, delivery when dispatched=true)
      needsDispatch: needsDispatchRaw, // "true" = PENDING,ACCEPTED,ASSIGNED,FARM_READY,READY_FOR_DISPATCH
      expectedNursery, // Filter by nursery site code (RB, GH, …)
      showonly, // When truthy: restrict ANY role (incl. DISPATCH_MANAGER/ADMIN) to only orders where salesPerson === req.user._id
      exportAll: exportAllRaw, // "true" = full export (no 500 cap; skip early pagination)
      unsown, // "true" = accepted sowing plants that are not sowingDone
    } = req.query;

    const exportAll = String(exportAllRaw ?? "") === "true";

    const statusTokensUpper = resolveOrderStatusTokens(needsDispatchRaw, statusRaw);

    /** Resolve MongoDB field for order date-range filtering. */
    const resolveOrderDateRangeField = () => {
      const f = String(dateRangeField || "")
        .toLowerCase()
        .trim();
      if (f === "booking" || f === "orderbooking" || f === "order_booking") {
        return "orderBookingDate";
      }
      if (f === "delivery") {
        return "deliveryDate";
      }
      // Defaults preserve previous behavior
      return String(dispatched) === "true" ? "deliveryDate" : "orderBookingDate";
    };
    const orderDateRangeMongoField = resolveOrderDateRangeField();

    /** FARM_READY-only status list: skip date window (farm-ready tab parity when status=FARM_READY only). */
    const skipOrderDateRangeForFarmReadyOnlyStatus =
      statusTokensUpper.length > 0 &&
      statusTokensUpper.every((s) => s === "FARM_READY");

    /** When searching, farm-ready filter must run *after* orderId/name match (see deferred $match below). */
    const searchTrimmedEarly =
      search != null ? String(search).trim() : "";
    const deferFarmReadyFilterAfterSearch =
      searchTrimmedEarly.length > 0 && farmReady === "true";

    /** `farmReady=true`: ignore start/end & dispatched/undispatched/search date windows (still apply farm-ready $match). */
    const farmReadyParamIgnoresOrderDateFilters = farmReady === "true";

    const ORDER_LIST_SORT_FIELDS = new Set([
      "createdAt",
      "updatedAt",
      "deliveryDate",
      "orderBookingDate",
      "orderId",
      "orderStatus",
      "farmReadyEnteredAt",
      "readyForDispatchEnteredAt",
      "dispatchTargetDate",
      "dispatchTargetDateSort",
    ]);
    const sortKey = ORDER_LIST_SORT_FIELDS.has(String(sortKeyRaw))
      ? String(sortKeyRaw)
      : "createdAt";
    const sortOrderNorm = String(sortOrderRaw || "desc").toLowerCase();

    const ORDER_GET_MAX_LIMIT = exportAll ? 200000 : 500;
    const pageParsed = parseInt(pageQuery, 10);
    const limitParsed = parseInt(limitQuery, 10);
    const page = Number.isFinite(pageParsed) && pageParsed >= 1 ? pageParsed : 1;
    const limitUncapped = Number.isFinite(limitParsed) && limitParsed >= 1 ? limitParsed : 100;
    const limit = Math.min(limitUncapped, ORDER_GET_MAX_LIMIT);
    const order = sortOrderNorm === "desc" ? -1 : 1;
    const skip = (page - 1) * limit;

    const sortByDeliveryOnReadyTab =
      ready_for_dispatch === "true" &&
      String(req.query.sortByDelivery ?? "").toLowerCase() === "true";
    /** FIFO: when listing only FARM_READY, legacy clients send delivery/booking sort — use first transition time instead. */
    let effectiveSortKey = sortKey;
    let effectiveOrder = order;
    if (
      skipOrderDateRangeForFarmReadyOnlyStatus &&
      (sortKey === "deliveryDate" || sortKey === "orderBookingDate")
    ) {
      effectiveSortKey = "farmReadyEnteredAt";
      effectiveOrder = 1;
    }

    const sortByTargetOnReadyTab =
      ready_for_dispatch === "true" &&
      (sortKey === "dispatchTargetDate" || sortKey === "dispatchTargetDateSort");

    /** Default ready tab: FIFO by readyForDispatchEnteredAt (22 → 23 → 24), past-due rows last. */
    let readyDispatchFifoSort = false;

    if (ready_for_dispatch === "true") {
      if (sortByDeliveryOnReadyTab) {
        effectiveSortKey = "deliveryDate";
      } else if (sortByTargetOnReadyTab) {
        effectiveSortKey = "dispatchTargetDateSort";
        effectiveOrder = 1;
      } else {
        readyDispatchFifoSort = true;
        effectiveSortKey = "readyForDispatchEnteredAt";
        effectiveOrder = 1;
      }
    }

    const { start: todayIstStart } = istTodayBounds();
    const readyDispatchPastDueRankExpr = {
      $let: {
        vars: { todayStart: { $literal: todayIstStart } },
        in: {
          $cond: [
            {
              $or: [
                {
                  $lt: [
                    {
                      $convert: {
                        input: "$dispatchTargetDate",
                        to: "date",
                        onError: null,
                        onNull: null,
                      },
                    },
                    "$$todayStart",
                  ],
                },
                {
                  $lt: [
                    {
                      $convert: {
                        input: "$deliveryDate",
                        to: "date",
                        onError: null,
                        onNull: null,
                      },
                    },
                    "$$todayStart",
                  ],
                },
              ],
            },
            1,
            0,
          ],
        },
      },
    };

    const dispatchTargetDateSortExpr = {
      $convert: {
        input: { $ifNull: ["$dispatchTargetDate", "$deliveryDate"] },
        to: "date",
        onError: null,
        onNull: null,
      },
    };

    /** Far-future sentinel so ascending sort places rows with no usable timestamp last. */
    const farmReadyFifoUnknownDate = new Date("9999-12-31T23:59:59.999Z");
    /**
     * @param {string} targetStatus
     * @param {unknown} dateFallbackFields $ifNull chain when statusChanges has no match
     * @param {{ pick?: "min"|"max", unknownDate?: Date|null }} opts
     */
    const statusEnteredAtExpr = (
      targetStatus,
      dateFallbackFields,
      { pick = "min", unknownDate = farmReadyFifoUnknownDate } = {}
    ) => {
      const useMax = pick === "max";
      const fallbackIfNull = Array.isArray(dateFallbackFields)
        ? { $ifNull: dateFallbackFields }
        : dateFallbackFields;
      const convertedFromHistoryOrFallback = {
        $convert: {
          input: { $ifNull: ["$$fromHistory", fallbackIfNull] },
          to: "date",
          onError: null,
          onNull: null,
        },
      };
      const datedValue =
        unknownDate === null
          ? convertedFromHistoryOrFallback
          : {
              $ifNull: [
                convertedFromHistoryOrFallback,
                { $literal: unknownDate },
              ],
            };

      return {
        $let: {
          vars: {
            fromHistory: {
              $let: {
                vars: {
                  dates: {
                    $filter: {
                      input: {
                        $map: {
                          input: {
                            $filter: {
                              input: { $ifNull: ["$statusChanges", []] },
                              as: "sc",
                              cond: { $eq: ["$$sc.newStatus", targetStatus] },
                            },
                          },
                          as: "entry",
                          in: {
                            $convert: {
                              input: {
                                $ifNull: [
                                  "$$entry.createdAt",
                                  "$$entry.changedAt",
                                  { $toDate: "$$entry._id" },
                                ],
                              },
                              to: "date",
                              onError: null,
                              onNull: null,
                            },
                          },
                        },
                      },
                      as: "d",
                      cond: { $ne: ["$$d", null] },
                    },
                  },
                },
                in: {
                  $cond: [
                    { $gt: [{ $size: "$$dates" }, 0] },
                    {
                      $reduce: {
                        input: "$$dates",
                        initialValue: null,
                        in: {
                          $cond: [
                            { $eq: ["$$value", null] },
                            "$$this",
                            {
                              $cond: [
                                useMax
                                  ? { $gt: ["$$this", "$$value"] }
                                  : { $lt: ["$$this", "$$value"] },
                                "$$this",
                                "$$value",
                              ],
                            },
                          ],
                        },
                      },
                    },
                    null,
                  ],
                },
              },
            },
          },
          in: datedValue,
        },
      };
    };

    const farmReadyEnteredAtExpr = statusEnteredAtExpr(
      "FARM_READY",
      ["$farmReadyDate", "$updatedAt", "$createdAt"],
      { pick: "min", unknownDate: farmReadyFifoUnknownDate }
    );

    /** Latest READY_FOR_DISPATCH transition — never use dispatchTargetDate (that is Aaj/Udya plan, not queue entry time). */
    const readyForDispatchEnteredAtExpr = statusEnteredAtExpr(
      "READY_FOR_DISPATCH",
      ["$updatedAt", "$createdAt"],
      { pick: "max", unknownDate: null }
    );

    const orderListSortSpec = () => {
      if (readyDispatchFifoSort) {
        return {
          readyDispatchPastDueRank: 1,
          readyForDispatchEnteredAt: 1,
          orderId: 1,
        };
      }
      const spec = { [effectiveSortKey]: effectiveOrder };
      if (
        effectiveSortKey === "readyForDispatchEnteredAt" ||
        effectiveSortKey === "farmReadyEnteredAt" ||
        effectiveSortKey === "dispatchTargetDateSort"
      ) {
        spec.orderId = 1;
      }
      return spec;
    };

    // Build the aggregation pipeline
    const pipeline = [];
    /** When true, $sort/$skip/$limit run before $lookups so joins only touch one page of orders. */
    let earlyPaginateInserted = false;
    /** Search + page/limit: paginate after farmer/text $match, before plant/user lookups (same idea). */
    let searchEarlyPaginateInserted = false;

    // Filter by specific order IDs if provided
    if (orderIds) {
      const orderIdArray = orderIds.split(',').map(id => new mongoose.Types.ObjectId(id.trim()));
      pipeline.push({
        $match: {
          _id: { $in: orderIdArray },
        },
      });
    }

    const slotStatScope = String(req.query?.slotStatScope ?? "")
      .trim()
      .toLowerCase();

    const slotWindowListQuery =
      Boolean(slotId && monthName && startDay && endDay);
    let prefetchedBookingSlotDetails = null;
    if (slotWindowListQuery) {
      prefetchedBookingSlotDetails = await getBookingSlotDetailsForOrderList({
        slotId,
        monthName,
        startDay,
        endDay,
      });
      if (!prefetchedBookingSlotDetails) {
        const plantTotalsEmpty =
          modelName === "Order" &&
          String(req.query?.plantTotals ?? "") === "true";
        const emptyPayload = {
          data: [],
          total: 0,
          totalPages: 0,
          currentPage: page,
          limit: hasPaginationParams ? limit : 0,
          hasPaginationParams,
        };
        if (plantTotalsEmpty) {
          emptyPayload.totalPlantsSum = 0;
        }
        return res.status(200).json(
          generateResponse(
            "Success",
            `${modelName} found successfully`,
            emptyPayload,
            undefined
          )
        );
      }
    }

    // Special case for slotId filtering
    if (slotId) {
      const slotOid = new mongoose.Types.ObjectId(slotId);
      const slotDeliveryRange =
        startDay && endDay ? slotWindowToDeliveryUtcRange({ startDay, endDay }) : null;
      const slotStatUsesDeliveryWindow =
        slotDeliveryRange &&
        [
          "booked",
          "dispatched",
          "dispatched_native",
          "dispatched_rolled",
          "dispatched_other",
          "dispatched_all",
          "remaining",
          "remaining_native",
          "remaining_rolled",
        ].includes(slotStatScope);

      if (slotStatUsesDeliveryWindow) {
        pipeline.push({
          $match: {
            deliveryDate: {
              $gte: slotDeliveryRange.start,
              $lte: slotDeliveryRange.end,
            },
          },
        });
      } else {
        pipeline.push({
          $match: {
            bookingSlot: slotOid,
          },
        });
      }

      // Slot stat tiles: same order scope as slotDispatchStats on GET slots
      if (slotStatScope || statusTokensUpper.length > 0) {
        pipeline.push({
          $match: {
            $or: [
              { quotaSource: { $ne: "dealer" } },
              { quotaSource: { $exists: false } },
            ],
          },
        });
      }

      if (slotStatScope === "booked") {
        pipeline.push({
          $match: {
            orderStatus: {
              $nin: ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"],
            },
            $nor: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
            ],
          },
        });
      } else if (slotStatScope === "dispatched" || slotStatScope === "dispatched_native") {
        pipeline.push({
          $match: {
            orderStatus: { $in: ["DISPATCHED", "COMPLETED"] },
            $nor: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
            ],
          },
        });
      } else if (slotStatScope === "dispatched_rolled") {
        pipeline.push({
          $match: {
            orderStatus: { $in: ["DISPATCHED", "COMPLETED"] },
            $or: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
            ],
          },
        });
      } else if (slotStatScope === "dispatched_all") {
        pipeline.push({
          $match: { orderStatus: { $in: ["DISPATCHED", "COMPLETED"] } },
        });
      } else if (slotStatScope === "dispatched_other") {
        pipeline.push({
          $match: {
            orderStatus: { $in: ["DISPATCHED", "COMPLETED"] },
            $or: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
              { dispatchedFromAnotherSlot: true },
            ],
          },
        });
      } else if (slotStatScope === "remaining") {
        // Same status set as the slot card (slotDispatchStats.getRemainingToDispatchQty)
        // so the list always adds up to the number on the card.
        pipeline.push({
          $match: {
            orderStatus: { $in: SOWING_GAP_PIPELINE_STATUSES },
          },
        });
      } else if (slotStatScope === "remaining_native") {
        pipeline.push({
          $match: {
            orderStatus: { $in: SOWING_GAP_PIPELINE_STATUSES },
            $nor: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
            ],
          },
        });
      } else if (slotStatScope === "remaining_rolled") {
        pipeline.push({
          $match: {
            orderStatus: { $in: SOWING_GAP_PIPELINE_STATUSES },
            $or: [
              { pastDueSlotRollover: true },
              { pastDueSlotRolloverAt: { $exists: true, $ne: null } },
            ],
          },
        });
      } else if (statusTokensUpper.length > 0) {
        pipeline.push({
          $match: { orderStatus: { $in: statusTokensUpper } },
        });
      }
    } else {
      // Role-based filtering for non-admin users
      if (req.user) {
        const userRole = req.user.role;
        const userJobTitle = req.user.jobTitle;
        const userId = req.user._id;

        // showonly=true: caller explicitly requests "my orders only" — applies to every role,
        // including DISPATCH_MANAGER / ADMIN who would otherwise see all orders.
        if (showonly === "true" || showonly === true) {
          pipeline.push({ $match: { salesPerson: userId } });
        } else {
          // Apply role-based filtering based on jobTitle (not role)
          // Exception: DISPATCH_MANAGER can see all orders (especially for ready_for_dispatch view)
          if (userJobTitle === 'SALES') {
            // SALES users can only see orders assigned to them
            pipeline.push({
              $match: { salesPerson: userId }
            });
          } else if (userJobTitle === 'DEALER') {
            // DEALER users: rows may be tied as dealer and/or salesPerson (legacy / hybrid accounts)
            pipeline.push({
              $match: {
                $or: [
                  { dealer: userId },
                  { salesPerson: userId },
                ],
              },
            });
          }
          // SUPER_ADMIN, ADMIN, OFFICE_ADMIN, DISPATCH_MANAGER can see all orders (no filtering)
        }
      }

      // Apply salesPerson filter if present (for admin users).
      // Skip when a DEALER is already scoped by role $or above — an extra salesPerson-only
      // match would hide orders linked only via order.dealer.
      if (salesPerson && mongoose.Types.ObjectId.isValid(salesPerson)) {
        const salesOid = new mongoose.Types.ObjectId(salesPerson);
        const dealerSelfSalesPerson =
          req.user?.jobTitle === "DEALER" &&
          req.user?._id &&
          String(salesOid) === String(req.user._id);
        if (!dealerSelfSalesPerson) {
          pipeline.push({
            $match: { salesPerson: salesOid },
          });
        }
      }

      // `orderDealer` — dealer orders where order.dealer is this user (admin MIS).
      if (orderDealer && mongoose.Types.ObjectId.isValid(orderDealer)) {
        pipeline.push({
          $match: {
            dealerOrder: true,
            dealer: new mongoose.Types.ObjectId(orderDealer),
          },
        });
      } else if (dealer && mongoose.Types.ObjectId.isValid(dealer)) {
        // Admin / dispatch "dealer" picker: match orders attributed as salesPerson OR dealer.
        // DEALER role sending dealer=<self> is skipped — role-based $or already applies.
        const dealerOid = new mongoose.Types.ObjectId(dealer);
        const dealerSelfOnly =
          req.user?.jobTitle === "DEALER" &&
          req.user?._id &&
          String(dealerOid) === String(req.user._id);
        if (!dealerSelfOnly) {
          pipeline.push({
            $match: {
              $or: [{ salesPerson: dealerOid }, { dealer: dealerOid }],
            },
          });
        }
      }

      if (expectedNursery) {
        const nurseryCode = String(expectedNursery).trim().toUpperCase();
        if (nurseryCode) {
          pipeline.push({
            $match: { expectedNursery: nurseryCode },
          });
        }
      }

      // Apply ready for dispatch filter if present - returns all READY_FOR_DISPATCH orders
      // This should be checked BEFORE status filter to avoid conflicts
      // Ready for dispatch means: orderStatus is READY_FOR_DISPATCH
      if (ready_for_dispatch === "true") {
        const readyForDispatchMatch = {
          orderStatus: "READY_FOR_DISPATCH"
        };
        
        pipeline.push({
          $match: readyForDispatchMatch,
        });
        
        console.log(`[Ready for Dispatch Filter] Looking for orders with:`);
        console.log(`  - orderStatus: "READY_FOR_DISPATCH"`);
      } else if (statusTokensUpper.length > 0) {
        // Status + date range are merged below when both apply (multi-status + booking dates).
        // If there is no date window, apply status-only match here.
        const willApplyDateWindow =
          searchTrimmedEarly.length === 0 &&
          startDate &&
          endDate &&
          dispatched === "false" &&
          !skipOrderDateRangeForFarmReadyOnlyStatus &&
          !farmReadyParamIgnoresOrderDateFilters;

        if (!willApplyDateWindow) {
          pipeline.push({
            $match: { orderStatus: { $in: statusTokensUpper } },
          });
        }
      }

      // Apply farm ready filter if present
      // When status is only FARM_READY, skip this block (status filter already applies).
      // `farmReady=true`: always relaxed OR — orderStatus FARM_READY OR farmReadyDate set — no date windows here.
      if (
        farmReady === "true" &&
        !skipOrderDateRangeForFarmReadyOnlyStatus &&
        !deferFarmReadyFilterAfterSearch
      ) {
        pipeline.push({
          $match: {
            $or: [
              { orderStatus: "FARM_READY" },
              { farmReadyDate: { $exists: true, $ne: null } },
            ],
          },
        });
      }

      // Apply Date range filtering only when there is no active search text (search ignores date params)
      if (
        searchTrimmedEarly.length === 0 &&
        startDate &&
        endDate &&
        dispatched === "false" &&
        !skipOrderDateRangeForFarmReadyOnlyStatus &&
        !farmReadyParamIgnoresOrderDateFilters
      ) {
        const start = parseOrderListDateDdMmYyyy(startDate, false);
        const end = parseOrderListDateDdMmYyyy(endDate, true);
        const usePastDueOr =
          includePastDueBeyondRange === "true" &&
          orderDateRangeMongoField === "deliveryDate";

        if (
          statusTokensUpper.length > 0 &&
          !usePastDueOr
        ) {
          const combined = buildOrderStatusDateMatch(statusTokensUpper, {
            field: orderDateRangeMongoField,
            start,
            end,
          });
          if (combined) pipeline.push({ $match: combined });
        } else if (usePastDueOr) {
          pipeline.push({
            $match: {
              $or: [
                { deliveryDate: { $gte: start, $lte: end } },
                { deliveryDate: { $lt: start } },
              ],
            },
          });
          if (statusTokensUpper.length > 0) {
            pipeline.push({
              $match: { orderStatus: { $in: statusTokensUpper } },
            });
          }
        } else {
          pipeline.push({
            $match: { [orderDateRangeMongoField]: { $gte: start, $lte: end } },
          });
        }
      }
    }

    // Plant/subtype scope — required for slot stat tiles (delivery-window cohort matches GET slots).
    if (plantId) {
      if (!mongoose.Types.ObjectId.isValid(plantId)) {
        throw new AppError("Invalid plantId provided", 400);
      }
      pipeline.push({
        $match: { plantName: new mongoose.Types.ObjectId(plantId) },
      });
    }

    if (subtypeId) {
      if (!mongoose.Types.ObjectId.isValid(subtypeId)) {
        throw new AppError("Invalid subtypeId provided", 400);
      }
      pipeline.push({
        $match: { plantSubtype: new mongoose.Types.ObjectId(subtypeId) },
      });
    }

    // Dispatched orders: date range on order document (apply before heavy $lookups; same logic as legacy late-stage match)
    if (
      dispatched === "true" &&
      searchTrimmedEarly.length === 0 &&
      startDate &&
      endDate &&
      ready_for_dispatch !== "true" &&
      !skipOrderDateRangeForFarmReadyOnlyStatus &&
      !farmReadyParamIgnoresOrderDateFilters
    ) {
      const startD = parseOrderListDateDdMmYyyy(startDate, false);
      const endD = parseOrderListDateDdMmYyyy(endDate, true);

      const usePastDueOr =
        includePastDueBeyondRange === "true" &&
        orderDateRangeMongoField === "deliveryDate";

      if (usePastDueOr) {
        pipeline.push({
          $match: {
            $or: [
              { deliveryDate: { $gte: startD, $lte: endD } },
              { deliveryDate: { $lt: startD } },
            ],
          },
        });
      } else {
        pipeline.push({
          $match: {
            [orderDateRangeMongoField]: {
              $gte: startD,
              $lte: endD,
            },
          },
        });
      }
    }

    // Unsown tab: ACCEPTED sowing-plant orders that are not yet sowingDone.
    // PENDING never belongs here (not accepted → not need-sow).
    // Lookup stays before pagination so the tab count matches the list.
    if (String(unsown) === "true") {
      pipeline.push(
        {
          $lookup: {
            from: "plantcms",
            let: { plantId: "$plantName" },
            pipeline: [
              { $match: { $expr: { $eq: ["$_id", "$$plantId"] } } },
              { $project: { sowingAllowed: 1 } },
            ],
            as: "_unsownPlant",
          },
        },
        {
          $match: {
            orderStatus: { $in: ["ACCEPTED", "ASSIGNED"] },
            $expr: { $ne: [{ $ifNull: ["$sowingDone", false] }, true] },
            dealerOrder: { $ne: true },
            "_unsownPlant.sowingAllowed": true,
          },
        },
        { $unset: "_unsownPlant" }
      );
    }

    const canEarlyPaginate =
      !exportAll &&
      hasPaginationParams &&
      searchTrimmedEarly.length === 0 &&
      !village &&
      !district &&
      !taluka;

    if (effectiveSortKey === "farmReadyEnteredAt") {
      pipeline.push({
        $addFields: { farmReadyEnteredAt: farmReadyEnteredAtExpr },
      });
    }

    if (readyDispatchFifoSort) {
      pipeline.push({
        $addFields: {
          readyForDispatchEnteredAt: readyForDispatchEnteredAtExpr,
          readyDispatchPastDueRank: readyDispatchPastDueRankExpr,
        },
      });
    } else if (effectiveSortKey === "readyForDispatchEnteredAt") {
      pipeline.push({
        $addFields: { readyForDispatchEnteredAt: readyForDispatchEnteredAtExpr },
      });
    }

    if (effectiveSortKey === "dispatchTargetDateSort") {
      pipeline.push({
        $addFields: { dispatchTargetDateSort: dispatchTargetDateSortExpr },
      });
    }

    if (canEarlyPaginate) {
      pipeline.push(
        { $sort: orderListSortSpec() },
        { $skip: skip },
        { $limit: parseInt(limit, 10) }
      );
      earlyPaginateInserted = true;
    }

    // Search filtering (ignore whitespace-only `search`)
    const searchTrimmed = search ? String(search).trim() : "";
    if (searchTrimmed) {
      appendOrderSearchPipelineStages(pipeline, searchTrimmed);
      // Search + farmReady: match "farm ready" in UI sense (status or dated), after orderId/name match
      if (deferFarmReadyFilterAfterSearch) {
        pipeline.push({
          $match: {
            $or: [
              { orderStatus: "FARM_READY" },
              { farmReadyDate: { $exists: true, $ne: null } },
            ],
          },
        });
      }
    } else {
      pipeline.push({
        $lookup: {
          from: "farmers",
          localField: "farmer",
          foreignField: "_id",
          as: "farmer",
        },
      });
    }

    // Apply village / district / taluka filters after farmer lookup (same as FarmerOrdersTable params)
    if (village || district || taluka) {
      const locClauses = [];
      if (village) {
        locClauses.push({ "farmer.village": new RegExp(escapeRegex(village), "i") });
      }
      if (district) {
        const dr = new RegExp(escapeRegex(district), "i");
        locClauses.push({
          $or: [
            { "farmer.district": dr },
            { "farmer.districtName": dr },
          ],
        });
      }
      if (taluka) {
        const tr = new RegExp(escapeRegex(taluka), "i");
        locClauses.push({
          $or: [
            { "farmer.taluka": tr },
            { "farmer.talukaName": tr },
          ],
        });
      }
      pipeline.push({
        $match: locClauses.length === 1 ? locClauses[0] : { $and: locClauses },
      });
    }

    // Export skips tray, history, dispatch, and plant-slot joins, and skips the second count query.
    if (exportAll && modelName === "Order") {
      appendFastOrderExportStages(pipeline, {
        sort: orderListSortSpec(),
        limit,
      });
      const exportRows = await Model.aggregate(pipeline).allowDiskUse(true);
      const exportData = exportRows.map((item) => {
        const { _id, ...rest } = item;
        return { id: _id, _id, ...rest };
      });
      return res.status(200).json(
        generateResponse("Success", `${modelName} found successfully`, {
          data: exportData,
          total: exportData.length,
          totalPages: 1,
          currentPage: 1,
          limit,
          hasPaginationParams,
        })
      );
    }

    // Common lookups for both normal queries and slotId queries
    // Only do the farmer lookup if we haven't done it already
    if (!pipeline.some((p) => p.$lookup && p.$lookup.from === "farmers")) {
      pipeline.push({
        $lookup: {
          from: "farmers",
          localField: "farmer",
          foreignField: "_id",
          as: "farmer",
        },
      });
    }

    // Search + pagination: paginate here so plant/users/dispatch $lookups and $project run on ~`limit` docs only.
    // (Previously $sort/$skip/$limit ran after all joins — very slow on large status sets e.g. DISPATCHED + name search.)
    if (!exportAll && searchTrimmed && hasPaginationParams) {
      pipeline.push(
        { $sort: orderListSortSpec() },
        { $skip: skip },
        { $limit: parseInt(limit, 10) }
      );
      searchEarlyPaginateInserted = true;
    }

    // Lookup related data
    pipeline.push(
      {
        $lookup: {
          from: "plantcms",
          localField: "plantName",
          foreignField: "_id",
          as: "plantName",
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "salesPerson",
          foreignField: "_id",
          as: "salesPerson",
        },
      },
      {
        $lookup: {
          from: "trays", // Add lookup for cavity/tray
          localField: "cavity",
          foreignField: "_id",
          as: "cavityDetails",
        },
      },
      // Additional lookup for user references in status changes
      {
        $lookup: {
          from: "users",
          localField: "statusChanges.changedBy",
          foreignField: "_id",
          as: "statusChangeUsers",
        },
      },
      // Additional lookup for user references in farm ready date changes
      {
        $lookup: {
          from: "users",
          localField: "farmReadyDateChanges.changedBy",
          foreignField: "_id",
          as: "farmReadyDateChangeUsers",
        },
      },
      // Additional lookup for user references in order edit history
      {
        $lookup: {
          from: "users",
          localField: "orderEditHistory.changedBy",
          foreignField: "_id",
          as: "orderEditHistoryUsers",
        },
      },
      // Additional lookup for user references in dispatch history
      {
        $lookup: {
          from: "users",
          localField: "dispatchHistory.processedBy",
          foreignField: "_id",
          as: "dispatchHistoryUsers",
        },
      },
      // Additional lookup for dispatch references in dispatch history
      {
        $lookup: {
          from: "dispatches",
          localField: "dispatchHistory.dispatchId",
          foreignField: "_id",
          as: "dispatchHistoryDispatches",
        },
      },
      // Additional lookup for user references in call history
      {
        $lookup: {
          from: "users",
          localField: "callHistory.calledBy",
          foreignField: "_id",
          as: "callHistoryUsers",
        },
      }
    );

    // Slot-week drill-down: slot metadata resolved once (indexed find) — not per-order plantslots unwind.
    if (prefetchedBookingSlotDetails) {
      pipeline.push({
        $addFields: {
          bookingSlotDetails: { $literal: prefetchedBookingSlotDetails },
        },
      });
    } else {
      // Sowing-allowed plants read sowingentries, so they skip plantslots.
      pipeline.push(...orderListBookingSlotStages());
    }

    // Enrich plantSubtype details (name and ID)
    pipeline.push({
      $set: {
        plantSubtypeDetails: {
          $arrayElemAt: [
            {
              $filter: {
                input: { $arrayElemAt: ["$plantName.subtypes", 0] },
                as: "subtype",
                cond: { $eq: ["$$subtype._id", "$plantSubtype"] },
              },
            },
            0,
          ],
        },
      },
    });

    /**
     * After $project: normal list uses sort + skip + limit; exportAll uses sort only (no pagination cap).
     */
    const lateListStages =
      !earlyPaginateInserted && !searchEarlyPaginateInserted
        ? exportAll
          ? [{ $sort: orderListSortSpec() }]
          : hasPaginationParams
            ? [
                { $sort: orderListSortSpec() },
                { $skip: skip },
                { $limit: parseInt(limit, 10) },
              ]
            : []
        : [];

    // Select required fields at the end
    pipeline.push(
      {
        $project: {
          farmer: {
            $arrayElemAt: [
              {
                $map: {
                  input: "$farmer",
                  as: "farmerData",
                  in: {
                    name: "$$farmerData.name",
                    mobileNumber: "$$farmerData.mobileNumber",
                    village: "$$farmerData.village",
                    taluka: "$$farmerData.taluka",
                    district: "$$farmerData.district",
                    state: "$$farmerData.state",
                    // Added the name fields
                    stateName: "$$farmerData.stateName",
                    districtName: "$$farmerData.districtName",
                    talukaName: "$$farmerData.talukaName",
                    isPremium: { $ifNull: ["$$farmerData.isPremium", false] },
                  },
                },
              },
              0,
            ],
          },
          plantType: {
            id: { $arrayElemAt: ["$plantName._id", 0] },
            name: { $arrayElemAt: ["$plantName.name", 0] },
            sowingAllowed: {
              $ifNull: [{ $arrayElemAt: ["$plantName.sowingAllowed", 0] }, false],
            },
          },
          plantSubtype: {
            id: "$plantSubtypeDetails._id",
            name: "$plantSubtypeDetails.name",
          },
          plantLineItems: { $ifNull: ["$plantLineItems", []] },
          cavity: {
            $let: {
              vars: {
                trayId: {
                  $ifNull: [
                    { $arrayElemAt: ["$cavityDetails._id", 0] },
                    "$cavity",
                  ],
                },
              },
              in: {
                $cond: {
                  if: { $eq: ["$$trayId", null] },
                  then: null,
                  else: {
                    id: "$$trayId",
                    name: { $arrayElemAt: ["$cavityDetails.name", 0] },
                    cavity: { $arrayElemAt: ["$cavityDetails.cavity", 0] },
                    numberPerCrate: {
                      $arrayElemAt: ["$cavityDetails.numberPerCrate", 0],
                    },
                  },
                },
              },
            },
          },
          bookingSlot: "$bookingSlotDetails",
          salesPerson: {
            $arrayElemAt: [
              {
                $map: {
                  input: "$salesPerson",
                  as: "sales",
                  in: {
                    _id: "$$sales._id",
                    name: "$$sales.name",
                    phoneNumber: "$$sales.phoneNumber",
                    jobTitle: "$$sales.jobTitle",
                  },
                },
              },
              0,
            ],
          },
          createdAt: 1,
          orderStatus: 1,
          assignedVehicle: 1,
          sowingPlan: 1,
          sowingDone: { $ifNull: ["$sowingDone", false] },
          sowingDoneAt: 1,
          sowingDoneRequestId: 1,
          sowingCoverSources: 1,
          sowingCoverReversedAt: 1,
          sowingPartialCover: 1,
          leftoverFromIncomplete: { $ifNull: ["$leftoverFromIncomplete", false] },
          sowBatchLinks: 1,
          productMappingId: 1,
          payment: 1,
          numberOfPlants: 1,
          additionalPlants: { $ifNull: ["$additionalPlants", 0] },
          totalPlants: {
            $ifNull: [
              "$totalPlants",
              {
                $add: [
                  { $ifNull: ["$numberOfPlants", 0] },
                  { $ifNull: ["$additionalPlants", 0] }
                ]
              }
            ]
          },
          remainingPlants: 1, // Added field: remaining plants
          returnedPlants: 1, // Return tracking field
          damagedPlants: { $ifNull: ["$damagedPlants", 0] },
          returnReason: 1, // Return reason field
          returnHistory: 1, // Return history field
          currentDispatchId: 1, // Reference to current dispatch
          vehicleLoaded: { $ifNull: ["$vehicleLoaded", false] },
          vehicleLoadedAt: 1,
          vehicleLoadedQuantity: 1,
          whatsappDispatchSendCount: 1,
          /** Manual / legacy DC label; also used when challan PDF should match edited number */
          deliveryChallanInvoiceNumber: 1,
          /** Immutable plant-scoped system DC when fully DISPATCHED */
          officialDeliveryChallanNumber: 1,
          deliveryChallanPdfUrl: 1,
          deliveryChallanPdfGeneratedAt: 1,
          deliveryChallanPdfHistory: 1,
          printAdvanceOnDc: { $ifNull: ["$printAdvanceOnDc", true] },
          orderId: 1,
          rate: 1,
          farmReadyDate: 1,
          orderBookingDate: 1, // Add orderBookingDate to response
          deliveryDate: 1, // Add deliveryDate (specific delivery date) to response
          orderPaymentStatus: 1,
          paymentCompleted: 1,
          dealerOrder: 1,
          dealer: 1, // Add dealer reference
          quotaSource: 1, // Add quota source (dealer/company/none)
          quotaUsed: 1, // Add quota used amount
          walletEntryId: 1, // Add wallet entry reference
          notes: 1,
          orderRemarks: 1, // Keep orderRemarks field as array of strings
          voiceNotes: 1,
          // Added farm ready date change history with user info
          farmReadyDateChanges: {
            $map: {
              input: "$farmReadyDateChanges",
              as: "change",
              in: {
                previousDate: "$$change.previousDate",
                newDate: "$$change.newDate",
                reason: "$$change.reason",
                notes: "$$change.notes",
                createdAt: "$$change.createdAt",
                changedBy: {
                  $cond: {
                    if: "$$change.changedBy",
                    then: {
                      $let: {
                        vars: {
                          userId: { $toString: "$$change.changedBy" }
                        },
                        in: {
                          $let: {
                            vars: {
                              userData: {
                                $arrayElemAt: [
                                  {
                                    $filter: {
                                      input: "$farmReadyDateChangeUsers",
                                      as: "user",
                                      cond: { $eq: [{ $toString: "$$user._id" }, "$$userId"] }
                                    }
                                  },
                                  0
                                ]
                              }
                            },
                            in: {
                              $ifNull: [
                                {
                                  _id: "$$userData._id",
                                  name: "$$userData.name",
                                  phoneNumber: "$$userData.phoneNumber"
                                },
                                { _id: "$$change.changedBy" }
                              ]
                            }
                          }
                        }
                      }
                    },
                    else: null,
                  },
                },
              },
            },
          },
          // Added status change history with user info
          statusChanges: {
            $map: {
              input: "$statusChanges",
              as: "change",
              in: {
                previousStatus: "$$change.previousStatus",
                newStatus: "$$change.newStatus",
                reason: "$$change.reason",
                notes: "$$change.notes",
                changedAt: "$$change.createdAt",
                changedBy: {
                  $cond: {
                    if: "$$change.changedBy",
                    then: {
                      $let: {
                        vars: {
                          userId: { $toString: "$$change.changedBy" }
                        },
                        in: {
                          $let: {
                            vars: {
                              userData: {
                                $arrayElemAt: [
                                  {
                                    $filter: {
                                      input: "$statusChangeUsers",
                                      as: "user",
                                      cond: { $eq: [{ $toString: "$$user._id" }, "$$userId"] }
                                    }
                                  },
                                  0
                                ]
                              }
                            },
                            in: {
                              $ifNull: [
                                {
                                  _id: "$$userData._id",
                                  name: "$$userData.name",
                                  phoneNumber: "$$userData.phoneNumber"
                                },
                                { _id: "$$change.changedBy" }
                              ]
                            }
                          }
                        }
                      }
                    },
                    else: null,
                  },
                },
              },
            },
          },
          // Added delivery change history
          deliveryChanges: {
            $map: {
              input: "$deliveryChanges",
              as: "change",
              in: {
                previousDeliveryDate: "$$change.previousDeliveryDate",
                newDeliveryDate: "$$change.newDeliveryDate",
                reasonForChange: "$$change.reasonForChange",
                changedAt: "$$change.createdAt",
              },
            },
          },
          // Added order edit history with user info
          orderEditHistory: {
            $map: {
              input: { $ifNull: ["$orderEditHistory", []] },
              as: "edit",
              in: {
                field: "$$edit.field",
                previousValue: "$$edit.previousValue",
                newValue: "$$edit.newValue",
                notes: "$$edit.notes",
                createdAt: "$$edit.createdAt",
                changedBy: {
                  $cond: {
                    if: "$$edit.changedBy",
                    then: {
                      $let: {
                        vars: {
                          userId: { $toString: "$$edit.changedBy" }
                        },
                        in: {
                          $let: {
                            vars: {
                              userData: {
                                $arrayElemAt: [
                                  {
                                    $filter: {
                                      input: "$orderEditHistoryUsers",
                                      as: "user",
                                      cond: { $eq: [{ $toString: "$$user._id" }, "$$userId"] }
                                    }
                                  },
                                  0
                                ]
                              }
                            },
                            in: {
                              $ifNull: [
                                {
                                  _id: "$$userData._id",
                                  name: "$$userData.name",
                                  phoneNumber: "$$userData.phoneNumber"
                                },
                                { _id: "$$edit.changedBy" }
                              ]
                            }
                          }
                        }
                      }
                    },
                    else: null,
                  },
                },
              },
            },
          },
          additionalPlantsHistory: { $ifNull: ["$additionalPlantsHistory", []] },
          // Added call history with user info
          callHistory: {
            $map: {
              input: { $ifNull: ["$callHistory", []] },
              as: "call",
              in: {
                date: "$$call.date",
                note: "$$call.note",
                calledBy: {
                  $cond: {
                    if: "$$call.calledBy",
                    then: {
                      $let: {
                        vars: {
                          userId: { $toString: "$$call.calledBy" }
                        },
                        in: {
                          $let: {
                            vars: {
                              userData: {
                                $arrayElemAt: [
                                  {
                                    $filter: {
                                      input: "$callHistoryUsers",
                                      as: "user",
                                      cond: { $eq: [{ $toString: "$$user._id" }, "$$userId"] }
                                    }
                                  },
                                  0
                                ]
                              }
                            },
                            in: {
                              $ifNull: [
                                {
                                  _id: "$$userData._id",
                                  name: "$$userData.name",
                                  phoneNumber: "$$userData.phoneNumber"
                                },
                                { _id: "$$call.calledBy" }
                              ]
                            }
                          }
                        }
                      }
                    },
                    else: null,
                  },
                },
              },
            },
          },
          // Added dispatch history with user and dispatch info
          dispatchHistory: {
            $map: {
              input: { $ifNull: ["$dispatchHistory", []] },
              as: "dispatchEntry",
              in: {
                date: "$$dispatchEntry.date",
                quantity: "$$dispatchEntry.quantity",
                remainingAfterDispatch: "$$dispatchEntry.remainingAfterDispatch",
                dispatchId: "$$dispatchEntry.dispatchId",
                driverName: "$$dispatchEntry.driverName",
                vehicleName: "$$dispatchEntry.vehicleName",
                invoiceNumber: "$$dispatchEntry.invoiceNumber",
                dispatch: {
                  $let: {
                    vars: {
                      dispatchIdStr: { $toString: "$$dispatchEntry.dispatchId" }
                    },
                    in: {
                      $arrayElemAt: [
                        {
                          $map: {
                            input: {
                              $filter: {
                                input: "$dispatchHistoryDispatches",
                                as: "dispatch",
                                cond: { $eq: [{ $toString: "$$dispatch._id" }, "$$dispatchIdStr"] }
                              }
                            },
                            as: "d",
                            in: {
                              _id: "$$d._id",
                              transportId: "$$d.transportId",
                              driverName: "$$d.driverName",
                              vehicleName: "$$d.vehicleName",
                              createdAt: "$$d.createdAt",
                            }
                          }
                        },
                        0
                      ]
                    }
                  }
                },
                processedBy: {
                  $cond: {
                    if: "$$dispatchEntry.processedBy",
                    then: {
                      $let: {
                        vars: {
                          userId: { $toString: "$$dispatchEntry.processedBy" }
                        },
                        in: {
                          $let: {
                            vars: {
                              userData: {
                                $arrayElemAt: [
                                  {
                                    $filter: {
                                      input: "$dispatchHistoryUsers",
                                      as: "user",
                                      cond: { $eq: [{ $toString: "$$user._id" }, "$$userId"] }
                                    }
                                  },
                                  0
                                ]
                              }
                            },
                            in: {
                              $ifNull: [
                                {
                                  _id: "$$userData._id",
                                  name: "$$userData.name",
                                  phoneNumber: "$$userData.phoneNumber"
                                },
                                { _id: "$$dispatchEntry.processedBy" }
                              ]
                            }
                          }
                        }
                      }
                    },
                    else: null,
                  },
                },
              },
            },
          },
          publicOrderCode: 1,
          whatsappAcceptedSentAt: 1,
          whatsappDispatchSentAt: 1,
          whatsappAcceptedMessageKey: 1,
          whatsappDispatchMessageKey: 1,
          whatsappFarmReadySentAt: 1,
          whatsappFarmReadyMessageKey: 1,
          farmReadyWhatsappConfirmedAt: 1,
          whatsappFarmReadyActivityLog: 1,
          whatsappCancelSentAt: 1,
          whatsappCancelMessageKey: 1,
          revivedViaFarmerWhatsappAt: 1,
          revivedViaFarmerWhatsappFromStatus: 1,
          whatsappCancelActivityLog: 1,
          dispatchDayKey: 1,
          dispatchTargetDate: 1,
          oldDeliveryDate: 1,
          originalBookingSlot: 1,
          dispatchedFromAnotherSlot: 1,
          pastDueSlotRollover: 1,
          pastDueSlotRolloverAt: 1,
          farmReadyEnteredAt: 1,
          readyForDispatchEnteredAt: 1,
          // Add orderFor field if present
          orderFor: 1,
        },
      },
      ...lateListStages
    );

    let results;
    let total;
    let totalPages;
    let totalPlantsSum = null;

    const plantTotalsFlag =
      modelName === "Order" &&
      String(req.query?.plantTotals ?? "") === "true";

    const orderPlantSumExpr = slotId
        ? {
            $add: [
              { $ifNull: ["$numberOfPlants", 0] },
              { $ifNull: ["$additionalPlants", 0] },
            ],
          }
        : {
            $ifNull: [
              "$totalPlants",
              {
                $add: [
                  { $ifNull: ["$numberOfPlants", 0] },
                  { $ifNull: ["$additionalPlants", 0] },
                ],
              },
            ],
          };

    if (hasPaginationParams && (earlyPaginateInserted || searchEarlyPaginateInserted)) {
      const matchOnlyStages = [];
      for (const st of pipeline) {
        if (Object.prototype.hasOwnProperty.call(st, "$sort")) break;
        if (Object.prototype.hasOwnProperty.call(st, "$skip")) break;
        if (Object.prototype.hasOwnProperty.call(st, "$limit")) break;
        matchOnlyStages.push(st);
      }
      const countAggPipeline = plantTotalsFlag
        ? [
            ...matchOnlyStages,
            {
              $facet: {
                count: [{ $count: "total" }],
                plants: [
                  {
                    $group: {
                      _id: null,
                      totalPlants: { $sum: orderPlantSumExpr },
                    },
                  },
                ],
              },
            },
          ]
        : [...matchOnlyStages, { $count: "total" }];
      const [countAgg, resultsAgg] = await Promise.all([
        Model.aggregate(countAggPipeline).allowDiskUse(true),
        Model.aggregate(pipeline).allowDiskUse(true),
      ]);
      if (plantTotalsFlag) {
        const row = countAgg[0];
        total = row?.count?.[0]?.total ?? 0;
        totalPlantsSum = row?.plants?.[0]?.totalPlants ?? 0;
      } else {
        total = countAgg[0]?.total ?? 0;
      }
      totalPages = Math.ceil(total / parseInt(limit, 10)) || 1;
      results = resultsAgg;
    } else {
      results = await Model.aggregate(pipeline).allowDiskUse(true);
    }

    // Transform documents for response
    const transformedResults = results.map((item) => {
      const { _id, ...rest } = item;
      return { id: _id, _id, ...rest };
    });

    if (!(hasPaginationParams && (earlyPaginateInserted || searchEarlyPaginateInserted))) {
      if (hasPaginationParams && lateListStages.length > 0) {
        const countPipeline = pipeline.slice(0, -lateListStages.length);
        if (plantTotalsFlag) {
          const [row] = await Model.aggregate([
            ...countPipeline,
            {
              $facet: {
                count: [{ $count: "total" }],
                plants: [
                  {
                    $group: {
                      _id: null,
                      totalPlants: { $sum: orderPlantSumExpr },
                    },
                  },
                ],
              },
            },
          ]).allowDiskUse(true);
          total = row?.count?.[0]?.total ?? 0;
          totalPlantsSum = row?.plants?.[0]?.totalPlants ?? 0;
        } else {
          const totalCount = await Model.aggregate([...countPipeline, { $count: "total" }]).allowDiskUse(true);
          total = totalCount.length > 0 ? totalCount[0].total : 0;
        }
        totalPages = exportAll
          ? 1
          : Math.ceil(total / parseInt(limit, 10)) || 1;
      } else {
        total = transformedResults.length;
        totalPages = 1;
        if (plantTotalsFlag && modelName === "Order") {
          totalPlantsSum = transformedResults.reduce((sum, item) => {
            const tp =
              item.totalPlants != null
                ? Number(item.totalPlants)
                : Number(item.numberOfPlants || 0) + Number(item.additionalPlants || 0);
            return sum + (Number.isFinite(tp) ? tp : 0);
          }, 0);
        }
      }
    }

    const listPayload = {
      data: transformedResults,
      total: total,
      totalPages: totalPages,
      currentPage: parseInt(page, 10),
      limit: hasPaginationParams ? parseInt(limit, 10) : transformedResults.length,
      hasPaginationParams,
    };
    if (plantTotalsFlag && totalPlantsSum != null) {
      listPayload.totalPlantsSum = totalPlantsSum;
    }

    const response = generateResponse(
      "Success",
      `${modelName} found successfully`,
      listPayload,
      undefined
    );

    return res.status(200).json(response);
  });

const getCMS = (Model) =>
  catchAsync(async (req, res, next) => {
    const { name, entity } = req.params;
    const { page = 1, limit = 10 } = req.query;
    const skip = (page - 1) * limit;

    let data;

    if (name && name !== "") {
      data = await Model.find({
        data: { $regex: `^${name}`, $options: "i" },
        type: entity,
      })
        .skip(skip)
        .limit(100)
        .select("-_id -type -__v");
    } else {
      data = await Model.find({ type: entity })
        .skip(skip)
        .limit(100)
        .select("-_id -type -__v");
    }

    const formattedData = data.map((item) => item.data);

    res.status(200).send(formattedData);
  });

const createCMS = (Model, entity) =>
  catchAsync(async (req, res, next) => {
    const data = await Model.find({
      data: req.body[entity],
      type: entity,
    });

    if (data.length <= 0) {
      await new Model({
        data: req.body[entity],
        type: entity,
      }).save();
    }

    next();
  });

const isPhoneNumberExists = (Model, modelName) =>
  catchAsync(async (req, _, next) => {
    const { phoneNumber } = req.body;

    const isFound = await Model.findOne({ phoneNumber });

    if (isFound) {
      throw new AppError(
        `${modelName} with same phone number address already exists`,
        409
      );
    }
    next();
  });

const isDisabled = (Model, modelName) =>
  catchAsync(async (req, _, next) => {
    const { phoneNumber } = req.body;
    // console.log(phoneNumber);
    const data = await Model.findOne({ phoneNumber });
    // console.log(data);
    // if (data?.isDisabled) {
    //   throw new AppError(`Your access to this app is disabled`, 409);
    // }
    next();
  });
const handleQuantityAllocation = async (
  dealerId,
  plantType,
  subType,
  bookingSlot,
  requestedQuantity,
  session
) => {
  let wallet = await DealerWallet.findOne({ dealer: dealerId }).session(
    session
  );

  if (!wallet) {
    return {
      fromWallet: 0,
      fromSlot: requestedQuantity,
    };
  }

  // Find exact matching entry
  const entryIndex = wallet.entries.findIndex(
    (e) =>
      e.plantType?.equals(plantType) &&
      e.subType?.equals(subType) &&
      e.bookingSlot?.equals(bookingSlot)
  );

  if (entryIndex === -1) {
    return {
      fromWallet: 0,
      fromSlot: requestedQuantity,
    };
  }

  const entry = wallet.entries[entryIndex];
  const availableInWallet = entry.quantity - entry.bookedQuantity;

  if (availableInWallet >= requestedQuantity) {
    // Use atomic update to avoid write conflicts
    // Also update remainingQuantity since pre-save middleware doesn't run with findOneAndUpdate
    const result = await DealerWallet.findOneAndUpdate(
      {
        _id: wallet._id,
        [`entries.${entryIndex}.bookedQuantity`]: { $exists: true }
      },
      {
        $inc: {
          [`entries.${entryIndex}.bookedQuantity`]: requestedQuantity,
          [`entries.${entryIndex}.remainingQuantity`]: -requestedQuantity
        }
      },
      {
        session,
        new: true,
        runValidators: true
      }
    );

    if (!result) {
      throw new AppError("Failed to update dealer quota", 500);
    }

    return {
      fromWallet: requestedQuantity,
      fromSlot: 0,
    };
  } else {
    const fromWallet = Math.max(0, availableInWallet);
    const fromSlot = requestedQuantity - fromWallet;

    if (fromWallet > 0) {
      // Use atomic update to avoid write conflicts
      // Also update remainingQuantity since pre-save middleware doesn't run with findOneAndUpdate
      const result = await DealerWallet.findOneAndUpdate(
        {
          _id: wallet._id,
          [`entries.${entryIndex}.bookedQuantity`]: { $exists: true }
        },
        {
          $inc: {
            [`entries.${entryIndex}.bookedQuantity`]: fromWallet,
            [`entries.${entryIndex}.remainingQuantity`]: -fromWallet
          }
        },
        {
          session,
          new: true,
          runValidators: true
        }
      );

      if (!result) {
        throw new AppError("Failed to update dealer quota", 500);
      }
    }

    return {
      fromWallet,
      fromSlot,
    };
  }
};

export {
  createOne,
  deleteOne,
  updateOne,
  updateOneAndPushElement,
  getOne,
  getAll,
  getCMS,
  createCMS,
  updateOneNestedData,
  isPhoneNumberExists,
  isDisabled,
};
