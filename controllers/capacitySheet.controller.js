import mongoose from "mongoose";
import moment from "moment";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import Order from "../models/order.model.js";
import { availableCardGroups, excessWindowForPlant, foldedReadyVarietyKeys, loadBedExcessAdjustments, loadBoardSowingEntries, nameKey } from "../utility/bedExcessSplit.js";
import { applySowingGapBoardMetrics } from "../utility/sowingGapSummaryMetrics.js";
import {
  getNativeDeliveryCohortOrders,
  getRemainingToDispatchQty,
  groupOrdersByDeliverySlot,
} from "../utility/slotDispatchStats.js";
import { orderPlantRemaining } from "../services/orderSowCover.plan.js";
import {
  IST_OFFSET,
  slotDayEndMoment,
  slotDayStartMoment,
  slotWindowToDeliveryUtcRange,
} from "../utility/istSlotDate.js";
import { loadShedStockPayload } from "../services/capacityShedStock.service.js";
import { loadSmartShedPayload } from "../services/smartShedCapacity.service.js";
import { storedShownExcess } from "../utility/sowingBatchExcessStamp.js";
import {
  canBookFromExcess,
  capacityStatus,
  capacityYearsForRange,
  majoritySeedPlan,
  slotDaySortKey,
  slotOverlapsRange,
} from "../utility/capacitySheetMetrics.js";
import {
  BOARD_TABLE_DAYS,
  OVERDUE_LOOKBACK_DAYS,
  boardRowHasNumbers,
  buildBoardRow,
  buildBoardSummary,
  dueSowItems,
  parseGroupDays,
  shedStockByVariety,
  varietyKey,
} from "../utility/capacityBoardMetrics.js";
import { createShortTtlCache } from "../utility/shortTtlCache.js";
import {
  boardExcessForVariety,
  capacityBoardIncludeBatch,
  excessSlotsFromEntries,
  futureReadyBoardSlots,
} from "../utility/capacityBoardExcess.js";
import { excessLinesForVariety } from "../modules/sowingEntries/excessLinesForVariety.js";

const boardCache = createShortTtlCache(45_000);

const ORDER_SELECT =
  "_id orderId orderStatus numberOfPlants additionalPlants sowingDone sowingCoverSources sowingPartialCover leftoverFromIncomplete deliveryDate quotaSource pastDueSlotRollover pastDueSlotRolloverAt plantName plantSubtype sowingPlan farmer";

