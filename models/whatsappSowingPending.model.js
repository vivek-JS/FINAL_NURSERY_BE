import mongoose from "mongoose";

const whatsappSowingPendingItemSchema = new mongoose.Schema(
  {
    rawLine: { type: String, default: "" },
    rawCrop: { type: String, default: "" },
    rawVariety: { type: String, default: "" },
    plantId: { type: mongoose.Schema.Types.ObjectId, ref: "PlantCms", default: null },
    plantName: { type: String, default: "" },
    subtypeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    subtypeName: { type: String, default: "" },
    plantReadyDays: { type: Number, default: null },
    plantsSowed: { type: Number, default: 0 },
    packetsUsed: { type: Number, default: 0 },
    traySize: { type: Number, default: 104 },
    shedName: { type: String, default: "12 no" },
    matchedRequestId: { type: mongoose.Schema.Types.ObjectId, ref: "SowingRequest", default: null },
    matchedRequestNumber: { type: String, default: "" },
    matchStatus: { type: String, enum: ["matched", "unmatched"], default: "unmatched" },
    matchNote: { type: String, default: "" },
    recorded: { type: Boolean, default: false },
    recordError: { type: String, default: "" },
  },
  { _id: true }
);

const whatsappSowingPendingSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    whatsappMessageId: { type: String, sparse: true, unique: true },
    groupJid: { type: String, default: "" },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, required: true },
    sowDate: { type: String, default: "" },
    shedName: { type: String, default: "12 no" },
    laboursLadies: { type: Number, default: 0 },
    laboursGents: { type: Number, default: 0 },
    machineStartTime: { type: String, default: "" },
    machineEndTime: { type: String, default: "" },
    reportedTotal: { type: Number, default: 0 },
    calculatedTotal: { type: Number, default: 0 },
    items: { type: [whatsappSowingPendingItemSchema], default: [] },
    approvedBy: { type: String, default: "" },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

const WhatsAppSowingPending = mongoose.model(
  "WhatsAppSowingPending",
  whatsappSowingPendingSchema
);

export default WhatsAppSowingPending;
