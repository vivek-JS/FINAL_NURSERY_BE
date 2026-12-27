import mongoose from "mongoose";

const batchSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriItem", required: true, index: true },
    lotNo: { type: String, required: true, trim: true },
    expiry: { type: Date, index: true },
    /** On-hand snapshot. Write only from stock/stock.service.js */
    availableQty: { type: mongoose.Schema.Types.Decimal128, required: true },
  },
  { timestamps: true, collection: "ram_agri_batches" }
);

batchSchema.index({ itemId: 1, lotNo: 1 }, { unique: true });

const RamAgriBatch = mongoose.models.RamAgriBatch || mongoose.model("RamAgriBatch", batchSchema);
export default RamAgriBatch;