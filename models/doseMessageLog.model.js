import { Schema, model } from "mongoose";

const doseMessageLogSchema = new Schema(
  {
    doseTaskId: { type: Schema.Types.ObjectId, ref: "DoseTask", required: true, index: true },
    channel: { type: String, enum: ["WHATSAPP", "SMS"], default: "WHATSAPP" },
    sentAt: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: ["QUEUED", "SENT", "FAILED"],
      default: "QUEUED",
    },
    providerMessageId: { type: String, default: "" },
    errorReason: { type: String, default: "" },
  },
  { timestamps: true }
);

const DoseMessageLog = model("DoseMessageLog", doseMessageLogSchema);
export default DoseMessageLog;
