import mongoose from 'mongoose';

const sowingRequestSchema = new mongoose.Schema(
  {
    requestNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    plantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PlantCms',
      required: true,
    },
    plantName: {
      type: String,
      required: true,
    },
    subtypeId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    subtypeName: {
      type: String,
      required: true,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      // Optional: admin/order direct sow may record plants without a seed packing product
      required: false,
    },
    packetsNeeded: {
      type: Number,
      required: true,
      min: 0,
    },
    packetsRequested: {
      type: Number,
      required: true,
      min: 0,
    },
    excessPackets: {
      type: Number,
      default: 0,
      min: 0,
    },
    primaryUnit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MeasurementUnit',
    },
    secondaryUnit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MeasurementUnit',
    },
    conversionFactor: {
      type: Number,
      default: 1,
    },
    /** Snapshot: plants per primary unit for sowing (not UOM conversionFactor) */
    tentativePlantsPerPacket: {
      type: Number,
      min: 0,
    },
    unitName: {
      type: String,
      default: 'packets',
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'issued', 'cancelled', 'rejected'],
      default: 'pending',
    },
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    rejectedDate: {
      type: Date,
    },
    rejectionReason: {
      type: String,
    },
    requestedDate: {
      type: Date,
      default: Date.now,
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    issuedDate: {
      type: Date,
    },
    outwardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryOutward',
    },
    notes: {
      type: String,
    },
    // Sowing progress tracking
    sowingInProgress: {
      type: Boolean,
      default: false,
    },
    sowingStartedDate: {
      type: Date,
    },
    sowingCompleted: {
      type: Boolean,
      default: false,
    },
    /** Closed short of linked orders; leftover orders go to a later request. */
    sowingIncomplete: {
      type: Boolean,
      default: false,
    },
    uncoveredOrderIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order",
      },
    ],
    sowingCompletedDate: {
      type: Date,
    },
    sowedQuantity: {
      type: Number,
      default: 0,
    },
    remainingSowingNeeded: {
      type: Number,
      default: 0,
    },
    laboursLadies: {
      type: Number,
      default: 0,
      min: 0,
    },
    laboursGents: {
      type: Number,
      default: 0,
      min: 0,
    },
    /** Sowing machine run for the latest entry, 24h "HH:mm" */
    machineStartTime: {
      type: String,
      default: "",
      trim: true,
    },
    machineEndTime: {
      type: String,
      default: "",
      trim: true,
    },
    /** Machine minutes summed over all sow entries */
    machineMinutes: {
      type: Number,
      default: 0,
      min: 0,
    },
    completionPhotos: [
      {
        url: { type: String, required: true },
        caption: { type: String, default: "" },
        uploadedAt: { type: Date, default: Date.now },
      },
    ],
    completionNotes: {
      type: String,
      default: "",
    },
    /** Pollyhouse / shade where sowing was done */
    shedName: {
      type: String,
      default: "",
      trim: true,
    },
    /** Source nursery site code from CMS, e.g. GH. Variety stays the booked name. */
    nurseryCode: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
    },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    /** Snapshot for packet vs sow reports */
    packetsIssued: {
      type: Number,
      default: 0,
      min: 0,
    },
    packetsUsed: {
      type: Number,
      default: 0,
      min: 0,
    },
    packetsReturned: {
      type: Number,
      default: 0,
      min: 0,
    },
    raisingPacketsUsed: {
      type: Number,
      default: 0,
      min: 0,
    },
    raisingPacketsReturned: {
      type: Number,
      default: 0,
      min: 0,
    },
    returnRequestIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ReturnRequest",
      },
    ],
    /** Append-only event log for audit / future reports */
    completionEvents: [
      {
        type: {
          type: String,
          enum: [
            "SOW_STARTED",
            "PLANTS_SOWED",
            "PACKETS_USED",
            "PACKETS_RETURNED",
            "PACKETS_ISSUED",
            "INVENTORY_RESTORED",
            "ORDERS_MARKED_SOWED",
            "ORDERS_COVERED",
            "ORDER_COVER_APPLIED",
            "ORDER_COVER_REVERSED",
            "ORDER_LINKED",
            "COVER_FROM_EXCESS",
            "LABOUR_RECORDED",
            "SOW_COMPLETED",
            "SOW_ENTRY_EDITED",
            "READY_PLANTS_RECEIVED",
            "READY_PLANTS_TRUCK",
            "MORTALITY_TO_EXCESS",
            "BATCH_DESTROYED",
            "BATCH_IRRELEVANT",
            "SLOT_MOVED",
            "PHOTO_ADDED",
            "NOTE",
          ],
          required: true,
        },
        at: { type: Date, default: Date.now },
        by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        quantity: { type: Number, default: 0 },
        unit: { type: String, default: "" },
        message: { type: String, default: "" },
        meta: { type: mongoose.Schema.Types.Mixed },
      },
    ],
    linkedSlotIds: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PlantSlot',
    }],
    seedSource: {
      type: String,
      enum: ['COMPANY', 'RAISING', 'MIXED'],
      default: 'COMPANY',
    },
    packetsFromCompany: {
      type: Number,
      default: 0,
      min: 0,
    },
    packetsFromRaising: {
      type: Number,
      default: 0,
      min: 0,
    },
    raisingIntakeIds: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RaisingSeedIntake',
    }],
    linkedOrderIds: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
    }],
    isExcessiveSowing: {
      type: Boolean,
      default: false,
    }, // Flag to mark excessive sowing (no orders)
    // Cancellation tracking
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    cancelledDate: {
      type: Date,
    },
    cancellationReason: {
      type: String,
    },
    /** Auto PO when company packets exceed Biotech stock (Ram Agri → Biotech transfer). */
    transferPurchaseOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseOrder',
    },
    transferShortfallQty: {
      type: Number,
      default: 0,
      min: 0,
    },
    /**
     * Warehouse pool chosen at issue time (Office Admin).
     * Independent of seedSource (COMPANY / RAISING / MIXED).
     */
    issueInventorySource: {
      type: String,
      enum: ["BIOTECH", "RAM_AGRI", "BOTH", null],
      default: null,
    },
    packetsIssuedFromBiotech: {
      type: Number,
      default: 0,
      min: 0,
    },
    packetsIssuedFromRamAgri: {
      type: Number,
      default: 0,
      min: 0,
    },
    biotechBatchAllocations: [
      {
        batchId: { type: mongoose.Schema.Types.ObjectId, ref: "Batch" },
        batchNumber: { type: String },
        quantity: { type: Number, default: 0 },
        productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
      },
    ],
    ramAgriBatchAllocations: [
      {
        batchId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriBatch" },
        batchNumber: { type: String },
        quantityDeducted: { type: Number, default: 0 },
        quantityReturned: { type: Number, default: 0 },
        ramAgriCropId: { type: mongoose.Schema.Types.ObjectId },
        ramAgriVarietyId: { type: mongoose.Schema.Types.ObjectId },
      },
    ],
    /** Which SubtypeInventoryLink rows were used at issue (optional audit). */
    issueLinkIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "SubtypeInventoryLink",
      },
    ],
  },
  {
    timestamps: true,
  }
);

