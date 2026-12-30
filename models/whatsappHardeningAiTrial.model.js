import mongoose from "mongoose";

/**
 * Log-only trial: what AI understood from a hardening WhatsApp message the rules could not read.
 * Nothing here is replied to or loaded. Rows delete themselves after 60 days.
 */
const whatsappHardeningAiTrialSchema = new mongoose.Schema(
  {
    whatsappMessageId: { type: String, required: true, unique: true },
    source: { type: String, enum: ["group", "dm"], required: true },
    messageType: { type: String, default: "" },
    /** Phone numbers are already removed. This is the same text the AI received. */
    text: { type: String, required: true },
    status: { type: String, enum: ["ok", "error"], required: true },
    error: { type: String, default: "" },
    model: { type: String, default: "" },
    tookMs: { type: Number, default: 0 },
    ai: { type: mongoose.Schema.Types.Mixed, default: null },
    /** Open vehicles each understood load line would have matched. Read-only lookup. */
    wouldMatch: { type: [mongoose.Schema.Types.Mixed], default: [] },
    /** AI quantities not written as digits in the message: invented, or spelled out like चार हजार. Check these first. */
    inventedQty: { type: [Number], default: [] },
    /** trial = log only; load_fallback = rules missed, AI retried load path */
    mode: { type: String, enum: ["trial", "load_fallback"], default: "trial" },
    loadFallback: { type: mongoose.Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

whatsappHardeningAiTrialSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export default mongoose.model("WhatsappHardeningAiTrial", whatsappHardeningAiTrialSchema);
