import mongoose from "mongoose";

const villageCountSchema = new mongoose.Schema(
  {
    villageName: { type: String, required: true, trim: true },
    count: { type: Number, required: true, min: 0 },
  },
  { _id: true }
);

const gadVillageAttendanceSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    date: { type: String, required: true, index: true }, // YYYY-MM-DD
    section: {
      type: String,
      enum: ["primary", "secondary"],
      default: "secondary",
      index: true,
    },
    gadName: { type: String, default: "", trim: true, index: true },
    villages: { type: [villageCountSchema], default: [] },
    totalLadies: { type: Number, default: 0, min: 0 },
    totalGents: { type: Number, default: 0, min: 0 },
    totalWorkers: { type: Number, default: 0, min: 0 },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "" },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    approvedBy: { type: String, default: "" },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

gadVillageAttendanceSchema.index({ status: 1, date: -1, createdAt: -1 });

const GadVillageAttendance = mongoose.model(
  "GadVillageAttendance",
  gadVillageAttendanceSchema
);

export default GadVillageAttendance;
