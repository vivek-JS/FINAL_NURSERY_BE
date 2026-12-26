import mongoose from "mongoose";
import { orderLineSchema } from "../sell/orderLine.schema.js";

const purchaseOrderSchema = new mongoose.Schema(
  {
    no: { type: String, required: true, unique: true, index: true },
    supplierId: { type: mongoose.Schema.Types.ObjectId, ref: "Merchant", required: true, index: true },
    lines: [orderLineSchema],
    expectedDate: { type: Date },
    total: { type: mongoose.Schema.Types.Decimal128, required: true },
    status: {
      type: String,
      enum: [
        "DRAFT",
        "PENDING_APPROVAL",
        "CONFIRMED",
        "SENT",
        "PART_RECEIVED",
        "RECEIVED",
        "CLOSED",
        "CANCELLED",
      ],
      default: "DRAFT",
      index: true,
    },
    approvalReason: { type: String, default: "" },
    sentAt: { type: Date },
    sendFailed: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
    source: { type: String, enum: ["whatsapp", "web", "android"], default: "whatsapp" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    idempotencyKey: { type: String, required: true, unique: true, trim: true },
  },
  { timestamps: true, collection: "ram_agri_purchase_orders" }
);

const RamAgriPurchaseOrder =
  mongoose.models.RamAgriPurchaseOrder || mongoose.model("RamAgriPurchaseOrder", purchaseOrderSchema);
export default RamAgriPurchaseOrder;