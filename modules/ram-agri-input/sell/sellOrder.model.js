import mongoose from "mongoose";
import { orderLineSchema } from "./orderLine.schema.js";

const sellOrderSchema = new mongoose.Schema(
  {
    no: { type: String, required: true, unique: true, index: true },
    partyId: { type: mongoose.Schema.Types.ObjectId, ref: "Merchant", required: true, index: true },
    lines: [orderLineSchema],
    payMode: { type: String, enum: ["cash", "udhari"], required: true },
    deliveryDate: { type: Date },
    total: { type: mongoose.Schema.Types.Decimal128, required: true },
    status: {
      type: String,
      enum: ["DRAFT", "PENDING_APPROVAL", "CONFIRMED", "PART_DISPATCHED", "DISPATCHED", "CANCELLED"],
      default: "DRAFT",
      index: true,
    },
    approvalReason: { type: String, default: "" },
    source: { type: String, enum: ["whatsapp", "web", "android"], default: "whatsapp" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    idempotencyKey: { type: String, required: true, unique: true, trim: true },
    version: { type: Number, default: 1 },
  },
  { timestamps: true, collection: "ram_agri_sell_orders" }
);

const RamAgriSellOrder =
  mongoose.models.RamAgriSellOrder || mongoose.model("RamAgriSellOrder", sellOrderSchema);
export default RamAgriSellOrder;