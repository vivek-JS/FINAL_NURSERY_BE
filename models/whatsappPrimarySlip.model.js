import { Schema, model } from "mongoose";

const lineSchema = new Schema(
  {
    size: { type: String, enum: ["R1", "R2", "R3"], required: true },
    plants: { type: Number, default: 0 },
    bottles: { type: Number, default: 0 },
    labOutwardId: { type: Schema.Types.ObjectId, default: null },
    sowId: { type: Schema.Types.ObjectId, default: null },
    primaryOutwardId: { type: Schema.Types.ObjectId, default: null },
  },
  { _id: false }
);

const rawSchema = new Schema(
  {
    whatsappMessageId: { type: String, default: "" },
    body: { type: String, default: "" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const whatsappPrimarySlipSchema = new Schema(
  {
    kind: { type: String, enum: ["receive", "lagwad", "dispatch"], required: true },
    status: { type: String, enum: ["pending", "accepted", "rejected"], default: "accepted" },
    messageIds: { type: [String], default: [] },
    rawMessages: { type: [rawSchema], default: [] },
    groupJid: { type: String, default: "" },
    shed: { type: String, default: "" },
    supervisorName: { type: String, default: "" },
    batchId: { type: Schema.Types.ObjectId, ref: "DispatchBatch", default: null },
    batchNumber: { type: String, default: "" },
    sowDate: { type: String, default: "" },
    laboursLadies: { type: Number, default: 0 },
    laboursGents: { type: Number, default: 0 },
    totalPlants: { type: Number, default: 0 },
    totalBottles: { type: Number, default: 0 },
    /** Tray count from the bottle-tray pair, such as 113 in 113/3390. */
    trays: { type: Number, default: 0 },
    /** Calculated: total plants / (ladies + gents). Not taken from the slip. */
    plantsPerPerson: { type: Number, default: 0 },
    lines: { type: [lineSchema], default: [] },
  },
  { timestamps: true }
);

whatsappPrimarySlipSchema.index({ messageIds: 1 });
whatsappPrimarySlipSchema.index({ status: 1, createdAt: 1 });
whatsappPrimarySlipSchema.index({ updatedAt: -1 });

const WhatsAppPrimarySlip = model("WhatsAppPrimarySlip", whatsappPrimarySlipSchema);
export default WhatsAppPrimarySlip;
