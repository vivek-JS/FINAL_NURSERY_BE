import mongoose from "mongoose";

const candidateSchema = new mongoose.Schema(
  {
    index: { type: Number, default: 0 },
    label: { type: String, default: "" },
    batchId: { type: String, default: "" },
    entryId: { type: String, default: "" },
    sowingDate: { type: String, default: "" },
    sowingName: { type: String, default: "" },
    availablePlants: { type: Number, default: 0 },
    plantRowIndex: { type: Number, default: 0 },
    orderId: { type: String, default: "" },
    secondaryOutwardId: { type: String, default: "" },
    secondaryInwardId: { type: String, default: "" },
    shedName: { type: String, default: "" },
  },
  { _id: false }
);

const lineSchema = new mongoose.Schema(
  {
    rawLine: { type: String, default: "" },
    shed: { type: String, default: "" },
    qty: { type: Number, default: 0 },
    plant: { type: String, default: "" },
    variety: { type: String, default: "" },
    dateIso: { type: String, default: "" },
    nameHint: { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "resolved", "failed", "skipped"],
      default: "pending",
    },
    resolveNote: { type: String, default: "" },
    plantRowIndex: { type: Number, default: null },
    applied: [
      {
        batchId: String,
        orderId: String,
        plants: Number,
        secondaryOutwardId: String,
        label: String,
      },
    ],
    candidates: { type: [candidateSchema], default: [] },
  },
  { _id: true }
);

const whatsappHardeningLoadPendingSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ["load", "return"],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "partial"],
      default: "pending",
      index: true,
    },
    transportId: { type: String, default: "", index: true },
    dispatchId: { type: mongoose.Schema.Types.ObjectId, ref: "Dispatch", default: null },
    whatsappMessageId: { type: String, index: true, sparse: true },
    chatJid: { type: String, default: "" },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    lines: { type: [lineSchema], default: [] },
    applyResult: { type: mongoose.Schema.Types.Mixed, default: null },
    approvedBy: { type: String, default: "" },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappHardeningLoadPendingSchema.index({ status: 1, createdAt: -1 });
whatsappHardeningLoadPendingSchema.index({ kind: 1, status: 1, createdAt: -1 });

const WhatsAppHardeningLoadPending = mongoose.model(
  "WhatsAppHardeningLoadPending",
  whatsappHardeningLoadPendingSchema
);

export default WhatsAppHardeningLoadPending;
