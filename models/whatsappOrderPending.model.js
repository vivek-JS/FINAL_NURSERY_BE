import mongoose from "mongoose";

const rawMessageSchema = new mongoose.Schema(
  {
    whatsappMessageId: { type: String, default: "" },
    body: { type: String, default: "" },
    quotedId: { type: String, default: "" },
    at: { type: Date, default: Date.now },
    editedAt: { type: Date, default: null },
  },
  { _id: false }
);

const duplicateHintSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ["", "today_order", "same_qty", "pending_queue", "placed_pending"],
      default: "",
    },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    pendingId: { type: mongoose.Schema.Types.ObjectId, ref: "WhatsAppOrderPending", default: null },
    orderCode: { type: String, default: "" },
    reason: { type: String, default: "" },
    quantity: { type: Number, default: null },
    farmerMobile: { type: String, default: "" },
    plantLabel: { type: String, default: "" },
    placedToday: { type: Boolean, default: false },
  },
  { _id: false }
);

const whatsappOrderPendingSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "placed", "rejected", "merged"],
      default: "pending",
      index: true,
    },
    whatsappMessageId: { type: String, sparse: true, unique: true },
    messageIds: { type: [String], default: [] },
    groupJid: { type: String, default: "", index: true },
    groupSubject: { type: String, default: "" },
    senderPhone: { type: String, default: "", index: true },
    senderName: { type: String, default: "" },
    threadKey: { type: String, default: "", index: true },
    rawMessage: { type: String, default: "" },
    rawMessages: { type: [rawMessageSchema], default: [] },
    /** Set when a WhatsApp message in this thread was edited. */
    editedAt: { type: Date, default: null },
    parsed: { type: mongoose.Schema.Types.Mixed, default: {} },
    confidence: {
      type: String,
      enum: ["low", "medium", "high"],
      default: "low",
    },
    aiHint: { type: String, default: "" },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    employeeName: { type: String, default: "" },
    employeeJobTitle: { type: String, default: "" },
    salesId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    dealerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    attributionMode: {
      type: String,
      enum: ["", "sales", "dealer"],
      default: "",
    },
    duplicateHints: { type: [duplicateHintSchema], default: [] },
    /** True when ERP already has an active order for this farmer mobile today (IST). */
    alreadyOrderedToday: { type: Boolean, default: false, index: true },
    placedOrderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    placedBy: { type: String, default: "" },
    placedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: "" },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, default: "" },
  },
  { timestamps: true }
);

whatsappOrderPendingSchema.index({ status: 1, createdAt: -1 });
whatsappOrderPendingSchema.index({ threadKey: 1, status: 1, updatedAt: -1 });
whatsappOrderPendingSchema.index({ "parsed.phone": 1, status: 1, createdAt: -1 });

const WhatsAppOrderPending = mongoose.model("WhatsAppOrderPending", whatsappOrderPendingSchema);

export default WhatsAppOrderPending;
