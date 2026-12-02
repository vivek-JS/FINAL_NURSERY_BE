import { Schema, model } from "mongoose";

const inputSchema = new Schema(
  {
    name: { type: String, default: "" },
    qty: { type: String, default: "" },
    unit: { type: String, default: "" },
    note: { type: String, default: "" },
  },
  { _id: false }
);

const doseTaskSchema = new Schema(
  {
    cropPlanId: { type: Schema.Types.ObjectId, ref: "CropPlan", required: true },
    orderNo: { type: Number, default: 0 },
    farmerId: { type: Schema.Types.ObjectId, ref: "Farmer", required: true },
    plantId: { type: Schema.Types.ObjectId, required: true },
    subtypeId: { type: Schema.Types.ObjectId, required: true },
    doseNo: { type: Number, required: true },
    scheduleVersion: { type: Number, required: true },
    lagwadDate: { type: Date, required: true },
    snapshot: {
      offsetDays: { type: Number, required: true },
      title: {
        mr: { type: String, default: "" },
        en: { type: String, default: "" },
      },
      stage: { type: String, default: "" },
      method: { type: String, default: "" },
      inputs: { type: [inputSchema], default: [] },
      messages: {
        mr: { type: String, default: "" },
        hi: { type: String, default: "" },
        en: { type: String, default: "" },
      },
      sendMode: { type: String, default: "MANUAL" },
      sendTime: { type: String, default: "09:00" },
    },
    dueDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ["PENDING", "SENT", "DELIVERED", "FAILED", "DONE", "SKIPPED"],
      default: "PENDING",
    },
    sentAt: { type: Date, default: null },
    sentBy: { type: String, default: null },
    skipReason: { type: String, default: "" },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

doseTaskSchema.index({ cropPlanId: 1, doseNo: 1 }, { unique: true });
doseTaskSchema.index({ plantId: 1, subtypeId: 1, doseNo: 1, status: 1 });
doseTaskSchema.index({ status: 1, dueDate: 1 });

const DoseTask = model("DoseTask", doseTaskSchema);
export default DoseTask;