const DELIVERY_ORDER_FILTER = {
  deliveryDate: { $exists: true, $ne: null },
  orderStatus: { $nin: ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"] },
  $or: [
    { quotaSource: { $ne: "dealer" } },
    { quotaSource: { $exists: false } },
    { quotaSource: null },
  ],
};

function mongoSlotDayKey(dateExpr) {
  return {
    $let: {
      vars: { parts: { $split: [{ $ifNull: [dateExpr, ""] }, "-"] } },
      in: {
        $cond: [
          { $eq: [{ $size: "$$parts" }, 3] },
          {
            $convert: {
              input: {
                $concat: [
                  { $arrayElemAt: ["$$parts", 2] },
                  { $arrayElemAt: ["$$parts", 1] },
                  { $arrayElemAt: ["$$parts", 0] },
                ],
              },
              to: "int",
              onError: null,
              onNull: null,
            },
          },
          null,
        ],
      },
    },
  };
}

function deliveryBoundsForSlots(slots) {
  let minStart = null;
  let maxEnd = null;
  for (const slot of slots) {
    const start = slotDayStartMoment(slot.slotStartDay);
    const end = slotDayEndMoment(slot.slotEndDay);
    if (start && (!minStart || start.isBefore(minStart))) minStart = start;
    if (end && (!maxEnd || end.isAfter(maxEnd))) maxEnd = end;
  }
  if (!minStart || !maxEnd) return null;
  return {
    start: minStart.clone().utc().toDate(),
    end: maxEnd.clone().utc().toDate(),
  };
}

function num(n) {
  return Number(n) || 0;
}

function seedLabel(code) {
  if (code === "RAISING") return "Raising";
  if (code === "MIXED") return "Mixed";
  return "Company";
}

function rowFromMetrics(slot, metrics, orders) {
  const booked = num(metrics.totalBookedPlants);
  const covered = num(metrics.bookedCoveredPlants);
  const primarySowed = num(metrics.primarySowed) || num(slot.primarySowed);
  const sowed = covered > 0 ? covered : primarySowed;
  const gap = num(metrics.bookedUncoveredPlants);
  const excess = num(metrics.excessAvailableForBooking);
  const bookable = canBookFromExcess(excess, gap);
  const status = capacityStatus({ gap, excess });
  return {
    slotId: String(slot.slotId),
    startDay: slot.slotStartDay,
    endDay: slot.slotEndDay,
    booked,
    sowed,
    primarySowed,
    survivors: num(metrics.sowedActualPlants),
    expectedMortality: num(metrics.sowedExpectedMortality),
    gap,
    excess,
    canBook: bookable,
    status,
    seedPlan: majoritySeedPlan(orders),
  };
}

function sumRows(rows) {
  return rows.reduce(
    (acc, row) => ({
      booked: acc.booked + row.booked,
      sowed: acc.sowed + row.sowed,
      primarySowed: acc.primarySowed + (Number(row.primarySowed) || 0),
      gap: acc.gap + row.gap,
      excess: acc.excess + row.excess,
      canBook: acc.canBook + row.canBook,
    }),
    { booked: 0, sowed: 0, primarySowed: 0, gap: 0, excess: 0, canBook: 0 }
  );
}

async function loadSheetContext({ from, to, plantId, subtypeId, unbounded = false }) {
  const plantQuery = { sowingAllowed: true };
  if (plantId && mongoose.Types.ObjectId.isValid(plantId)) {
    plantQuery._id = new mongoose.Types.ObjectId(plantId);
  }
  const plants = await PlantCms.find(plantQuery).select("_id name subtypes sowingBuffer").lean();
  if (!plants.length) return { plants: [], slots: [], orders: [] };

  const plantIds = plants.map((p) => p._id);
  const fromKey = unbounded ? null : Number(from.format("YYYYMMDD"));
  const toKey = unbounded ? null : Number(to.format("YYYYMMDD"));
  const startKey = mongoSlotDayKey("$$slot.startDay");
  const endKey = mongoSlotDayKey("$$slot.endDay");
  const slotMatch = {
    plantId: { $in: plantIds },
    ...(unbounded ? {} : { year: { $in: capacityYearsForRange(from, to) } }),
  };

  const slots = await PlantSlot.aggregate([
    { $match: slotMatch },
    {
      $project: {
        plantId: 1,
        subtypeSlots: {
          $map: {
            input: "$subtypeSlots",
            as: "st",
            in: {
              subtypeId: "$$st.subtypeId",
              slots: {
                $map: {
                  input: {
                    $filter: {
                      input: { $ifNull: ["$$st.slots", []] },
                      as: "slot",
                      cond: {
                        $let: {
                          vars: { startKey, endKey },
                          in: {
                            $and: [
                              { $ne: ["$$startKey", null] },
                              { $ne: ["$$endKey", null] },
                              ...(unbounded
                                ? []
                                : [
                                    { $gte: ["$$endKey", fromKey] },
                                    { $lte: ["$$startKey", toKey] },
                                  ]),
                              ...(subtypeId && mongoose.Types.ObjectId.isValid(subtypeId)
                                ? [
                                    {
                                      $eq: [
                                        "$$st.subtypeId",
                                        new mongoose.Types.ObjectId(subtypeId),
                                      ],
                                    },
                                  ]
                                : []),
                            ],
                          },
                        },
                      },
                    },
                  },
                  as: "slot",
                  in: {
                    slotId: "$$slot._id",
                    slotStartDay: "$$slot.startDay",
                    slotEndDay: "$$slot.endDay",
                    primarySowed: { $ifNull: ["$$slot.primarySowed", 0] },
                    sowingBatches: {
                      $map: {
                        input: { $ifNull: ["$$slot.sowingBatches", []] },
                        as: "batch",
                        in: {
                          batchId: "$$batch._id",
                          plantsSowed: { $ifNull: ["$$batch.plantsSowed", 0] },
                          destroyedPlants: { $ifNull: ["$$batch.destroyedPlants", 0] },
                          orderCoveredPlants: { $ifNull: ["$$batch.orderCoveredPlants", 0] },
                          noMortalityReserve: { $ifNull: ["$$batch.noMortalityReserve", false] },
                          isExcessiveSowing: { $ifNull: ["$$batch.isExcessiveSowing", false] },
                          isIrrelevant: { $ifNull: ["$$batch.isIrrelevant", false] },
                          plantReadyDate: { $ifNull: ["$$batch.plantReadyDate", ""] },
                          sowingBufferPct: "$$batch.sowingBufferPct",
                          mortalityMovedToExcess: {
                            $ifNull: ["$$batch.mortalityMovedToExcess", 0],
                          },
                          excessMovedToMortality: {
                            $ifNull: ["$$batch.excessMovedToMortality", 0],
                          },
                          excessAllocations: {
                            $map: {
                              input: { $ifNull: ["$$batch.excessAllocations", []] },
                              as: "a",
                              in: { plants: { $ifNull: ["$$a.plants", 0] } },
                            },
                          },
                          linkedOrderIds: { $ifNull: ["$$batch.linkedOrderIds", []] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    { $unwind: "$subtypeSlots" },
    { $unwind: "$subtypeSlots.slots" },
    {
      $project: {
        plantId: 1,
        subtypeId: "$subtypeSlots.subtypeId",
        slotId: "$subtypeSlots.slots.slotId",
        slotStartDay: "$subtypeSlots.slots.slotStartDay",
        slotEndDay: "$subtypeSlots.slots.slotEndDay",
        primarySowed: "$subtypeSlots.slots.primarySowed",
        sowingBatches: "$subtypeSlots.slots.sowingBatches",
      },
    },
  ]);

  const bounds = deliveryBoundsForSlots(slots);
  if (!bounds) return { plants, slots, orders: [] };

  const orders = await Order.find({
    plantName: { $in: plantIds },
    ...(subtypeId && mongoose.Types.ObjectId.isValid(subtypeId)
      ? { plantSubtype: new mongoose.Types.ObjectId(subtypeId) }
      : {}),
    ...DELIVERY_ORDER_FILTER,
    deliveryDate: { $gte: bounds.start, $lte: bounds.end },
  })
    .select(ORDER_SELECT)
    .lean();

  return { plants, slots, orders };
}

function sowingBufferByPlant(plants) {
  return new Map(
    (plants || []).map((plant) => [String(plant._id), Math.max(0, Number(plant.sowingBuffer) || 0)])
  );
}

function buildSheet({ plants, slots, orders, from, to, plantId, subtypeId, unbounded = false }) {
  const inRange = slots.filter((slot) => {
    if (plantId && String(slot.plantId) !== String(plantId)) return false;
    if (subtypeId && String(slot.subtypeId) !== String(subtypeId)) return false;
    if (unbounded) return true;
    return slotOverlapsRange(slot.slotStartDay, slot.slotEndDay, from, to);
  });

  const metricsBySlot = applySowingGapBoardMetrics(inRange, orders, sowingBufferByPlant(plants), {
    todayYmd: moment().utcOffset(IST_OFFSET).format("YYYY-MM-DD"),
  });
  const ordersBySubtype = new Map();
  for (const order of orders) {
    const key = `${String(order.plantName)}-${String(order.plantSubtype)}`;
    if (!ordersBySubtype.has(key)) ordersBySubtype.set(key, []);
    ordersBySubtype.get(key).push(order);
  }
  const slotsBySubtype = new Map();
  for (const slot of inRange) {
    const key = `${String(slot.plantId)}-${String(slot.subtypeId)}`;
    if (!slotsBySubtype.has(key)) slotsBySubtype.set(key, []);
    slotsBySubtype.get(key).push(slot);
  }
  const cohortBySlot = new Map();
  for (const [key, subtypeSlots] of slotsBySubtype) {
    const grouped = groupOrdersByDeliverySlot(
      ordersBySubtype.get(key) || [],
      subtypeSlots.map((slot) => ({
        _id: slot.slotId,
        startDay: slot.slotStartDay,
        endDay: slot.slotEndDay,
      }))
    );
    for (const [id, list] of grouped) {
      cohortBySlot.set(id, getNativeDeliveryCohortOrders(list));
    }
  }

  const byPlant = new Map();
  for (const plant of plants) {
    if (plantId && String(plant._id) !== String(plantId)) continue;
    byPlant.set(String(plant._id), {
      plantId: String(plant._id),
      plantName: plant.name,
      subtypes: new Map(
        (plant.subtypes || [])
          .filter((st) => !subtypeId || String(st._id) === String(subtypeId))
          .map((st) => [
            String(st._id),
            {
              subtypeId: String(st._id),
              subtypeName: st.name,
              slots: [],
              orders: [],
            },
          ])
      ),
    });
  }

  for (const slot of inRange) {
    const plant = byPlant.get(String(slot.plantId));
    if (!plant) continue;
    const subtype = plant.subtypes.get(String(slot.subtypeId));
    if (!subtype) continue;
    const slotId = String(slot.slotId);
    const cohort = cohortBySlot.get(slotId) || [];
    subtype.orders.push(...cohort);
    subtype.slots.push(rowFromMetrics(slot, metricsBySlot.get(slotId) || {}, cohort));
  }

  const plantRows = [];
  for (const plant of byPlant.values()) {
    const subtypes = [];
    for (const subtype of plant.subtypes.values()) {
      if (!subtype.slots.length) continue;
      subtype.slots.sort(
        (a, b) => (slotDaySortKey(a.startDay) || 0) - (slotDaySortKey(b.startDay) || 0)
      );
      const totals = sumRows(subtype.slots);
      subtypes.push({
        subtypeId: subtype.subtypeId,
        subtypeName: subtype.subtypeName,
        seedPlan: majoritySeedPlan(subtype.orders),
        seedPlanLabel: seedLabel(majoritySeedPlan(subtype.orders)),
        deliveryFrom: subtype.slots[0].startDay,
        deliveryTo: subtype.slots[subtype.slots.length - 1].endDay,
        ...totals,
        status: capacityStatus(totals),
        slots: subtype.slots.map((slot) => ({
          ...slot,
          seedPlanLabel: seedLabel(slot.seedPlan),
        })),
      });
    }
    if (!subtypes.length) continue;
    subtypes.sort((a, b) => a.subtypeName.localeCompare(b.subtypeName));
    const totals = sumRows(subtypes);
    plantRows.push({
      plantId: plant.plantId,
      plantName: plant.plantName,
      ...totals,
      status: capacityStatus(totals),
      subtypes,
    });
  }
  plantRows.sort((a, b) => a.plantName.localeCompare(b.plantName));
  return { plants: plantRows };
}

export async function loadCapacitySheetPayload({ from, to, plantId = null, subtypeId = null, unbounded = false }) {
  const ctx = await loadSheetContext({ from, to, plantId, subtypeId, unbounded });
  const sheet = buildSheet({
    ...ctx,
    from,
    to,
    plantId,
    subtypeId,
    unbounded,
  });
  const totals = sumRows(sheet.plants);
  return {
    from: unbounded ? null : from.format("YYYY-MM-DD"),
    to: unbounded ? null : to.format("YYYY-MM-DD"),
    totals: { ...totals, status: capacityStatus(totals) },
    plants: sheet.plants,
  };
}

/** Enough forward days for the current slot plus four 7-day slots. */
const BOARD_FORWARD_DAYS = 40;

function groupByVariety(list, plantOf, subtypeOf) {
  const map = new Map();
  for (const item of list) {
    const key = varietyKey(String(plantOf(item)), String(subtypeOf(item)));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function stockForMembers(stockByVariety, plantId, members) {
  const parts = (members || [])
    .map((subtype) => stockByVariety.get(varietyKey(plantId, String(subtype?._id || ""))))
    .filter(Boolean);
  if (!parts.length) return undefined;
  if (parts.length === 1) return parts[0];
  return {
    ...parts[0],
    plantId,
    subtypeId: String(members[0]?._id || parts[0].subtypeId || ""),
    subtypeName: members[0]?.name || parts[0].subtypeName || "",
    inShed: parts.reduce((sum, part) => sum + num(part.inShed), 0),
    readyNow: parts.reduce((sum, part) => sum + num(part.readyNow), 0),
    batches: parts.flatMap((part) => part.batches || []),
  };
}

function deliveryReadyYmd(order) {
  if (!order?.deliveryDate) return "";
  const day = moment(order.deliveryDate).utcOffset(IST_OFFSET);
  return day.isValid() ? day.format("YYYY-MM-DD") : "";
}

/** Not covered, and still waiting to dispatch. The delivery date is the ready-window anchor. */
function uncoveredWaitingOrders(orders, slots) {
  const grouped = groupOrdersByDeliverySlot(
    orders,
    (slots || []).map((slot) => ({
      _id: slot.slotId,
      startDay: slot.slotStartDay,
      endDay: slot.slotEndDay,
    }))
  );
  const demands = [];
  for (const [slotId, cohort] of grouped) {
    for (const order of getNativeDeliveryCohortOrders(cohort)) {
      const plants = Math.min(orderPlantRemaining(order), getRemainingToDispatchQty(order));
      if (plants < 1) continue;
      const readyYmd = deliveryReadyYmd(order);
      if (!readyYmd) continue;
      demands.push({
        id: String(order._id || order.orderId || ""),
        readyYmd,
        plants,
        slotId: String(slotId),
      });
    }
  }
  return demands;
}

/**
 * Variety-wise board: stock in sheds, overdue folded into the current slot, then the next slots.
 * Rows carry their slot length so the UI can split 1-day and 7-day varieties into separate tables.
 * groupDays > 1 buckets future dates into N-day groups from tomorrow. Now stays today.
 */
export async function loadCapacityBoardPayload(now = moment().utcOffset(IST_OFFSET), { groupDays = 1, plantId = "" } = {}) {
  const scopedPlantId = plantId && mongoose.Types.ObjectId.isValid(String(plantId)) ? String(plantId) : "";
  const group = parseGroupDays(groupDays);
  const today = now.clone().startOf("day");
  // Past free → past date cards; not-yet-ready free → ready date; old/irrelevant skipped.
  const from = today.clone().subtract(OVERDUE_LOOKBACK_DAYS, "days");
  const to = today.clone().add(BOARD_FORWARD_DAYS, "days").endOf("day");
  const todayYmd = today.format("YYYY-MM-DD");

  const [{ plants, slots, orders }, shedPayload] = await Promise.all([
    loadSheetContext({ from, to, ...(scopedPlantId ? { plantId: scopedPlantId } : {}) }),
    loadShedStockPayload(scopedPlantId ? { plantId: scopedPlantId } : {}),
  ]);
  const plantIds = (plants || []).map((plant) => plant._id);
  const [adjustByBatch, boardEntries] = await Promise.all([
    loadBedExcessAdjustments(plantIds),
    loadBoardSowingEntries(plantIds),
  ]);

  const bufferByPlant = sowingBufferByPlant(plants);
  const metricsBySlot = applySowingGapBoardMetrics(slots, orders, bufferByPlant, { todayYmd });
  const includeBatch = capacityBoardIncludeBatch({ todayYmd });
  const slotsByVariety = groupByVariety(slots, (s) => s.plantId, (s) => s.subtypeId);
  const ordersByVariety = groupByVariety(orders, (o) => o.plantName, (o) => o.plantSubtype);

  const pendingBySlot = new Map();
  for (const [key, list] of slotsByVariety) {
    const grouped = groupOrdersByDeliverySlot(
      ordersByVariety.get(key) || [],
      list.map((slot) => ({ _id: slot.slotId, startDay: slot.slotStartDay, endDay: slot.slotEndDay }))
    );
    for (const [slotId, cohort] of grouped) {
      const pending = getNativeDeliveryCohortOrders(cohort).reduce(
        (acc, order) => acc + getRemainingToDispatchQty(order),
        0
      );
      pendingBySlot.set(slotId, pending);
    }
  }

  const stockByVariety = shedStockByVariety(shedPayload);
  const rows = [];
  for (const plant of plants) {
    const window = excessWindowForPlant(plant.name);
    for (const card of availableCardGroups(plant.subtypes || [])) {
      const memberKeys = card.members.map((subtype) => varietyKey(String(plant._id), String(subtype._id)));
      const memberIds = new Set(card.members.map((subtype) => String(subtype._id || "")));
      const varietySlots = memberKeys.flatMap((key) => slotsByVariety.get(key) || []);
      const memberOrders = memberKeys.flatMap((key) => ordersByVariety.get(key) || []);
      const bufferPct = bufferByPlant.get(String(plant._id)) || 0;
      const openOrders = uncoveredWaitingOrders(memberOrders, varietySlots);
      const entrySlots = excessSlotsFromEntries(
        boardEntries.filter(
          (entry) => String(entry.plantId) === String(plant._id) && memberIds.has(String(entry.subtypeId))
        ),
        todayYmd
      );
      const { excessBySlot, byFutureReady, slotIdsByReady, placedBySlot } = boardExcessForVariety(
        entrySlots,
        bufferPct,
        includeBatch,
        todayYmd,
        adjustByBatch,
        openOrders,
        window
      );
      const subtypeSlots = varietySlots.map((slot) => {
        const slotId = String(slot.slotId);
        const metrics = metricsBySlot.get(slotId) || {};
        const placed = placedBySlot.get(slotId) || 0;
        return {
          slotId,
          startDay: slot.slotStartDay,
          endDay: slot.slotEndDay,
          booked: num(metrics.totalBookedPlants),
          gap: Math.max(0, num(metrics.bookedUncoveredPlants) - placed),
          // Only ready-today-or-earlier free stays on the delivery slot (not Nov-ready in Now).
          excess: 0,
          mortality: num(metrics.sowedExpectedMortality),
          pendingDispatch: pendingBySlot.get(slotId) || 0,
          sowedElsewhere: num(metrics.sowedElsewhere),
        };
      });
      subtypeSlots.push(
        ...entrySlots
          .map((slot) => ({
            slotId: slot.slotId,
            startDay: slot.slotStartDay,
            endDay: slot.slotEndDay,
            booked: 0,
            gap: 0,
            excess: excessBySlot.get(slot.slotId) || 0,
            mortality: 0,
            pendingDispatch: 0,
            sowedElsewhere: 0,
          }))
          .filter((slot) => slot.excess !== 0)
      );
      subtypeSlots.push(...futureReadyBoardSlots(byFutureReady, slotIdsByReady));
      const readyDays = num(card.plantReadyDays);
      const row = buildBoardRow({
        slots: subtypeSlots,
        today,
        stock: stockForMembers(stockByVariety, String(plant._id), card.members),
        groupDays: group,
      });
      if (!boardRowHasNumbers(row) && !subtypeSlots.some((slot) => num(slot.gap) > 0)) continue;
      rows.push({
        plantId: String(plant._id),
        plantName: plant.name,
        subtypeId: card.subtypeId,
        subtypeName: card.subtypeName,
        sowingAllowed: true,
        plantReadyDays: readyDays,
        dueSow: dueSowItems({ slots: subtypeSlots, today, readyDays }),
        ...row,
      });
    }
  }

  // Crops not sown here (e.g. banana) still sit in sheds: list them as stock-only rows.
  const listed = new Set(rows.map((row) => varietyKey(row.plantId, row.subtypeId)));
  const foldedReady = foldedReadyVarietyKeys(rows);
  for (const [key, stock] of stockByVariety) {
    if (scopedPlantId && String(stock.plantId) !== scopedPlantId) continue;
    if (listed.has(key) || stock.inShed < 1) continue;
    if (foldedReady.has(`${stock.plantId}|${nameKey(stock.subtypeName)}`)) continue;
    rows.push({
      plantId: stock.plantId,
      plantName: stock.plantName || "Unknown plant",
      subtypeId: stock.subtypeId,
      subtypeName: stock.subtypeName || "—",
      sowingAllowed: false,
      ...buildBoardRow({ slots: [], today, stock, groupDays: group }),
    });
  }
  rows.sort(
    (a, b) => a.plantName.localeCompare(b.plantName) || a.subtypeName.localeCompare(b.subtypeName)
  );

  return {
    today: today.format("YYYY-MM-DD"),
    overdueLookbackDays: OVERDUE_LOOKBACK_DAYS,
    groupDays: group,
    tableDays: BOARD_TABLE_DAYS,
    summary: buildBoardSummary(rows),
    rows,
  };
}

/**
 * GET /sowing/capacity-sheet/board?group=N (1..30) — variety rows: stock, now (current + overdue),
 * and only the future cells that have plants; group=N buckets them into N-day groups from today.
 */
export const getCapacityBoard = async (req, res) => {
  try {
    const rawPlant = String(req.query?.plantId || "").trim();
    if (rawPlant && !mongoose.Types.ObjectId.isValid(rawPlant)) {
      return res.status(400).json({ success: false, message: "Invalid plantId" });
    }
    const plantId = rawPlant;
    const groupKey = `${String(req.query?.group ?? "1")}|${plantId || "all"}`;
    const force = String(req.headers["x-cache-bust"] || "") === "1";
    if (!force) {
      const hit = boardCache.get(groupKey);
      if (hit) {
        res.setHeader("X-Cache", "HIT");
        res.setHeader("Cache-Control", "private, max-age=20");
        return res.status(200).json({ success: true, ...hit, cached: true });
      }
    }
    const payload = await loadCapacityBoardPayload(undefined, { groupDays: req.query?.group, plantId });
    const body = {
      ...payload,
      generatedAt: moment().utcOffset(IST_OFFSET).toISOString(),
    };
    boardCache.set(groupKey, body);
    res.setHeader("X-Cache", "MISS");
    res.setHeader("Cache-Control", "private, max-age=20");
    return res.status(200).json({
      success: true,
      ...body,
      cached: false,
    });
  } catch (error) {
    console.error("getCapacityBoard:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load capacity board",
    });
  }
};

/** GET /sowing/capacity-sheet/smart-shed — shared floor for papaya and watermelon/muskmelon. */
export const getSmartShedCapacity = async (req, res) => {
  try {
    const payload = await loadSmartShedPayload();
    return res.status(200).json({
      success: true,
      ...payload,
      generatedAt: moment().utcOffset(IST_OFFSET).toISOString(),
    });
  } catch (error) {
    console.error("getSmartShedCapacity:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load smart shed capacity",
    });
  }
};

/** GET /sowing/capacity-sheet/shed-stock — shed -> batch stock with sowed / remaining / gone / orders. */
export const getCapacityShedStock = async (req, res) => {
  try {
    const payload = await loadShedStockPayload();
    return res.status(200).json({
      success: true,
      ...payload,
      generatedAt: moment().utcOffset(IST_OFFSET).toISOString(),
    });
  } catch (error) {
    console.error("getCapacityShedStock:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load shed stock",
    });
  }
};

export const getCapacitySlotDetail = async (req, res) => {
  try {
    const { slotId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(slotId)) {
      return res.status(400).json({ success: false, message: "Valid slot id is required" });
    }
    const sid = new mongoose.Types.ObjectId(slotId);
    const doc = await PlantSlot.findOne({ "subtypeSlots.slots._id": sid })
      .select("plantId subtypeSlots.subtypeId subtypeSlots.slots")
      .lean();
    let slot = null;
    for (const subtypeSlot of doc?.subtypeSlots || []) {
      const found = (subtypeSlot.slots || []).find((row) => String(row._id) === String(sid));
      if (!found) continue;
      slot = {
        plantId: doc.plantId,
        subtypeId: subtypeSlot.subtypeId,
        slotId: found._id,
        slotStartDay: found.startDay,
        slotEndDay: found.endDay,
        primarySowed: num(found.primarySowed),
        orderReservedPlants: num(found.orderReservedPlants),
        actualPlants: num(found.actualPlants),
        expectedMortality: num(found.expectedMortality),
        actualReadyPlants: num(found.actualReadyPlants),
        lagwadRemaining: num(found.lagwadRemaining),
        sowingBatches: found.sowingBatches || [],
      };
      break;
    }
    if (!slot) {
      return res.status(404).json({ success: false, message: "Slot not found" });
    }

    const plant = await PlantCms.findById(slot.plantId).select("name subtypes sowingBuffer").lean();
    const subtype = (plant?.subtypes || []).find(
      (st) => String(st._id) === String(slot.subtypeId)
    );

    const windowRange = slotWindowToDeliveryUtcRange({
      startDay: slot.slotStartDay,
      endDay: slot.slotEndDay,
    });
    const deliveryOrders = await Order.find({
      plantName: slot.plantId,
      plantSubtype: slot.subtypeId,
      ...DELIVERY_ORDER_FILTER,
      ...(windowRange
        ? { deliveryDate: { $gte: windowRange.start, $lte: windowRange.end } }
        : {}),
    })
      .select(ORDER_SELECT)
      .lean();

    const metricsBySlot = applySowingGapBoardMetrics(
      [slot],
      deliveryOrders,
      sowingBufferByPlant([plant]),
      { todayYmd: moment().utcOffset(IST_OFFSET).format("YYYY-MM-DD") }
    );
    const metrics = metricsBySlot.get(String(slot.slotId)) || {};
    const cohort = getNativeDeliveryCohortOrders(
      groupOrdersByDeliverySlot(deliveryOrders, [
        { _id: slot.slotId, startDay: slot.slotStartDay, endDay: slot.slotEndDay },
      ]).get(String(slot.slotId)) || []
    );
    const numbers = rowFromMetrics(slot, metrics, cohort);

    const bookedOrders = await Order.find({
      bookingSlot: sid,
      orderStatus: { $nin: ["CANCELLED", "REJECTED"] },
      $or: [
        { quotaSource: { $ne: "dealer" } },
        { quotaSource: { $exists: false } },
        { quotaSource: null },
      ],
    })
      .select(
        "orderId numberOfPlants additionalPlants deliveryDate orderBookingDate createdAt sowingDone sowingPlan orderStatus farmer"
      )
      .populate("farmer", "name mobileNumber")
      .sort({ deliveryDate: 1, orderId: 1 })
      .lean();

    const orders = bookedOrders.map((order) => ({
      orderId: String(order._id),
      orderNumber: order.orderId,
      farmerName: order.farmer?.name || "",
      farmerMobile: order.farmer?.mobileNumber || "",
      plants: num(order.numberOfPlants) + num(order.additionalPlants),
      bookingDate: order.orderBookingDate || order.createdAt || null,
      deliveryDate: order.deliveryDate || null,
      sowingDone: Boolean(order.sowingDone),
      seedPlan: String(order.sowingPlan?.seedSource || "COMPANY").toUpperCase(),
      orderStatus: order.orderStatus,
    }));

    const batches = (slot.sowingBatches || []).map((batch) => ({
      batchId: String(batch._id),
      slotId: String(slot.slotId),
      sowingRequestId: batch.sowingRequestId ? String(batch.sowingRequestId) : "",
      destroyedPlants: num(batch.destroyedPlants),
      plantsLeft: Math.max(0, num(batch.plantsSowed) - num(batch.destroyedPlants)),
      destroyLog: (batch.destroyLog || []).map((d) => ({
        at: d.at || null,
        plants: num(d.plants),
        reason: d.reason || "",
      })),
      requestNumber: batch.requestNumber || "",
      sowingDate: batch.sowingDate || "",
      plantReadyDate: batch.plantReadyDate || "",
      plantReadyDays: num(batch.plantReadyDays),
      plantsSowed: num(batch.plantsSowed),
      packetsUsed: num(batch.packetsUsed),
      orderCoveredPlants: num(batch.orderCoveredPlants),
      isIrrelevant: Boolean(batch.isIrrelevant),
      excessPlants: storedShownExcess(batch, plant?.sowingBuffer),
      actualPlantsApplied: num(batch.actualPlantsApplied),
      expectedMortalityApplied: num(batch.expectedMortalityApplied),
      availablePlantsApplied: num(batch.availablePlantsApplied),
      shedName: batch.shedName || "",
      isExcessiveSowing: Boolean(batch.isExcessiveSowing),
    }));
    const entryLines = await excessLinesForVariety(
      slot.plantId,
      slot.subtypeId,
      moment().utcOffset(IST_OFFSET).format("YYYY-MM-DD")
    );
    const lagwadEntries = entryLines.length
      ? entryLines
      : batches.filter(
          (batch) =>
            !batch.isIrrelevant &&
            (batch.excessPlants > 0 || batch.isExcessiveSowing || batch.availablePlantsApplied > 0)
        );

    return res.status(200).json({
      success: true,
      slot: {
        ...numbers,
        seedPlanLabel: seedLabel(numbers.seedPlan),
        plantId: String(slot.plantId),
        plantName: plant?.name || "",
        subtypeId: String(slot.subtypeId),
        subtypeName: subtype?.name || "",
        orderReservedPlants: num(slot.orderReservedPlants),
        primarySowed: num(slot.primarySowed),
        lagwad: {
          actualPlants: num(slot.actualPlants),
          expectedMortality: num(slot.expectedMortality),
          actualReadyPlants: num(slot.actualReadyPlants),
          lagwadRemaining: num(slot.lagwadRemaining),
        },
      },
      orders,
      batches,
      lagwadEntries,
      generatedAt: moment().utcOffset(IST_OFFSET).toISOString(),
    });
  } catch (error) {
    console.error("getCapacitySlotDetail:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load slot capacity",
    });
  }
};