// Generate request number — use max daily suffix + 1 (count breaks after deletes/gaps)
sowingRequestSchema.statics.generateRequestNumber = async function () {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const prefix = `SR${dateStr}`;

  const latest = await this.findOne({
    requestNumber: new RegExp(`^${prefix}\\d{4}$`),
  })
    .sort({ requestNumber: -1 })
    .select("requestNumber")
    .lean();

  let nextSeq = 1;
  if (latest?.requestNumber?.startsWith(prefix)) {
    const parsed = parseInt(latest.requestNumber.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 0) nextSeq = parsed + 1;
  }

  return `${prefix}${String(nextSeq).padStart(4, "0")}`;
};

sowingRequestSchema.statics.isDuplicateRequestNumberError = function (err) {
  if (err?.code !== 11000) return false;
  if (err.keyPattern?.requestNumber !== undefined) return true;
  if (err.keyValue?.requestNumber !== undefined) return true;
  return /requestNumber/.test(String(err.message));
};

sowingRequestSchema.methods.saveWithUniqueRequestNumber = async function (
  maxAttempts = 5
) {
  const Model = this.constructor;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      this.requestNumber = await Model.generateRequestNumber();
    }
    try {
      return await this.save();
    } catch (err) {
      if (
        Model.isDuplicateRequestNumberError(err) &&
        attempt < maxAttempts - 1
      ) {
        continue;
      }
      throw err;
    }
  }
  throw new Error("Failed to allocate unique sowing request number");
};

// Indexes
sowingRequestSchema.index({ plantId: 1, subtypeId: 1 });
sowingRequestSchema.index({ status: 1 });
sowingRequestSchema.index({ requestedDate: -1 });
sowingRequestSchema.index({ productId: 1 });
sowingRequestSchema.index({ linkedOrderIds: 1 });
sowingRequestSchema.index({ sowingCompleted: 1, sowingCompletedDate: -1 });
sowingRequestSchema.index({ status: 1, sowingCompleted: 1 });

const SowingRequest = mongoose.model('SowingRequest', sowingRequestSchema);

export default SowingRequest;

