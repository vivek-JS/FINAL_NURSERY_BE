import { Schema, model } from "mongoose";

const callTaskSchema = new Schema(
  {
    cropPlanId: { type: Schema.Types.ObjectId, ref: "CropPlan", required: true, index: true },
    farmerId: { type: Schema.Types.ObjectId, ref: "Farmer", required: true },
    agentId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    callDate: { type: Date, default: Date.now },
    callType: {
      type: String,
      enum: ["OUTBOUND_PLANTING_CHECK", "FOLLOW_UP", "RETRY"],
      default: "OUTBOUND_PLANTING_CHECK",
    },
    attemptNo: { type: Number, default: 1 },
    outcome: {
      type: String,
      enum: ["NOT_YET", "CALL_LATER", "NO_ANSWER"],
      required: true,
    },
    notes: { type: String, default: "" },
    durationSec: { type: Number, default: 0 },
    phoneUsed: { type: String, default: "" },
    followUpDate: { type: Date, default: null },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
  },
  { timestamps: true }
);

callTaskSchema.index({ cropPlanId: 1, createdAt: -1 });

const CallTask = model("CallTask", callTaskSchema);
export default CallTask;
