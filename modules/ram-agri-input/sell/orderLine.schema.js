import mongoose from "mongoose";

export const orderLineSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriItem", required: true },
    itemName: { type: String, default: "" },
    pack: { type: String, required: true, trim: true },
    qty: { type: mongoose.Schema.Types.Decimal128, required: true },
    baseQty: { type: mongoose.Schema.Types.Decimal128 },
    rate: { type: mongoose.Schema.Types.Decimal128 },
    taxRate: { type: mongoose.Schema.Types.Decimal128 },
    amount: { type: mongoose.Schema.Types.Decimal128 },
    ratePending: { type: Boolean, default: false },
    expiry: { type: Date },
    batchNo: { type: String, default: "", trim: true },
    lineRef: { type: String, default: "" },
  },
  { _id: true }
);