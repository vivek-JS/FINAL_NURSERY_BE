import { Schema, model } from "mongoose";
import {
  safeMongooseNumber,
  safeNonNegativeInt,
  safeSubtractNonNegative,
  clampUintForDb,
} from "../utility/safeMongooseNumber.js";
import { applyLagwadExpected, updateTouchesOnlyExpected } from "../utility/stockExpected.js";

const activityLogSchema = new Schema(
  {
    action: { type: String, required: true },
    activityName: { type: String, required: true },
    performedAt: { type: Date, default: Date.now },
    performedBy: { type: Schema.Types.ObjectId, ref: "User" },
    quantity: { type: Number, min: 0 },
    previousValue: { type: Schema.Types.Mixed },
    newValue: { type: Schema.Types.Mixed },
    reason: { type: String, default: "" },
    metadata: { type: Schema.Types.Mixed },
  },
  { _id: true }
);

// Lab Schema for outward entries
const labSchema = new Schema({
  outwardDate: {
    type: Date,
    required: true,
    default: Date.now,
  },
  size: {
    type: String,
    required: true,
    enum: ["R1", "R2", "R3"],
  },
  bottles: {
    type: Number,
    required: true,
    min: 1,
  },
  plants: {
    type: Number,
    required: true,
    min: 1,
  },
  rootingDate: {
    type: Date,
    required: true,
  },
  transferStatus: {
    type: String,
    enum: ["available", "partially_transferred", "fully_transferred"],
    default: "available",
  },
  transferHistory: [
    {
      transferDate: Date,
      bottlesTransferred: Number,
      plantsTransferred: Number,
      destinationId: Schema.Types.ObjectId,
      remarks: String,
    },
  ],
  availableBottles: {
    type: Number,
    min: 0,
  },
  availablePlants: {
    type: Number,
    min: 0,
  },
  /** Primary must accept before recording inward from this lab line */
  primaryReviewStatus: {
    type: String,
    enum: ["pending", "accepted", "rejected"],
    default: "pending",
  },
  acceptedAt: {
    type: Date,
  },
  acceptedBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  rejectionReason: {
    type: String,
    trim: true,
  },
});

// Primary Inward Schema
const primaryInwardSchema = new Schema({
  primaryInwardDate: {
    type: Date,
    required: true,
  },
  primaryOutwardExpectedDate: {
    type: Date,
  },
  numberOfBottles: {
    type: Number,
    required: true,
    min: 1,
  },
  size: {
    type: String,
    required: true,
    enum: ["R1", "R2", "R3"],
  },
  cavity: {
    type: Number,
    required: true,
    min: 1,
  },
  numberOfTrays: {
    type: Number,
    required: true,
    min: 1,
  },
  /** Lab tray count for records only (plants ÷ 126); does not affect stock math. */
  numberOfLabTrays: {
    type: Number,
    min: 0,
  },
  totalQuantity: {
    type: Number,
    required: true,
    min: 1,
  },
  availableQuantity: {
    type: Number,
    min: 0,
  },
  pollyhouse: {
    type: String,
    required: true,
  },
  laboursEngaged: {
    type: Number,
    required: true,
    min: 1,
  },
  transferStatus: {
    type: String,
    enum: ["available", "partially_transferred", "fully_transferred"],
    default: "available",
  },
  transferHistory: [
    {
      transferDate: Date,
      quantityTransferred: Number,
      destinationId: Schema.Types.ObjectId,
      remarks: String,
    },
  ],
  sourceLabId: {
    type: Schema.Types.ObjectId,
  },
  inwardSessionId: {
    type: Schema.Types.ObjectId,
  },
  laboursLadies: {
    type: Number,
    min: 0,
  },
  laboursGents: {
    type: Number,
    min: 0,
  },
  remarks: {
    type: String,
    trim: true,
  },
  readinessBypassAt: {
    type: Date,
  },
  readinessBypassBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  readinessBypassReason: {
    type: String,
    trim: true,
  },
  activityLog: { type: [activityLogSchema], default: [] },
});

