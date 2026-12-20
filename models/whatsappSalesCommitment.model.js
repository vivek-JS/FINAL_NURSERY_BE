import mongoose from "mongoose";

/**
 * Morning "My Commitment Sheet" posts from sales in Mission group.
 * One row per employee per IST day — not a farmer visit.
 */
const whatsappSalesCommitmentSchema = new mongoose.Schema(
  {
    commitmentDate: { type: String, required: true, index: true }, // YYYY-MM-DD IST
    employeeUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    employeeName: { type: String, default: "", trim: true },
    employeePhone10: { type: String, required: true, trim: true, index: true },
    /** date|phone10 */
    uniqueKey: { type: String, required: true, unique: true, index: true },
    rawMessage: { type: String, default: "" },
    items: { type: [String], default: [] },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "" },
    groupSubject: { type: String, default: "" },
    source: { type: String, enum: ["whatsapp", "manual"], default: "whatsapp" },
  },
  { timestamps: true }
);

whatsappSalesCommitmentSchema.index({ commitmentDate: 1, employeePhone10: 1 });

const WhatsAppSalesCommitment = mongoose.model("WhatsAppSalesCommitment", whatsappSalesCommitmentSchema);

export default WhatsAppSalesCommitment;
