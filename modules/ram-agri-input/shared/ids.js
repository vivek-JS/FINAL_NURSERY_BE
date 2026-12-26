import mongoose from "mongoose";

const sequenceSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    seq: { type: Number, default: 0 },
  },
  { collection: "ram_agri_sequences" }
);

const RamAgriSequence =
  mongoose.models.RamAgriSequence || mongoose.model("RamAgriSequence", sequenceSchema);

/** Indian FY label Apr–Mar e.g. FY2526 for Apr 2025 – Mar 2026 */
export function currentFinancialYearLabel(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth() + 1;
  const startYear = m >= 4 ? y : y - 1;
  const endYear = startYear + 1;
  return `FY${String(startYear).slice(-2)}${String(endYear).slice(-2)}`;
}

/**
 * @param {"SO"|"PO"} prefix
 */
export async function nextDocumentNumber(prefix) {
  const fy = currentFinancialYearLabel();
  const key = `RAI:${prefix}:${fy}`;
  const doc = await RamAgriSequence.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  const n = String(doc.seq).padStart(6, "0");
  return `${prefix}-${fy}-${n}`;
}