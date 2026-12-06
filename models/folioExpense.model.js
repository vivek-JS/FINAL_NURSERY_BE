import mongoose from "mongoose";

const folioExpenseSchema = new mongoose.Schema(
  {
    categoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "FolioExpenseCategory",
      required: true,
      index: true,
    },
    amount: { type: Number, required: true, min: 0 },
    note: { type: String, default: "" },
    spentAt: { type: Date, required: true, index: true },
    source: {
      type: String,
      enum: ["whatsapp", "dashboard", "import"],
      default: "dashboard",
    },
    importKey: { type: String, unique: true, sparse: true },
    whatsappMessageId: { type: String },
    confirmMessageId: { type: String },
    linkedMessageIds: { type: [String], default: [] },
    senderPhone: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
  },
  { timestamps: true }
);

folioExpenseSchema.index({ linkedMessageIds: 1 });
folioExpenseSchema.index({ whatsappMessageId: 1 }, { sparse: true });
folioExpenseSchema.index({ confirmMessageId: 1 }, { sparse: true });

const FolioExpense = mongoose.model("FolioExpense", folioExpenseSchema);

export default FolioExpense;
