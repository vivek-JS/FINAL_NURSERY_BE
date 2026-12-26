import mongoose from "mongoose";

const packSchema = new mongoose.Schema(
  { name: { type: String, required: true, trim: true }, baseQty: { type: mongoose.Schema.Types.Decimal128, required: true } },
  { _id: false }
);

const itemSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true, index: true },
    category: { type: String, enum: ["FERTILIZER", "SEED"], required: true },
    baseUom: { type: String, default: "KG", trim: true },
    packs: [packSchema],
    gstRate: { type: mongoose.Schema.Types.Decimal128, default: () => mongoose.Types.Decimal128.fromString("0") },
    aliases: { type: [String], default: [] },
    requiresSeedLicence: { type: Boolean, default: false },
    requiresFertilizerLicence: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, collection: "ram_agri_items" }
);

itemSchema.index({ aliases: 1 });

const RamAgriItem = mongoose.models.RamAgriItem || mongoose.model("RamAgriItem", itemSchema);
export default RamAgriItem;