// Primary Outward Schema
const primaryOutwardSchema = new Schema({
  primaryOutwardDate: {
    type: Date,
    required: true,
  },
  numberOfBottles: {
    type: Number,
    required: true,
    min: 0,
  },
  size: {
    type: String,
    required: true,
    enum: ["R1", "R2", "R3"],
  },
  cavity: {
    type: Number,
    required: true,
    min: 1,
  },
  numberOfTrays: {
    type: Number,
    required: true,
    min: 0,
  },
  totalQuantity: {
    type: Number,
    required: true,
    min: 1,
  },
  /** Plants moved this outward (matches totalQuantity; persisted explicitly for capped transfers). */
  numberOfPlants: {
    type: Number,
    min: 1,
  },
  availableQuantity: {
    type: Number,
    min: 0,
  },
  pollyhouse: {
    type: String,
    required: true,
  },
  laboursEngaged: {
    type: Number,
    required: true,
    min: 1,
  },
  transferStatus: {
    type: String,
    enum: ["available", "partially_transferred", "fully_transferred"],
    default: "available",
  },
  qualityOfDispatch:{
    type: String,
    required: true,
  },
  isReceived:{
    type: Boolean,
    default: false,
  },
  dateOfPlantation:{
    type: Date,
    required: true,
  },
  numberOfDaysTaken:{
    type: Number,
    required: true,
  },
  remarks: {
    type: String,
    trim: true,
    default: "",
  },
  /** Set when this line was created by the primary ledger send. Bottles stay 0. */
  ledgerSowId: {
    type: Schema.Types.ObjectId,
  },
  /** Secondary shed acknowledged this line (Accept tab) before recording secondary inward. */
  secondaryAcknowledgedAt: {
    type: Date,
  },
  secondaryAcknowledgedBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  /** Secondary shed: no further sowing from this primary outward line */
  secondarySowingCompletedAt: {
    type: Date,
  },
  /** Loss recorded against remaining primary-outward plants (reduces availableQuantity) */
  secondaryMortalityLog: [
    {
      quantity: { type: Number, required: true, min: 1 },
      recordedAt: { type: Date, default: Date.now },
      remarks: { type: String, trim: true, default: "" },
      recordedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
  ],
  transferHistory: [
    {
      transferDate: Date,
      quantityTransferred: Number,
      destinationId: Schema.Types.ObjectId,
      remarks: String,
    },
  ],
});

// Secondary Inward Schema
const secondaryInwardSchema = new Schema({
  secondaryInwardDate: {
    type: Date,
    required: true,
  },
  secondaryOutwardExpectedDate: {
    type: Date,
  },
  numberOfBottles: {
    type: Number,
    required: true,
    min: 1,
  },
  size: {
    type: String,
    required: true,
    enum: ["R1", "R2", "R3"],
  },
  cavity: {
    type: Number,
    required: true,
    min: 1,
  },
  numberOfTrays: {
    type: Number,
    required: true,
    min: 1,
  },
  totalQuantity: {
    type: Number,
    required: true,
    min: 0,
  },
  availableQuantity: {
    type: Number,
  },
  /** Mix lines that may go below zero, such as Kondhana and Devgiri RB Mix. */
  allowNegativeStock: {
    type: Boolean,
    default: false,
  },
  pollyhouse: {
    type: String,
    required: true,
  },
  laboursEngaged: {
    type: Number,
    required: true,
    min: 1,
  },
  transferStatus: {
    type: String,
    enum: ["available", "partially_transferred", "fully_transferred"],
    default: "available",
  },
  dateOfDispatch: {
    type: Date,
    required: true
  },
  /** Days copied from the batch at save time. Later CMS edits do not move this row. */
  readyDays: {
    type: Number,
    min: 1,
  },
  /** Materialized: secondaryInwardDate + ready days locked when the row was saved. */
  expectedReadyDate: {
    type: Date,
    default: null,
  },
  /** Booking slot (date window) for ERP actualPlants — matched from batch + expectedReadyDate. */
  linkedBookingSlotId: {
    type: Schema.Types.ObjectId,
    default: null,
  },
  /** Plants already reflected on slot.actualPlants from this inward line. */
  slotStockSyncedPlants: {
    type: Number,
    default: 0,
    min: 0,
  },
  /** Which primary outward row this secondary inward came from (set on transfer). */
  sourcePrimaryOutwardId: {
    type: Schema.Types.ObjectId,
  },
  transferHistory: [
    {
      transferDate: Date,
      quantityTransferred: Number,
      destinationId: Schema.Types.ObjectId,
      remarks: String,
    },
  ],
  /** Manual override: treat line as dispatch-eligible before calendar rule (audit). */
  readinessBypassAt: {
    type: Date,
    default: null,
  },
  readinessBypassBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
    default: null,
  },
  readinessBypassReason: {
    type: String,
    trim: true,
    maxlength: 500,
    default: "",
  },
  /** Plants destroyed in shed (dead / damaged); already removed from availableQuantity. */
  destroyedQuantity: {
    type: Number,
    default: 0,
    min: 0,
  },
  destroyLog: [
    {
      quantity: { type: Number, required: true, min: 1 },
      reason: { type: String, trim: true, default: "" },
      recordedAt: { type: Date, default: Date.now },
      recordedBy: { type: Schema.Types.ObjectId, ref: "User" },
      fromMortality: { type: Number, default: 0, min: 0 },
      fromSellable: { type: Number, default: 0, min: 0 },
    },
  ],
  /** Plants that came back from a loaded vehicle (not new planting). */
  isReturn: { type: Boolean, default: false },
  returnedFromDispatchId: { type: Schema.Types.ObjectId, ref: "Dispatch", default: null },
  /** secondaryOutward row the plants were loaded on. */
  returnedFromOutwardId: { type: Schema.Types.ObjectId, default: null },
  returnedFromOrderId: { type: Schema.Types.ObjectId, ref: "Order", default: null },
  returnReason: { type: String, trim: true, maxlength: 500, default: "" },
  returnedAt: { type: Date, default: null },
  returnedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  remarks: {
    type: String,
    trim: true,
    default: "",
  },
  /** Short shed-count tag, such as "10 cav gattu". */
  label: {
    type: String,
    trim: true,
    maxlength: 80,
    default: "",
  },
  /** Old shed stock kept for history. Hidden from current shed stock. */
  oldStock: {
    type: Boolean,
    default: false,
  },
  /** 90% of remaining while the ready date is still ahead. 0 once the line is ready. */
  expectedPlants: {
    type: Number,
    default: 0,
    min: 0,
  },
  /** 10% lagwad mortality reserve on the plants still remaining. */
  expectedMortality: {
    type: Number,
    default: 0,
    min: 0,
  },
  /** Mortality % used for expectedPlants. Lagwad uses 10. */
  mortalityPct: {
    type: Number,
    default: 10,
    min: 0,
    max: 50,
  },
  /** e.g. READY_PLANTS — imported ready stock from another nursery. */
  importSource: {
    type: String,
    trim: true,
    maxlength: 40,
    default: "",
  },
  activityLog: { type: [activityLogSchema], default: [] },
});

