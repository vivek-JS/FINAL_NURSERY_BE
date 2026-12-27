import mongoose from "mongoose";
import { orderLineSchema } from "../sell/orderLine.schema.js";

const purchaseOrderSchema = new mongoose.Schema(
  {
    no: { type: String, required: true, unique: true, index: true },
    supplierId: { type: mongoose.Schema.Types.ObjectId, ref: "Merchant", required: true, index: true },
    supplierName: { type: String, default: "", trim: true },
    invoiceNo: { type: String, required: true, trim: true, index: true },
    lines: [orderLineSchema],
    deliveryDate: { type: Date, required: true },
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
    stockPosted: { type: Boolean, default: false, index: true },
    stockPostedAt: { type: Date },
    accountsPosted: { type: Boolean, default: false },
    accountsPostedAt: { type: Date },
    sentAt: { type: Date },
    sendFailed: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
    editHistory: [
      {
        at: { type: Date, default: Date.now },
        by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        action: { type: String, enum: ["CREATE", "EDIT", "RECEIVE"], required: true },
        version: { type: Number, default: 1 },
        note: { type: String, default: "" },
        before: { type: mongoose.Schema.Types.Mixed },
        after: { type: mongoose.Schema.Types.Mixed },
      },
    ],
    source: { type: String, enum: ["whatsapp", "web", "android"], default: "whatsapp" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    idempotencyKey: { type: String, required: true, unique: true, trim: true },
  },
  { timestamps: true, collection: "ram_agri_purchase_orders" }
);

purchaseOrderSchema.index({ supplierId: 1, invoiceNo: 1 }, { unique: true });

const RamAgriPurchaseOrder =
  mongoose.models.RamAgriPurchaseOrder || mongoose.model("RamAgriPurchaseOrder", purchaseOrderSchema);
export default RamAgriPurchaseOrder;
