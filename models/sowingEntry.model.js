import { Schema, model } from "mongoose";
import { applySowingExpected, updateTouchesOnlyExpected } from "../utility/stockExpected.js";

/**
 * One sowing entry. Variety is a field, not a separate collection.
 * Cover and linked orders live on this document. No slot link.
 */
const sowingEntrySchema = new Schema(
  {
    sourceBatchId: { type: Schema.Types.ObjectId, required: true, unique: true },
    sowingRequestId: { type: Schema.Types.ObjectId, ref: "SowingRequest", index: true },
    requestNumber: { type: String, default: "", trim: true, index: true },
    /** Shown in the sow-date column instead of the date. June is Old/June. The date stays stored. */
    sowingName: { type: String, default: "", trim: true },
    plantId: { type: Schema.Types.ObjectId, ref: "PlantCms", required: true, index: true },
    plantName: { type: String, default: "", trim: true },
    subtypeId: { type: Schema.Types.ObjectId, index: true },
    subtypeName: { type: String, default: "", trim: true },
    shedName: { type: String, default: "", trim: true },
    /** Source nursery site code from CMS, e.g. GH. Variety stays the booked name. */
    nurseryCode: { type: String, default: "", trim: true, uppercase: true },
    /** Truck batch stamped when ready plants are received. */
    batchNumber: { type: String, default: "", trim: true },
    /** Ready-plants sowing. Pending until Received complete. */
    readyPlants: { type: Boolean, default: false },
    readyPlantsReceived: { type: Boolean, default: true },
    /** Plants that arrived on trucks. The order size stays on plantsSowed. */
    plantsReceived: { type: Number, default: 0, min: 0 },
    receiveReceipts: [
      {
        at: { type: Date, default: Date.now },
        plants: { type: Number, default: 0, min: 0 },
        batchNumber: { type: String, default: "", trim: true },
        shedName: { type: String, default: "", trim: true },
        laboursLadies: { type: Number, default: 0, min: 0 },
        laboursGents: { type: Number, default: 0, min: 0 },
        by: { type: Schema.Types.ObjectId, ref: "User" },
      },
    ],
    year: { type: Number, index: true },
    sowingDate: { type: String, default: "" },
    /** YYYY-MM-DD for variety and overall date filters. */
    sowDay: { type: String, default: "", index: true },
    plantReadyDate: { type: String, default: "" },
    /** Day the plants leave. Set on the complete form; suggested as the covered batch date. DD-MM-YYYY. */
    out: { type: String, default: "" },
    plantsSowed: { type: Number, default: 0, min: 0 },
    orderCoveredPlants: { type: Number, default: 0, min: 0 },
    sowingBufferPct: { type: Number, default: 0, min: 0 },
    bufferPlants: { type: Number, default: 0, min: 0 },
    excessPlants: { type: Number, default: 0, min: 0 },
    mortalityMovedToExcess: { type: Number, default: 0, min: 0 },
    excessMovedToMortality: { type: Number, default: 0, min: 0 },
    noMortalityReserve: { type: Boolean, default: false },
    /** sowing = seed sow. komb = plants that came out. excess = plants still left from a sowing. */
    entryKind: {
      type: String,
      enum: ["sowing", "komb", "excess"],
      default: "sowing",
      index: true,
    },
    /** The one excess sowing named Old for this variety. Later old-batch saves add onto it. */
    oldBatch: { type: Boolean, default: false, index: true },
    /** Excess entry created from this sowing. Empty on a normal sow and on komb. */
    sourceEntryId: { type: Schema.Types.ObjectId, ref: "SowingEntry", default: null },
    isIrrelevant: { type: Boolean, default: false },
    /**
     * In-stock plan sowing. Dispatches since the virtual-out date
     * are taken from these rows only. The plants stay on the entry.
     */
    stockPlan: { type: Boolean, default: false, index: true },
    /** Counted bench stock. Keeps its name, and does not take the Fresh virtual-out pass. */
    stockCount: { type: Boolean, default: false },
    /** Plants still on the bench when a second sowing was marked finished after a load. */
    closedLeftoverPlants: { type: Number, default: 0, min: 0 },
    linkedOrderIds: [{ type: Schema.Types.ObjectId, ref: "Order" }],
    /** Plants this sowing took from each linked order. The sowing list reads this, not the order array. */
    orderCovers: [
      {
        orderId: { type: Schema.Types.ObjectId, ref: "Order" },
        plants: { type: Number, default: 0, min: 0 },
        partial: { type: Boolean, default: false },
      },
    ],
    /** Plants that have left on a vehicle. Unloads and returns reduce this. */
    dispatchedPlants: { type: Number, default: 0, min: 0 },
    /** Orders this sowing has dispatched plants to. Separate from the cover link. */
    dispatchedOrders: [
      {
        orderId: { type: Schema.Types.ObjectId, ref: "Order" },
        plants: { type: Number, default: 0, min: 0 },
      },
    ],
    /** Sellable plants still here. Out plants are already subtracted. Can go minus. */
    remainingPlants: { type: Number, default: 0 },
    /** Sellable plants whose ready date is still ahead. Remaining is already after mortality. */
    expectedPlants: { type: Number, default: 0, min: 0 },
    /** CMS mortality plants held on this sowing. */
    expectedMortality: { type: Number, default: 0, min: 0 },
    /** Mortality % used for this sowing. */
    mortalityPct: { type: Number, default: 0, min: 0, max: 50 },
    /** Plants destroyed after sowing. Taken off sellable and remaining. */
    destroyedPlants: { type: Number, default: 0, min: 0 },
    /** Leftover plants sent to a later sowing. */
    plantsTransferredOut: { type: Number, default: 0, min: 0 },
    /** Leftover plants received from an earlier sowing. */
    plantsTransferredIn: { type: Number, default: 0, min: 0 },
    /** Leftover plants stamped as extra bookable excess on this sowing. */
    plantsMarkedSellable: { type: Number, default: 0, min: 0 },
    /** The one ready mix batch for this variety. Source names sit in mixSources. */
    isMixBatch: { type: Boolean, default: false, index: true },
    /** Sowing date, request number, and plants of each arrival, for the out line. */
    mixSources: { type: String, default: "", trim: true },
    /** Each sowing poured into this mix batch, with the plants that came from it. */
    mixInflows: [
      {
        at: { type: Date, default: Date.now },
        plants: { type: Number, default: 0, min: 0 },
        sourceEntryId: { type: Schema.Types.ObjectId, ref: "SowingEntry", default: null },
        sourceBatchId: { type: Schema.Types.ObjectId, default: null },
        requestNumber: { type: String, default: "", trim: true },
        sowingDate: { type: String, default: "", trim: true },
      },
    ],
    transferLog: [
      {
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: "User" },
        plants: { type: Number, default: 0, min: 0 },
        direction: { type: String, enum: ["out", "in", "sellable"], required: true },
        otherEntryId: { type: Schema.Types.ObjectId, ref: "SowingEntry", default: null },
        otherRequestNumber: { type: String, default: "", trim: true },
      },
    ],
  },
  { timestamps: true, collection: "sowingentries" }
);

