import mongoose from "mongoose";

const movementSchema = new mongoose.Schema(
  {
    idempotencyKey: { type: String, required: true, unique: true, trim: true },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriItem", required: true, index: true },
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriBatch", required: true, index: true },
    lotNo: { type: String, required: true, trim: true },
    expiry: { type: Date },
    qtyDelta: { type: mongoose.Schema.Types.Decimal128, required: true },
    qtyAfter: { type: mongoose.Schema.Types.Decimal128, required: true },
    reason: {
      type: String,
      enum: ["OPENING", "GRN", "SELL_RESERVE", "SELL_RELEASE", "ADJUST"],
      required: true,
      index: true,
    },
    refType: { type: String, default: "" },
    refId: { type: mongoose.Schema.Types.ObjectId },
    refNo: { type: String, default: "" },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true, collection: "ram_agri_stock_movements" }
);

movementSchema.index({ itemId: 1, createdAt: -1 });

const RamAgriStockMovement =
  mongoose.models.RamAgriStockMovement || mongoose.model("RamAgriStockMovement", movementSchema);
export default RamAgriStockMovement;
