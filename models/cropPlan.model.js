import { Schema, model } from "mongoose";

const lagwadHistorySchema = new Schema(
  {
    date: { type: Date, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    changedAt: { type: Date, default: Date.now },
    reason: { type: String, default: "", trim: true },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
  },
  { _id: false }
);

const doseChipSchema = new Schema(
  {
    doseNo: { type: Number, required: true },
    dueDate: { type: Date, required: true },
    status: { type: String, required: true },
    titleMr: { type: String, default: "" },
    titleEn: { type: String, default: "" },
    inputSummary: { type: String, default: "" },
  },
  { _id: false }
);

const cropPlanSchema = new Schema(
  {
    orderRef: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    orderNo: { type: Number, required: true },
    lineKey: { type: String, required: true },
    farmerId: { type: Schema.Types.ObjectId, ref: "Farmer", required: true },
    farmerName: { type: String, default: "", trim: true },
    village: { type: String, default: "", trim: true },
    mobile: { type: String, default: "" },
    plantId: { type: Schema.Types.ObjectId, ref: "PlantCms", required: true },
    subtypeId: { type: Schema.Types.ObjectId, required: true },
    varietyLabel: { type: String, default: "", trim: true },
    quantity: { type: Number, default: 0 },
    dispatchDate: { type: Date, default: null },
    lagwadDate: { type: Date, default: null },
    status: {
      type: String,
      enum: ["PENDING", "PLANTED", "NOT_PLANTED", "UNREACHABLE", "CANCELLED"],
      default: "PENDING",
    },
    expectedPlantingDate: { type: Date, default: null },
    nextFollowUpDate: { type: Date, default: null },
    /** Last telecaller outcome: NOT_YET | CALL_LATER | NO_ANSWER (null = cleared after lagwad) */
    lastOutcome: {
      type: String,
      enum: ["NOT_YET", "CALL_LATER", "NO_ANSWER", null],
      default: null,
    },
    lastOutcomeAt: { type: Date, default: null },
    attemptNo: { type: Number, default: 0 },
    assignedAgentId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    lagwadHistory: { type: [lagwadHistorySchema], default: [] },
    doseChips: { type: [doseChipSchema], default: [] },
  },
  { timestamps: true }
);

cropPlanSchema.index({ orderRef: 1, lineKey: 1 }, { unique: true });
cropPlanSchema.index({ status: 1, dispatchDate: 1 });
cropPlanSchema.index({ lagwadDate: 1, dispatchDate: 1 });
cropPlanSchema.index({ nextFollowUpDate: 1, status: 1 });
cropPlanSchema.index({ plantId: 1, subtypeId: 1, status: 1 });

const CropPlan = model("CropPlan", cropPlanSchema);
export default CropPlan;
