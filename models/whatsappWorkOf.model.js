import mongoose from "mongoose";

const workTaskSchema = new mongoose.Schema(
  {
    index: { type: Number, default: 0 },
    text: { type: String, default: "" },
  },
  { _id: false }
);

const whatsappWorkOfSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "logged", "rejected"],
      default: "pending",
      index: true,
    },
    workDate: { type: String, default: "", index: true },
    tasks: { type: [workTaskSchema], default: [] },
    laboursLadies: { type: Number, default: 0, min: 0 },
    laboursGents: { type: Number, default: 0, min: 0 },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "" },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    loggedBy: { type: String, default: "" },
    loggedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappWorkOfSchema.index({ status: 1, createdAt: -1 });

const WhatsAppWorkOf = mongoose.model("WhatsAppWorkOf", whatsappWorkOfSchema);

export default WhatsAppWorkOf;
