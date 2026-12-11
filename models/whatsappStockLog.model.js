import { Schema, model } from "mongoose";

/** One WhatsApp stock move: mortality, excess, old, or a vehicle gap. */
const whatsappStockLogSchema = new Schema(
  {
    at: { type: Date, default: Date.now, index: true },
    action: { type: String, required: true, trim: true },
    qty: { type: Number, default: 0 },
    label: { type: String, default: "", trim: true },
    transportId: { type: String, default: "", trim: true },
    /** Plants put back on the batch. A decrease on the vehicle is positive. */
    stockChange: { type: Number, default: 0 },
    /** Plants taken off excess. A vehicle increase is negative, which releases that excess. */
    excessChange: { type: Number, default: 0 },
    note: { type: String, default: "", trim: true },
    entryId: { type: String, default: "", trim: true },
    targetEntryId: { type: String, default: "", trim: true },
    dispatchId: { type: String, default: "", trim: true },
    batchId: { type: String, default: "", trim: true },
    shed: { type: String, default: "", trim: true },
    batchNumber: { type: String, default: "", trim: true },
    sowingDate: { type: String, default: "", trim: true },
    kind: { type: String, default: "", trim: true },
  },
  { collection: "whatsappstocklogs" }
);

whatsappStockLogSchema.index({ at: -1 });

const WhatsAppStockLog = model("WhatsAppStockLog", whatsappStockLogSchema);
export default WhatsAppStockLog;
