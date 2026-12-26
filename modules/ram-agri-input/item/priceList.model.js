import mongoose from "mongoose";

const priceListSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriItem", required: true, index: true },
    pack: { type: String, required: true, trim: true },
    channel: { type: String, default: "DEFAULT", trim: true },
    rate: { type: mongoose.Schema.Types.Decimal128, required: true },
    validFrom: { type: Date, default: Date.now },
    validTill: { type: Date },
  },
  { timestamps: true, collection: "ram_agri_price_lists" }
);

priceListSchema.index({ itemId: 1, pack: 1, channel: 1, validFrom: -1 });

const RamAgriPriceList =
  mongoose.models.RamAgriPriceList || mongoose.model("RamAgriPriceList", priceListSchema);
export default RamAgriPriceList;