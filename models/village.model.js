import mongoose, { Schema, model } from "mongoose";

const villageSchema = new Schema(
  {
    village: { type: String, required: true, trim: true },
    taluka: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true },
    stateName: { type: String, default: "" },
    /** WGS84 point, suitable for plotting on Google Maps. */
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    farmerCount: { type: Number, default: 0 },
    geoStatus: {
      type: String,
      enum: ["ok", "ambiguous", "not_found", "skipped"],
      default: "not_found",
    },
    geoNote: { type: String, default: "" },
    formattedAddress: { type: String, default: "" },
    geoSource: { type: String, default: "" },
  },
  { timestamps: true }
);

villageSchema.index({ village: 1, taluka: 1, district: 1 }, { unique: true });
villageSchema.index({ geoStatus: 1 });

const Village = model("Village", villageSchema);
export default Village;
