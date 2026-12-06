import mongoose from "mongoose";

const folioExpenseCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    nameKey: { type: String, required: true, unique: true, trim: true },
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    color: { type: String, default: "#94341A" },
    importKey: { type: String, unique: true, sparse: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const FolioExpenseCategory = mongoose.model("FolioExpenseCategory", folioExpenseCategorySchema);

export default FolioExpenseCategory;