// Secondary Outward Schema
const secondaryOutwardSchema = new Schema({
  secondaryOutwardDate: {
    type: Date,
    required: true,
  },
  numberOfBottles: {
    type: Number,
    required: true,
    min: 1,
  },
  size: {
    type: String,
    required: true,
    enum: ["R1", "R2", "R3"],
  },
  cavity: {
    type: Number,
    required: true,
    min: 1,
  },
  numberOfTrays: {
    type: Number,
    required: true,
    min: 1,
  },
  /** Full trays in this outward (excludes partial last tray). */
  numberOfFullTrays: {
    type: Number,
    min: 0,
  },
  /** Plants on the partial last tray when present. */
  partialTrayPlants: {
    type: Number,
    default: 0,
    min: 0,
  },
  totalQuantity: {
    type: Number,
    required: true,
    min: 1,
  },
  /** Actual plants moved (matches totalQuantity; explicit for partial-tray loads). */
  numberOfPlants: {
    type: Number,
    min: 1,
  },
  availableQuantity: {
    type: Number,
    min: 0,
  },
  pollyhouse: {
    type: String,
    required: true,
  },
  laboursEngaged: {
    type: Number,
    required: true,
    min: 1,
  },
  transferStatus: {
    type: String,
    enum: ["available", "partially_transferred", "fully_transferred"],
    default: "available",
  },
  transferHistory: [
    {
      transferDate: Date,
      quantityTransferred: Number,
      remarks: String,
    },
  ],
  sourceSecondaryInwardId: {
    type: Schema.Types.ObjectId,
  },
  /** SECONDARY_INWARD (default) | SOW_READY — papaya/sowingAllowed slot stock */
  stockSource: {
    type: String,
    enum: ["SECONDARY_INWARD", "SOW_READY"],
    default: "SECONDARY_INWARD",
  },
  /** Booking/calendar slot plants were taken from when stockSource=SOW_READY */
  sowReadySlotId: {
    type: Schema.Types.ObjectId,
  },
  sowReadyPlantReadyDate: {
    type: String,
    trim: true,
  },
  /** Slot sowing batch picked at vehicle load (seed-sown plants). */
  sowingBatchId: {
    type: Schema.Types.ObjectId,
  },
  sowingDate: {
    type: String,
    trim: true,
  },
  sowBucket: {
    type: String,
    enum: ["COVER", "SWITCH", "FREE"],
  },
  /** Slot counters taken at load, given back on unload. */
  sowReservedDec: { type: Number },
  sowAvailableDec: { type: Number },
  /** Excess used and orders relinked when the order's linked batch was not picked. */
  switchPlan: {
    type: Schema.Types.Mixed,
  },
  linkedOrderId: {
    type: Schema.Types.ObjectId,
    ref: "Order",
  },
  orderLinkSnapshot: {
    type: Schema.Types.Mixed,
    default: undefined,
  },
  linkedDispatchId: {
    type: Schema.Types.ObjectId,
    ref: "Dispatch",
  },
  linkedDispatchPlantRowIndex: {
    type: Number,
    min: 0,
  },
  /** 1-based order when recording multiple secondary outwards for one vehicle pickup session (FIFO). */
  dispatchFulfillmentSequence: {
    type: Number,
    min: 1,
  },
  evidencePhotoUrls: {
    type: [String],
    default: undefined,
  },
  dispatchFulfillmentSnapshot: {
    type: Schema.Types.Mixed,
    default: undefined,
  },
});

