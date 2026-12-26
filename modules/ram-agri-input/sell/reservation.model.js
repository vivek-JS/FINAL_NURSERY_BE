import mongoose from "mongoose";

const reservationSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriSellOrder", required: true, index: true },
    lineRef: { type: String, required: true },
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriItem", required: true },
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "RamAgriBatch", required: true },
    qty: { type: mongoose.Schema.Types.Decimal128, required: true },
    status: {
      type: String,
      enum: ["HELD", "RELEASED", "DISPATCHED"],
      default: "HELD",
      index: true,
    },
  },
  { timestamps: true, collection: "ram_agri_reservations" }
);

const RamAgriReservation =
  mongoose.models.RamAgriReservation || mongoose.model("RamAgriReservation", reservationSchema);
export default RamAgriReservation;