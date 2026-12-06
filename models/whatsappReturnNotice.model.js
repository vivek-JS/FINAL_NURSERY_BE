import mongoose from "mongoose";

/**
 * Large WhatsApp vehicle→sowing returns (≥2k) surface as a floating notice on ram-live.
 */
const whatsappReturnNoticeSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["active", "dismissed"],
      default: "active",
      index: true,
    },
    transportId: { type: String, trim: true, default: "" },
    dispatchId: { type: mongoose.Schema.Types.ObjectId, ref: "Dispatch", default: null },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    publicOrderCode: { type: String, trim: true, default: "" },
    plant: { type: String, trim: true, default: "" },
    variety: { type: String, trim: true, default: "" },
    qty: { type: Number, required: true, min: 1 },
    restoredTo: { type: String, trim: true, default: "sowing" },
    messageMarathi: { type: String, trim: true, default: "" },
    rawMessage: { type: String, trim: true, default: "" },
    dismissedAt: { type: Date, default: null },
    dismissedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

whatsappReturnNoticeSchema.index({ status: 1, createdAt: -1 });

export default mongoose.model("WhatsAppReturnNotice", whatsappReturnNoticeSchema);
