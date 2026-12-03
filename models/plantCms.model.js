import { Schema, model } from "mongoose";
import PlantSlot from "./slots.model.js";

const plantSubtypeSchema = new Schema({
  name: { type: String, required: true },
  description: { type: String },
  characteristics: { type: Map, of: String },
  rates: { type: [Number], default: [] }, // Per-subtype list prices in DB; callers often use rates[0] as the active rate
  monthlyRates: {
    type: [{
      month: {
        type: String,
        enum: ["January","February","March","April","May","June","July","August","September","October","November","December"],
        required: true,
      },
      rate: { type: Number, default: 0 },
    }],
    default: [],
  }, // Per-month rate overrides; if set for a month, takes priority over rates[0]
  raisingRate: { type: Number, default: 0 }, // Rate when farmer gives seed (RAISING)
  /**
   * When false, subtype uses the global non-billable DC sequence and DC plant
   * labels omit variety / "15 No" style subtype names (plant name only).
   * Existing subtypes default to billable.
   */
  isBillable: { type: Boolean, default: true },
  dailyDispatch: { type: Number, default: 0 }, // Daily dispatch capacity for this subtype
  buffer: { type: Number, default: 0 }, // Buffer at plant subtype level
  plantReadyDays: { type: Number, default: 0 }, // Number of days for plant to be ready from sowing
  /**
   * Subtype override for complete-sow / sowing-entry mortality %.
   * When set, wins over plant.sowingMortality (e.g. Papaya Pandurang 40 vs Taiwan 15).
   */
  sowingMortality: { type: Number, default: null },
  slotDays: { type: Number, required: true }, // Number of days per slot for this subtype
  slotStartDate: { type: String, required: true }, // Start date for slot generation (YYYY-MM-DD or DD-MM-YYYY format)
  slotEndDate: { type: String, required: true }, // End date for slot generation (YYYY-MM-DD or DD-MM-YYYY format)
  slotCapacity: { type: Number, required: true }, // Total plants per slot for this subtype
});

const plantSchema = new Schema({
  name: { type: String, required: true },
  subtypes: [plantSubtypeSchema], // Array of embedded subtypes
  addedBy: { type: Schema.Types.ObjectId, ref: "User" },
  createdAt: { type: Date, default: Date.now },
  slotSize: { type: Number, default: 5, required: true }, // Slot size in days
  buffer: { type: Number, default: 0 }, // Buffer at plant level
  /**
   * Extra free plants given per FULL packing crate (not varti).
   * Pack qty = orderQty + fullCrates * freePlantsPerCrate; DC/invoice stay on orderQty.
   * e.g. watermelon = 1.
   */
  freePlantsPerCrate: { type: Number, default: 0 },
  sowingAllowed: { type: Boolean, default: false }, // Whether sowing is allowed for this plant
  dailyDispatchCapacity: { type: Number, default: 2000 }, // Daily dispatch capacity for this plant
  /** Extra seed % on company packet requests (often kept in sync with sowingMortality). */
  sowingBuffer: { type: Number, default: 0 },
  /**
   * Expected mortality % for complete-sow + sowing-entry Excess:
   * Excess = sowed − round(sowed × sowingMortality / 100) − cover.
   * Copied onto each batch as sowingBufferPct / bufferPlants.
   */
  sowingMortality: { type: Number, default: 10 },
});

// Auto slot generation removed - slots are now managed through dedicated slot management system

// Middleware to delete slots after plant removal
plantSchema.post("remove", async function (doc) {
  try {
    await PlantSlot.deleteMany({ plantId: doc._id });
    // console.log(`Slots for plant ${doc._id} have been deleted.`);
  } catch (error) {
    // console.error(`Error deleting slots for plant ${doc._id}:`, error);
  }
});

const PlantCms = model("PlantCms", plantSchema);
export default PlantCms;
