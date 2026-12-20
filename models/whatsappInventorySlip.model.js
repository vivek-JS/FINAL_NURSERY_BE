import mongoose from "mongoose";

const lineSchema = new mongoose.Schema(
  {
    crop: { type: String, default: "" },
    variety: { type: String, default: "" },
    qty: { type: Number, default: null },
  },
  { _id: false }
);

const whatsappInventorySlipSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ["seed", "purchase", "sell", "sell_return", "purchase_return", "stock"],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "created", "answered", "failed"],
      default: "pending",
      index: true,
    },
    whatsappMessageId: { type: String, sparse: true, unique: true },
    groupJid: { type: String, default: "", index: true },
    senderPhone: { type: String, default: "" },
    senderName: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    parsed: { type: mongoose.Schema.Types.Mixed, default: {} },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "AgriSalesOrder", default: null },
    orderNumber: { type: String, default: "" },
    note: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappInventorySlipSchema.index({ kind: 1, createdAt: -1 });

const WhatsAppInventorySlip = mongoose.model("WhatsAppInventorySlip", whatsappInventorySlipSchema);

export default WhatsAppInventorySlip;
