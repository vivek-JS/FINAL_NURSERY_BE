import mongoose from "mongoose";
import PlantSlot from "../models/slots.model.js";
import { isSlotExpiredByEndDay } from "../services/pastDueSlotRollover.service.js";

const OVERRIDE_ROLES = new Set(["SUPER_ADMIN", "SUPERADMIN"]);

export function canOverrideExpiredSlotBooking(user) {
  const role = String(user?.role || user?.jobTitle || "").toUpperCase();
  return OVERRIDE_ROLES.has(role);
}

function toSlotOid(id) {
  return id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id));
}

/**
 * One slot's counters only. Plant-year documents also hold every variety's
 * sowing batches; pulling the whole subtype into Node is what makes a sown
 * order update slow.
 */
async function aggregateOneSlot(slotId, session, project) {
  const oid = toSlotOid(slotId);
  const agg = PlantSlot.aggregate([
    { $match: { "subtypeSlots.slots._id": oid } },
    { $unwind: "$subtypeSlots" },
    { $unwind: "$subtypeSlots.slots" },
    { $match: { "subtypeSlots.slots._id": oid } },
    { $project: project },
    { $limit: 1 },
  ]);
  if (session) agg.session(session);
  const [row] = await agg;
  return row || null;
}

const slotCounterProject = {
  _id: "$subtypeSlots.slots._id",
  startDay: "$subtypeSlots.slots.startDay",
  endDay: "$subtypeSlots.slots.endDay",
  month: "$subtypeSlots.slots.month",
  availablePlants: "$subtypeSlots.slots.availablePlants",
  availablePlantsMaterialized: {
    $switch: {
      branches: [
        {
          case: { $eq: ["$subtypeSlots.slots.availablePlantsMaterialized", true] },
          then: true,
        },
        {
          case: { $eq: ["$subtypeSlots.slots.availablePlantsMaterialized", false] },
          then: false,
        },
      ],
      default: {
        $anyElementTrue: {
          $map: {
            input: { $ifNull: ["$subtypeSlots.slots.slotTrail", []] },
            as: "t",
            in: { $eq: ["$$t.action", "AVAILABLE_PLANTS_UPDATED"] },
          },
        },
      },
    },
  },
  originalTotalPlants: "$subtypeSlots.slots.originalTotalPlants",
  totalBookedPlants: "$subtypeSlots.slots.totalBookedPlants",
  totalPlants: "$subtypeSlots.slots.totalPlants",
  primarySowed: "$subtypeSlots.slots.primarySowed",
  officeSowed: "$subtypeSlots.slots.officeSowed",
  plantsSowed: "$subtypeSlots.slots.plantsSowed",
  actualPlants: "$subtypeSlots.slots.actualPlants",
  actualReadyPlants: "$subtypeSlots.slots.actualReadyPlants",
  closingStock: "$subtypeSlots.slots.closingStock",
  buffer: "$subtypeSlots.slots.buffer",
  bufferAmount: "$subtypeSlots.slots.bufferAmount",
  effectiveBuffer: "$subtypeSlots.slots.effectiveBuffer",
  excessiveSowing: "$subtypeSlots.slots.excessiveSowing",
  orderReservedPlants: "$subtypeSlots.slots.orderReservedPlants",
  sowingInProgressCount: {
    $size: { $ifNull: ["$subtypeSlots.slots.sowingInProgress", []] },
  },
};

export async function findSlotRowByBookingSlotId(bookingSlotId, session = null) {
  if (!bookingSlotId || !mongoose.isValidObjectId(String(bookingSlotId))) {
    return null;
  }
  return aggregateOneSlot(bookingSlotId, session, slotCounterProject);
}

/** Slot counters plus whether the plant allows sowing. Used inside updateOrder. */
export async function loadSlotForOrderUpdate(slotId, session = null) {
  if (!slotId || !mongoose.isValidObjectId(String(slotId))) return null;
  const row = await aggregateOneSlot(slotId, session, {
    slot: slotCounterProject,
    plantId: "$plantId",
  });
  if (!row?.slot) return null;
  let sowingAllowed = false;
  if (row.plantId) {
    let plantQuery = mongoose.model("PlantCms").findById(row.plantId).select("sowingAllowed");
    if (session) plantQuery = plantQuery.session(session);
    const plant = await plantQuery.lean();
    sowingAllowed = Boolean(plant?.sowingAllowed);
  }
  return { slot: row.slot, sowingAllowed };
}

/** Block new bookings / slot subtract on expired delivery windows (Super Admin may override). */
export async function assertBookingSlotOpenForNewAllocation(
  bookingSlotId,
  user,
  session = null,
  preloadedSlot = undefined
) {
  if (!bookingSlotId || canOverrideExpiredSlotBooking(user)) return;
  const slot =
    preloadedSlot !== undefined
      ? preloadedSlot
      : await findSlotRowByBookingSlotId(bookingSlotId, session);
  if (!slot) return;
  if (isSlotExpiredByEndDay(slot)) {
    const label =
      slot.startDay && slot.endDay
        ? `${slot.startDay}–${slot.endDay}`
        : "selected window";
    const err = new Error(
      `Delivery window ${label} has expired. Use today's active slot; roll lagwad first.`
    );
    err.statusCode = 400;
    throw err;
  }
}
