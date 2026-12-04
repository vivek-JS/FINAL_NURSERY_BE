import { Schema, model } from "mongoose";

const inputSchema = new Schema(
  {
    name: { type: String, default: "", trim: true },
    qty: { type: String, default: "", trim: true },
    unit: { type: String, default: "ml", trim: true, maxlength: 24 },
    note: { type: String, default: "", trim: true, maxlength: 200 },
  },
  { _id: false }
);

const doseSchema = new Schema(
  {
    doseNo: { type: Number, required: true, min: 1, max: 50 },
    title: {
      mr: { type: String, default: "", trim: true },
      en: { type: String, default: "", trim: true },
    },
    stage: { type: String, default: "", trim: true },
    offsetDays: { type: Number, required: true, min: 0 },
    method: {
      type: String,
      enum: ["Drenching", "Fertigation", "Foliar", "Other"],
      default: "Drenching",
    },
    inputs: { type: [inputSchema], default: [] },
    messages: {
      mr: { type: String, default: "" },
      hi: { type: String, default: "" },
      en: { type: String, default: "" },
    },
    sendMode: { type: String, enum: ["AUTO", "MANUAL"], default: "MANUAL" },
    sendTime: { type: String, default: "09:00", trim: true },
    waTemplateId: { type: String, default: "", trim: true },
    waApprovalStatus: {
      type: String,
      enum: ["PENDING", "APPROVED", "REJECTED"],
      default: "PENDING",
    },
    smsDltId: { type: String, default: "", trim: true },
  },
  { _id: false }
);

/** D0 — at-planting WhatsApp, before lagwad is recorded (not in 1..N dose table). */
const plantingDoseSchema = new Schema(
  {
    title: {
      mr: { type: String, default: "D0 · लागवड करताना", trim: true },
      en: { type: String, default: "D0 · At planting", trim: true },
    },
    messages: {
      mr: { type: String, default: "" },
      hi: { type: String, default: "" },
      en: { type: String, default: "" },
    },
  },
  { _id: false }
);

const doseScheduleSchema = new Schema(
  {
    plantId: { type: Schema.Types.ObjectId, ref: "PlantCms", required: true },
    subtypeId: { type: Schema.Types.ObjectId, required: true },
    plantName: { type: String, default: "", trim: true },
    subtypeName: { type: String, default: "", trim: true },
    version: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["DRAFT", "PUBLISHED", "ARCHIVED"],
      default: "DRAFT",
      index: true,
    },
    plantingDose: { type: plantingDoseSchema, default: () => ({}) },
    doses: { type: [doseSchema], default: [] },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

doseScheduleSchema.index({ plantId: 1, subtypeId: 1, status: 1 });
doseScheduleSchema.index(
  { plantId: 1, subtypeId: 1 },
  { unique: true, partialFilterExpression: { status: "PUBLISHED" } }
);

const DoseSchedule = model("DoseSchedule", doseScheduleSchema);
export default DoseSchedule;
