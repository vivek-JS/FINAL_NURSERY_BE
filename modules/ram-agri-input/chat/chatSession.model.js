import mongoose from "mongoose";

const chatSessionSchema = new mongoose.Schema(
  {
    senderKey: { type: String, required: true, unique: true, index: true },
    sender: { type: String, default: "" },
    channel: { type: String, enum: ["whatsapp", "web", "android"], default: "whatsapp" },
    intent: { type: String, default: "" },
    draft: { type: mongoose.Schema.Types.Mixed, default: {} },
    awaiting: { type: String, default: "" },
    version: { type: Number, default: 1 },
    expiresAt: { type: Date, required: true, index: true },
    lastContentHash: { type: String, default: "" },
    lastContentAt: { type: Date },
  },
  { timestamps: true, collection: "ram_agri_chat_sessions" }
);

chatSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const RamAgriChatSession =
  mongoose.models.RamAgriChatSession || mongoose.model("RamAgriChatSession", chatSessionSchema);
export default RamAgriChatSession;