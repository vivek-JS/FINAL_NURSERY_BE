import mongoose from "mongoose";

const candidateSchema = new mongoose.Schema(
  {
    categoryId: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, default: "" },
    code: { type: String, default: "" },
  },
  { _id: false }
);

const folioExpenseChoiceSchema = new mongoose.Schema(
  {
    phone: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    note: { type: String, default: "" },
    spentAt: { type: Date, required: true },
    rawMessage: { type: String, default: "" },
    userMessageId: { type: String, default: "" },
    candidates: { type: [candidateSchema], default: [] },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

const FolioExpenseChoice = mongoose.model("FolioExpenseChoice", folioExpenseChoiceSchema);

export default FolioExpenseChoice;
