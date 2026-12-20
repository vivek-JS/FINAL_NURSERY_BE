import mongoose from "mongoose";

/**
 * One WhatsApp group photo+caption = one farmer field visit by a sales employee.
 * Unique per employee + day + farmer name + village (see uniqueKey).
 */
const whatsappFarmerVisitSchema = new mongoose.Schema(
  {
    visitDate: { type: String, required: true, index: true }, // YYYY-MM-DD IST
    farmerName: { type: String, required: true, trim: true },
    villageName: { type: String, default: "", trim: true, index: true },
    talukaName: { type: String, default: "", trim: true },
    dealerName: { type: String, default: "", trim: true },
    /** Normalized key for unique count: date|phone10|farmer|village */
    uniqueKey: { type: String, required: true, unique: true, index: true },
    employeeUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    employeeName: { type: String, default: "", trim: true },
    employeePhone10: { type: String, required: true, trim: true, index: true },
    hasPhoto: { type: Boolean, default: false },
    caption: { type: String, default: "" },
    rawMessage: { type: String, default: "" },
    /** Set when the WhatsApp caption was edited after the visit was saved. */
    editedAt: { type: Date, default: null },
    whatsappMessageId: { type: String, index: true, sparse: true },
    groupJid: { type: String, default: "", index: true },
    groupSubject: { type: String, default: "" },
    source: {
      type: String,
      enum: ["whatsapp", "manual", "erp"],
      default: "whatsapp",
    },
  },
  { timestamps: true }
);

whatsappFarmerVisitSchema.index({ visitDate: 1, employeePhone10: 1 });
whatsappFarmerVisitSchema.index({ visitDate: 1, villageName: 1 });

const WhatsAppFarmerVisit = mongoose.model("WhatsAppFarmerVisit", whatsappFarmerVisitSchema);

export default WhatsAppFarmerVisit;
