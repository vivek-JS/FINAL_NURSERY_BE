import mongoose from "mongoose";

/**
 * WhatsApp shed/sowing load line with no D / transport id.
 * Stock is not deducted here — office links on Instant Add Order.
 */
const whatsappUnlinkedShedLoadSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["unlinked", "linked", "cancelled"],
      default: "unlinked",
      index: true,
    },
    shed: { type: String, default: "" },
    batchNumber: { type: String, default: "" },
    sowingDate: { type: String, default: "" },
    plant: { type: String, default: "" },
    variety: { type: String, default: "" },
    qty: { type: Number, default: 0 },
    photoUrls: { type: [String], default: [] },
    rawMessage: { type: String, default: "" },
    chatJid: { type: String, default: "", index: true },
    senderPhone: { type: String, default: "" },
    whatsappMessageId: { type: String, default: "", sparse: true },
    parsedLine: { type: mongoose.Schema.Types.Mixed, default: null },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    publicOrderCode: { type: Number, default: null },
    dispatchId: { type: mongoose.Schema.Types.ObjectId, ref: "Dispatch", default: null },
    linkedAt: { type: Date, default: null },
    linkedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    cancelReason: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappUnlinkedShedLoadSchema.index({ status: 1, createdAt: -1 });
whatsappUnlinkedShedLoadSchema.index({ plant: 1, status: 1, createdAt: -1 });

const WhatsAppUnlinkedShedLoad = mongoose.model(
  "WhatsAppUnlinkedShedLoad",
  whatsappUnlinkedShedLoadSchema
);

export default WhatsAppUnlinkedShedLoad;
