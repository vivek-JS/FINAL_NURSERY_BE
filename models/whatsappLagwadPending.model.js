import mongoose from "mongoose";

const lagwadPendingItemSchema = new mongoose.Schema(
  {
    rawLine: { type: String, default: "" },
    rawShed: { type: String, default: "" },
    pollyhouse: { type: String, default: "" },
    batchNumber: { type: String, default: "" },
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "DispatchBatch", default: null },
    batchFound: { type: Boolean, default: false },
    plantId: { type: mongoose.Schema.Types.ObjectId, ref: "PlantCms", default: null },
    plantName: { type: String, default: "" },
    subtypeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    subtypeName: { type: String, default: "" },
    defaultedToBananaG9: { type: Boolean, default: false },
    sizeSplit: {
      R1: { type: Number, default: 0 },
      R2: { type: Number, default: 0 },
      R3: { type: Number, default: 0 },
    },
    totalPlants: { type: Number, default: 0 },
    expectedPlants: { type: Number, default: 0, min: 0 },
    expectedMortality: { type: Number, default: 0, min: 0 },
    mortalityPct: { type: Number, default: 10, min: 0, max: 50 },
    cavity: { type: Number, default: 104 },
    cupQty: { type: Number, default: 0 },
    ellipotQty: { type: Number, default: 0 },
    readyUnloadNote: { type: String, default: "" },
    readyUnloadKind: { type: String, default: "" },
    inwardLabel: { type: String, default: "" },
    recorded: { type: Boolean, default: false },
    recordError: { type: String, default: "" },
  },
  { _id: true }
);

const whatsappLagwadPendingSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "" },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    /** standard = आजची लागवड R1/R2/R3; ready_sb_unload = Ready SB गाडी खाली Cup/Ellipot */
    slipKind: { type: String, default: "standard", index: true },
    inwardDate: { type: String, default: "" }, // YYYY-MM-DD
    laboursLadies: { type: Number, default: 0 },
    laboursGents: { type: Number, default: 0 },
    reportedTotal: { type: Number, default: 0 },
    calculatedTotal: { type: Number, default: 0 },
    items: { type: [lagwadPendingItemSchema], default: [] },
    approvedBy: { type: String, default: "" },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappLagwadPendingSchema.index({ status: 1, createdAt: -1 });

const WhatsAppLagwadPending = mongoose.model(
  "WhatsAppLagwadPending",
  whatsappLagwadPendingSchema
);

export default WhatsAppLagwadPending;
