import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    refType: { type: String, required: true },
    refId: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { timestamps: true, collection: "ram_agri_idempotency" }
);

const RamAgriIdempotency =
  mongoose.models.RamAgriIdempotency || mongoose.model("RamAgriIdempotency", schema);
export default RamAgriIdempotency;

export async function claimIdempotency(key, refType, refId) {
  try {
    await RamAgriIdempotency.create({ key, refType, refId });
    return { claimed: true };
  } catch (e) {
    if (e?.code === 11000) {
      const row = await RamAgriIdempotency.findOne({ key }).lean();
      return { claimed: false, row };
    }
    throw e;
  }
}