// Update summary schema to include all stages
const stageSummarySchema = new Schema(
  {
    totalBottles: { type: Number, default: 0 },
    availableBottles: { type: Number, default: 0 },
    totalPlants: { type: Number, default: 0 },
    availablePlants: { type: Number, default: 0 },
    primaryInwardBottles: { type: Number, default: 0 },
    primaryInwardPlants: { type: Number, default: 0 },
    primaryOutwardBottles: { type: Number, default: 0 },
    primaryOutwardPlants: { type: Number, default: 0 },
    secondaryInwardBottles: { type: Number, default: 0 },
    secondaryInwardPlants: { type: Number, default: 0 },
    secondaryOutwardBottles: { type: Number, default: 0 },
    secondaryOutwardPlants: { type: Number, default: 0 },
  },
  { _id: false }
);

const summarySchema = new Schema(
  {
    R1: { type: stageSummarySchema },
    R2: { type: stageSummarySchema },
    R3: { type: stageSummarySchema },
    total: { type: stageSummarySchema },
  },
  { _id: false }
);

// Main Plant Outward Schema
const plantOutwardSchema = new Schema(
  {
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "DispatchBatch",
      required: true,
    },
    dateAdded: {
      type: Date,
      required: true,
      default: Date.now,
    },
    outward: [labSchema],
    primaryInward: [primaryInwardSchema],
    primaryOutward: [primaryOutwardSchema],
    secondaryInward: [secondaryInwardSchema],
    secondaryOutward: [secondaryOutwardSchema],
    summary: {
      type: summarySchema,
      default: () => ({
        R1: {},
        R2: {},
        R3: {},
        total: {},
      }),
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

// Helper function to calculate outward summary
function calculateOutwardSummary(outwardArray) {
  return outwardArray.reduce(
    (summary, lab) => {
      summary[lab.size].totalBottles += lab.bottles;
      summary[lab.size].availableBottles += lab.bottles;
      summary[lab.size].totalPlants += lab.plants;
      summary[lab.size].availablePlants += lab.plants; // Initialize available plants

      summary.total.bottles += lab.bottles;
      summary.total.availableBottles += lab.bottles;
      summary.total.plants += lab.plants;
      summary.total.availablePlants += lab.plants; // Initialize available plants

      return summary;
    },
    {
      R1: {
        totalBottles: 0,
        availableBottles: 0,
        totalPlants: 0,
        availablePlants: 0,
      },
      R2: {
        totalBottles: 0,
        availableBottles: 0,
        totalPlants: 0,
        availablePlants: 0,
      },
      R3: {
        totalBottles: 0,
        availableBottles: 0,
        totalPlants: 0,
        availablePlants: 0,
      },
      total: { bottles: 0, availableBottles: 0, plants: 0, availablePlants: 0 },
    }
  );
}

// Helper function to calculate primary inward summary
function calculatePrimaryInwardSummary(primaryInwardArray) {
  return primaryInwardArray.reduce(
    (summary, item) => {
      const totalPlants = item.cavity * item.numberOfTrays;

      // Add to primary inward counts
      summary[item.size].primaryInwardBottles += item.numberOfBottles;
      summary[item.size].primaryInwardPlants += totalPlants;
      summary[item.size].availableBottles -= item.numberOfBottles;
      summary[item.size].availablePlants -= totalPlants; // Decrease available plants

      // Update totals
      summary.total.primaryInwardBottles += item.numberOfBottles;
      summary.total.primaryInwardPlants += totalPlants;
      summary.total.availableBottles -= item.numberOfBottles;
      summary.total.availablePlants -= totalPlants; // Decrease available plants

      return summary;
    },
    {
      R1: {
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
        availableBottles: 0,
        availablePlants: 0,
      },
      R2: {
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
        availableBottles: 0,
        availablePlants: 0,
      },
      R3: {
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
        availableBottles: 0,
        availablePlants: 0,
      },
      total: {
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
        availableBottles: 0,
        availablePlants: 0,
      },
    }
  );
}

function calculateSecondaryInwardSummary(secondaryInwardArray) {
  return secondaryInwardArray.reduce(
    (summary, item) => {
      const totalPlants = item.cavity * item.numberOfTrays;

      // Add to secondary inward counts
      summary[item.size].secondaryInwardBottles += item.numberOfBottles;
      summary[item.size].secondaryInwardPlants += totalPlants;
      summary[item.size].primaryOutwardBottles -= item.numberOfBottles;
      summary[item.size].primaryOutwardPlants -= totalPlants; // Decrease from primary outward

      // Update totals
      summary.total.secondaryInwardBottles += item.numberOfBottles;
      summary.total.secondaryInwardPlants += totalPlants;
      summary.total.primaryOutwardBottles -= item.numberOfBottles;
      summary.total.primaryOutwardPlants -= totalPlants;

      return summary;
    },
    {
      R1: {
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
      },
      R2: {
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
      },
      R3: {
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
      },
      total: {
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
      },
    }
  );
}

function calculateSecondaryOutwardSummary(secondaryOutwardArray) {
  return secondaryOutwardArray.reduce(
    (summary, item) => {
      const totalPlants = item.cavity * item.numberOfTrays;

      // Add to secondary outward counts
      summary[item.size].secondaryOutwardBottles += item.numberOfBottles;
      summary[item.size].secondaryOutwardPlants += totalPlants;
      summary[item.size].secondaryInwardBottles -= item.numberOfBottles;
      summary[item.size].secondaryInwardPlants -= totalPlants; // Decrease from secondary inward

      // Update totals
      summary.total.secondaryOutwardBottles += item.numberOfBottles;
      summary.total.secondaryOutwardPlants += totalPlants;
      summary.total.secondaryInwardBottles -= item.numberOfBottles;
      summary.total.secondaryInwardPlants -= totalPlants;

      return summary;
    },
    {
      R1: {
        secondaryOutwardBottles: 0,
        secondaryOutwardPlants: 0,
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
      },
      R2: {
        secondaryOutwardBottles: 0,
        secondaryOutwardPlants: 0,
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
      },
      R3: {
        secondaryOutwardBottles: 0,
        secondaryOutwardPlants: 0,
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
      },
      total: {
        secondaryOutwardBottles: 0,
        secondaryOutwardPlants: 0,
        secondaryInwardBottles: 0,
        secondaryInwardPlants: 0,
      },
    }
  );
}

function calculatePrimaryOutwardSummary(primaryOutwardArray) {
  return primaryOutwardArray.reduce(
    (summary, item) => {
      const totalPlants =
        item.numberOfPlants != null && item.numberOfPlants >= 1
          ? item.numberOfPlants
          : item.cavity * item.numberOfTrays;
      summary[item.size].primaryOutwardBottles += item.numberOfBottles;
      summary[item.size].primaryOutwardPlants += totalPlants;
      summary[item.size].primaryInwardBottles -= item.numberOfBottles;
      summary[item.size].primaryInwardPlants -= totalPlants;
      summary.total.primaryOutwardBottles += item.numberOfBottles;
      summary.total.primaryOutwardPlants += totalPlants;
      summary.total.primaryInwardBottles -= item.numberOfBottles;
      summary.total.primaryInwardPlants -= totalPlants;
      return summary;
    },
    {
      R1: {
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
      },
      R2: {
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
      },
      R3: {
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
      },
      total: {
        primaryOutwardBottles: 0,
        primaryOutwardPlants: 0,
        primaryInwardBottles: 0,
        primaryInwardPlants: 0,
      },
    }
  );
}

function combineAllStageSummaries(
  outwardSummary,
  primaryInwardSummary,
  primaryOutwardSummary,
  secondaryInwardSummary,
  secondaryOutwardSummary
) {
  const sizes = ["R1", "R2", "R3", "total"];
  const combined = {};

  sizes.forEach((size) => {
    const o = outwardSummary[size] || {};
    const pi = primaryInwardSummary[size] || {};
    const po = primaryOutwardSummary[size] || {};
    const si = secondaryInwardSummary[size] || {};
    const so = secondaryOutwardSummary[size] || {};

    const totalBottles =
      size === "total"
        ? o.bottles ?? o.totalBottles ?? 0
        : o.totalBottles ?? 0;
    const totalPlants =
      size === "total"
        ? o.plants ?? o.totalPlants ?? 0
        : o.totalPlants ?? 0;

    combined[size] = {
      totalBottles,
      availableBottles: Math.max(
        0,
        totalBottles - (pi.primaryInwardBottles || 0)
      ),
      totalPlants,
      availablePlants: Math.max(
        0,
        totalPlants - (pi.primaryInwardPlants || 0)
      ),
      primaryInwardBottles: pi.primaryInwardBottles || 0,
      primaryInwardPlants: pi.primaryInwardPlants || 0,
      primaryOutwardBottles: po.primaryOutwardBottles || 0,
      primaryOutwardPlants: po.primaryOutwardPlants || 0,
      secondaryInwardBottles: si.secondaryInwardBottles || 0,
      secondaryInwardPlants: si.secondaryInwardPlants || 0,
      secondaryOutwardBottles: so.secondaryOutwardBottles || 0,
      secondaryOutwardPlants: so.secondaryOutwardPlants || 0,
    };
  });

  return combined;
}

// Helper function to combine summaries
function combineSummaries(outwardSummary, primaryInwardSummary) {
  const sizes = ["R1", "R2", "R3", "total"];
  const combined = {};

  sizes.forEach((size) => {
    const totalBottles = outwardSummary[size].totalBottles || 0;
    const totalPlants = outwardSummary[size].totalPlants || 0;
    const primaryInwardBottles =
      primaryInwardSummary[size].primaryInwardBottles || 0;
    const primaryInwardPlants =
      primaryInwardSummary[size].primaryInwardPlants || 0;

    const availableBottles = Math.max(0, totalBottles - primaryInwardBottles);
    const availablePlants = Math.max(0, totalPlants - primaryInwardPlants);

    combined[size] = {
      totalBottles: totalBottles,
      availableBottles: availableBottles,
      totalPlants: totalPlants,
      availablePlants: availablePlants,
      primaryInwardBottles: primaryInwardBottles,
      primaryInwardPlants: primaryInwardPlants,
    };
  });

  return combined;
}

// Pre-save middleware to calculate availableQuantity
plantOutwardSchema.pre("save", function (next) {
  if (
    this.isModified("outward") ||
    this.isModified("primaryInward") ||
    this.isModified("primaryOutward") ||
    this.isModified("secondaryInward") ||
    this.isModified("secondaryOutward")
  ) {
    // Calculate available quantities
    this.outward.forEach((lab) => {
      const th = lab.transferHistory || [];
      const transferredBottles = th.reduce(
        (sum, t) => sum + safeNonNegativeInt(t?.bottlesTransferred, 0),
        0
      );
      const transferredPlants = th.reduce(
        (sum, t) => sum + safeNonNegativeInt(t?.plantsTransferred, 0),
        0
      );
      const bottles = safeNonNegativeInt(safeMongooseNumber(lab.bottles), 0);
      const plants = safeNonNegativeInt(safeMongooseNumber(lab.plants), 0);
      lab.availableBottles = clampUintForDb(
        safeSubtractNonNegative(bottles, transferredBottles)
      );
      lab.availablePlants = clampUintForDb(
        safeSubtractNonNegative(plants, transferredPlants)
      );
    });

    [
      "primaryInward",
      "primaryOutward",
      "secondaryInward",
      "secondaryOutward",
    ].forEach((stage) => {
      if (Array.isArray(this[stage])) {
        this[stage] = this[stage].filter(Boolean);
      }
      this[stage].forEach((entry) => {
        if (!entry) return;
        const th = entry.transferHistory || [];
        const transferredQuantity = th.reduce(
          (sum, t) => sum + safeNonNegativeInt(t?.quantityTransferred, 0),
          0
        );
        const totalQty = safeNonNegativeInt(
          safeMongooseNumber(entry.totalQuantity),
          0
        );
        if (entry.allowNegativeStock) {
          const moved = (entry.transferHistory || []).reduce(
            (sum, t) => sum + (Math.trunc(Number(safeMongooseNumber(t?.quantityTransferred)) || 0)),
            0
          );
          const raw = Math.trunc(Number(totalQty) || 0) - moved;
          entry.availableQuantity = Number.isFinite(raw) ? raw : 0;
        } else {
          entry.availableQuantity = clampUintForDb(
            safeSubtractNonNegative(totalQty, transferredQuantity)
          );
        }
      });
    });

    // Calculate summaries for all stages
    const outwardSummary = calculateOutwardSummary(this.outward || []);
    const primaryInwardSummary = calculatePrimaryInwardSummary(
      this.primaryInward || []
    );
    const primaryOutwardSummary = calculatePrimaryOutwardSummary(
      this.primaryOutward || []
    );
    const secondaryInwardSummary = calculateSecondaryInwardSummary(
      this.secondaryInward || []
    );
    const secondaryOutwardSummary = calculateSecondaryOutwardSummary(
      this.secondaryOutward || []
    );

    this.summary = combineAllStageSummaries(
      outwardSummary,
      primaryInwardSummary,
      primaryOutwardSummary,
      secondaryInwardSummary,
      secondaryOutwardSummary
    );
  }
  if (Array.isArray(this.secondaryInward)) {
    this.secondaryInward.forEach((entry) => applyLagwadExpected(entry));
  }
  next();
});

async function refreshLagwadExpectedAfterWrite(query) {
  if (query.getOptions()?.skipStockExpectedRefresh) return;
  if (updateTouchesOnlyExpected(query.getUpdate())) return;
  try {
    const { refreshPlantOutwardExpected } = await import(
      "../services/stockExpectedRefresh.service.js"
    );
    await refreshPlantOutwardExpected(query.getFilter(), {
      session: query.getOptions()?.session || null,
    });
  } catch (err) {
    console.warn("[stockExpected] lagwad refresh failed", err?.message || err);
  }
}

plantOutwardSchema.post("save", async function () {
  if (!Array.isArray(this.secondaryInward) || !this.secondaryInward.length) return;
  try {
    const { refreshPlantOutwardExpected } = await import(
      "../services/stockExpectedRefresh.service.js"
    );
    await refreshPlantOutwardExpected(
      { _id: this._id },
      { session: this.$session?.() || null }
    );
  } catch (err) {
    console.warn("[stockExpected] lagwad save refresh failed", err?.message || err);
  }
});

plantOutwardSchema.post(
  ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"],
  async function () {
    await refreshLagwadExpectedAfterWrite(this);
  }
);

// Add the transaction support method back
plantOutwardSchema.statics.updateWithTransaction = async function (
  filter,
  update,
  options = {}
) {
  const session = await this.db.startSession();
  session.startTransaction();

  try {
    const result = await this.findOneAndUpdate(filter, update, {
      new: true,
      runValidators: true,
      session,
      ...options,
    });

    await session.commitTransaction();
    return result;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
};

// Add validateTransfer method
plantOutwardSchema.methods.validateTransfer = function (
  fromStage,
  fromId,
  quantity
) {
  const sourceEntry = this[fromStage].id(fromId);
  if (!sourceEntry) {
    throw new Error("Source entry not found");
  }

  if (sourceEntry.allowNegativeStock) return true;

  const availableQty =
    fromStage === "outward"
      ? sourceEntry.availablePlants
      : sourceEntry.availableQuantity;

  if (quantity > availableQty) {
    throw new Error(
      `Insufficient quantity available. Required: ${quantity}, Available: ${availableQty}`
    );
  }

  return true;
};

const PlantOutward = model("PlantOutward", plantOutwardSchema);

export default PlantOutward;
