import mongoose from "mongoose";

/**
 * One hardening daily stats WhatsApp post per IST day.
 * Farmers arrived + YouTube / Facebook / Instagram counts.
 */
const whatsappHardeningDailyStatsSchema = new mongoose.Schema(
  {
    reportDate: { type: String, required: true, unique: true, index: true }, // YYYY-MM-DD IST
    farmersArrived: { type: Number, default: null },
    youtube: { type: Number, default: null },
    facebook: { type: Number, default: null },
    insta: { type: Number, default: null },
    rawMessage: { type: String, default: "" },
    senderPhone10: { type: String, default: "", trim: true },
    senderName: { type: String, default: "", trim: true },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "" },
    groupSubject: { type: String, default: "" },
    editedAt: { type: Date, default: null },
    source: { type: String, enum: ["whatsapp", "manual"], default: "whatsapp" },
  },
  { timestamps: true }
);

const WhatsAppHardeningDailyStats = mongoose.model(
  "WhatsAppHardeningDailyStats",
  whatsappHardeningDailyStatsSchema
);

export default WhatsAppHardeningDailyStats;