sowingEntrySchema.index({ plantId: 1, subtypeId: 1, sowDay: -1 });
sowingEntrySchema.index({ sowDay: -1, requestNumber: -1 });
sowingEntrySchema.index({ isIrrelevant: 1, plantId: 1, subtypeId: 1, sowDay: -1 });
sowingEntrySchema.index({ isIrrelevant: 1, remainingPlants: -1, sowDay: -1 });
sowingEntrySchema.index({ linkedOrderIds: 1, sowDay: -1 });

sowingEntrySchema.pre("save", function (next) {
  applySowingExpected(this);
  next();
});

async function refreshSowingExpectedAfterWrite(query) {
  if (query.getOptions()?.skipStockExpectedRefresh) return;
  if (updateTouchesOnlyExpected(query.getUpdate())) return;
  try {
    const { refreshSowingExpected } = await import(
      "../services/stockExpectedRefresh.service.js"
    );
    await refreshSowingExpected(query.getFilter(), {
      session: query.getOptions()?.session || null,
    });
  } catch (err) {
    console.warn("[stockExpected] sowing refresh failed", err?.message || err);
  }
}

sowingEntrySchema.post(
  ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"],
  async function () {
    await refreshSowingExpectedAfterWrite(this);
  }
);

const SowingEntry = model("SowingEntry", sowingEntrySchema);

const rawSowingBulkWrite = SowingEntry.bulkWrite.bind(SowingEntry);
SowingEntry.bulkWrite = async function bulkWriteWithExpected(ops, options = {}) {
  const result = await rawSowingBulkWrite(ops, options);
  if (options?.skipStockExpectedRefresh) return result;
  try {
    const { refreshSowingExpected, filtersFromBulkOps } = await import(
      "../services/stockExpectedRefresh.service.js"
    );
    const filters = filtersFromBulkOps(ops);
    for (const filter of filters) {
      await refreshSowingExpected(filter, { session: options?.session || null });
    }
  } catch (err) {
    console.warn("[stockExpected] sowing bulk refresh failed", err?.message || err);
  }
  return result;
};

export default SowingEntry;
