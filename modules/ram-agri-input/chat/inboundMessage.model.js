import mongoose from "mongoose";

const inboundSchema = new mongoose.Schema(
  {
    channel: { type: String, required: true },
    externalId: { type: String, required: true },
    sender: { type: String, default: "", index: true },
    type: { type: String, enum: ["text", "voice", "action"], default: "text" },
    text: { type: String, default: "" },
    transcript: { type: String, default: "" },
    contentHash: { type: String, default: "", index: true },
    status: { type: String, default: "processed" },
    replyText: { type: String, default: "" },
    replyPayload: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true, collection: "ram_agri_inbound_messages" }
);

inboundSchema.index({ channel: 1, externalId: 1 }, { unique: true });

const RamAgriInboundMessage =
  mongoose.models.RamAgriInboundMessage || mongoose.model("RamAgriInboundMessage", inboundSchema);
export default RamAgriInboundMessage;