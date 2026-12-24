import mongoose from "mongoose";
import moment from "moment";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import Dispatch from "../models/dispatch.model.js";
import PlantCms from "../models/plantCms.model.js";
import Order from "../models/order.model.js";
import { safeNonNegativeInt } from "../utility/safeMongooseNumber.js";
import { isWasteStock } from "../utility/wasteStock.js";
import { splitLagwadQtyForSlot } from "../utility/lagwadSlotPlantsSplit.js";
import { lagwadExpectedFields, stockToday } from "../utility/stockExpected.js";
import { refreshPlantOutwardExpected } from "./stockExpectedRefresh.service.js";

/** Not-ready shed Expected is shown after this lagwad mortality. Ready stock is unchanged. */
export const SHED_EXPECTED_MORTALITY_PCT = 10;

const UNASSIGNED = "Unassigned";

const shedName = (value) => String(value ?? "").trim() || UNASSIGNED;
const qty = (value) => safeNonNegativeInt(value, 0);
const idStr = (value) => (value == null ? "" : String(value));

/**
 * Remaining plants on one secondary-inward (lagwad) line.
 * availableQuantity is the source of truth; fall back safely for legacy rows.
 */
function remainingOnLine(si) {
  if (si?.oldStock) return 0;
  const total = qty(si?.totalQuantity);
  if (si?.availableQuantity != null) return Math.min(total, qty(si.availableQuantity));
  return si?.transferStatus === "fully_transferred" ? 0 : total;
}

/**
 * Current ready for Capacity / slot Actual ready — same number.
 * When the line is on a booking slot, never count above synced ready
 * (min(available, slotStockSyncedPlants)). Unlinked lines use full remaining.
 */
function readyNowOnLine(si, remaining, ready) {
  if (!ready || remaining < 1) return 0;
  const linked = Boolean(si?.linkedBookingSlotId);
  const syncedRaw = si?.slotStockSyncedPlants;
  if (!linked && syncedRaw == null) return remaining;
  const synced = qty(syncedRaw);
  return Math.min(remaining, synced);
}

/**
 * Expected plants still to become ready.
 * Not ready: stored 90% of remaining. Ready board still shows remainder not counted as Current.
 */
export function expectedOnLine({ waste, ready, remaining, readyNow, si, today, secondaryDays }) {
  if (waste) return { expected: 0, expectedMortality: 0 };
  const rem = qty(remaining);
  if (ready) {
    const waiting = Math.max(0, rem - qty(readyNow));
    return { expected: waiting, expectedMortality: 0 };
  }
  if (si && si.expectedPlants != null && si.expectedMortality != null && si.mortalityPct != null) {
    return { expected: qty(si.expectedPlants), expectedMortality: qty(si.expectedMortality) };
  }
  const fields = lagwadExpectedFields(
    { ...(si || {}), availableQuantity: rem, oldStock: false },
    today,
    secondaryDays
  );
  return { expected: fields.expectedPlants, expectedMortality: fields.expectedMortality };
}

const SHED_LOAD_SOURCES = new Set(["SECONDARY_SHED", "SECONDARY_SHED_COMPLETE", "SECONDARY_SHED_UNLOAD"]);

/**
 * Office dispatch date for the WhatsApp flow.
 * Shed load / complete history is the load step, not the dispatch.
 */
export function officeDispatchAt(order, dispatchId) {
  const history = Array.isArray(order?.dispatchHistory) ? order.dispatchHistory : [];
  const wanted = dispatchId ? String(dispatchId) : "";
  let earliest = null;
  for (const row of history) {
    if (!row?.date) continue;
    if (wanted && String(row.dispatchId || "") !== wanted) continue;
    if (SHED_LOAD_SOURCES.has(String(row.source || ""))) continue;
    if (!earliest || new Date(row.date) < new Date(earliest)) earliest = row.date;
  }
  return earliest;
}

/**
 * Dispatched = vehicle/office dispatch. Loaded = shed WhatsApp load.
 */
export function goneFlowDates({ dispatch, order, dispatchId, loadedAt } = {}) {
  const dispatchedAt = dispatch?.createdAt || officeDispatchAt(order, dispatchId) || null;
  const loadAt =
    loadedAt ||
    (order?.vehicleLoadedAt &&
    (!dispatchId || String(order.vehicleLoadedDispatchId || "") === String(dispatchId))
      ? order.vehicleLoadedAt
      : null);
  return { dispatchedAt, loadedAt: loadAt || null };
}

function lineReadiness(si, secondaryDays, today) {
  if (si?.readinessBypassAt) return { ready: true, readyDate: si.readinessBypassAt };
  let readyDate = si?.expectedReadyDate || null;
  if (!readyDate && si?.secondaryInwardDate) {
    readyDate = moment(si.secondaryInwardDate).add(secondaryDays, "days").toDate();
  }
  const ready = readyDate ? moment(readyDate).startOf("day").isSameOrBefore(today) : false;
  return { ready, readyDate };
}

/**
 * Current is ready-now stock. Expected is the API figure after mortality.
 * Totals are the sum of shed rows so every surface reads one count.
 */
export function finalizeShedStockPayload(shedRows, today) {
  const day = today || moment().format("YYYY-MM-DD");
  const sheds = (shedRows || []).map((shed) => {
    const batches = (shed.batches || []).map((batch) => {
      const lines = (batch.lines || []).map((line) => ({
        ...line,
        current: qty(line.readyNow),
        expected: qty(line.expected),
        expectedMortality: qty(line.expectedMortality),
      }));
      const current = lines.length
        ? lines.reduce((acc, line) => acc + line.current, 0)
        : qty(batch.current ?? batch.readyRemaining);
      const expected = lines.length
        ? lines.reduce((acc, line) => acc + line.expected, 0)
        : qty(batch.expected);
      const expectedMortality = lines.length
        ? lines.reduce((acc, line) => acc + line.expectedMortality, 0)
        : qty(batch.expectedMortality);
      return {
        ...batch,
        lines,
        current,
        readyRemaining: current,
        expected,
        expectedMortality,
      };
    });
    const sum = (key) => batches.reduce((acc, row) => acc + qty(row[key]), 0);
    return {
      ...shed,
      batches,
      batchCount: batches.length,
      activeBatchCount: batches.filter((row) => qty(row.remaining) > 0).length,
      sowed: sum("sowed"),
      returned: sum("returned"),
      remaining: sum("remaining"),
      current: sum("current"),
      readyRemaining: sum("current"),
      expected: sum("expected"),
      expectedMortality: sum("expectedMortality"),
      waste: sum("waste"),
      gone: sum("gone"),
      destroyed: sum("destroyed"),
      toOrders: sum("toOrders"),
      otherGone: sum("otherGone"),
    };
  });
  const sum = (key) => sheds.reduce((acc, row) => acc + qty(row[key]), 0);
  return {
    today: day,
    totals: {
      sheds: sheds.length,
      batches: sheds.reduce((acc, row) => acc + row.batchCount, 0),
      sowed: sum("sowed"),
      remaining: sum("remaining"),
      current: sum("current"),
      readyRemaining: sum("current"),
      expected: sum("expected"),
      expectedMortality: sum("expectedMortality"),
      waste: sum("waste"),
      gone: sum("gone"),
      destroyed: sum("destroyed"),
      returned: sum("returned"),
      toOrders: sum("toOrders"),
      otherGone: sum("otherGone"),
    },
    sheds,
  };
}

export async function loadShedStockPayload({ plantId } = {}) {
  const today = stockToday();
  const batchQuery = { isActive: { $ne: false } };
  if (plantId && mongoose.Types.ObjectId.isValid(String(plantId))) {
    batchQuery.plantCmsId = new mongoose.Types.ObjectId(String(plantId));
  }

  const batches = await DispatchBatch.find(batchQuery)
    .select("batchNumber plantCmsId plantSubtypeId secondaryPlantReadyDays")
    .lean();
  if (!batches.length) return emptyPayload();

  const batchById = new Map(batches.map((b) => [idStr(b._id), b]));

  const plantIds = [...new Set(batches.map((b) => idStr(b.plantCmsId)).filter(Boolean))];
  const plantDocs = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } })
        .select("name subtypes._id subtypes.name")
        .lean()
    : [];
  const plantById = new Map(plantDocs.map((p) => [idStr(p._id), p]));

  // Some lagwad rows store batchId as a string. Match both forms so those plants stay in the count.
  const batchIds = batches.flatMap((b) => [b._id, idStr(b._id)]);
  try {
    await refreshPlantOutwardExpected({ batchId: { $in: batchIds } }, { today });
  } catch (err) {
    console.warn("[stockExpected] shed refresh failed", err?.message || err);
  }

  const outwards = await PlantOutward.collection
    .find({ batchId: { $in: batchIds } })
    .project({ batchId: 1, secondaryInward: 1, secondaryOutward: 1 })
    .toArray();

  // shed -> batch -> aggregate
  const sheds = new Map();
  const inwardShed = new Map(); // secondaryInwardId -> shed (to place outwards precisely)
  const orderIds = new Set();
  const dispatchIds = new Set();

  const batchBucket = (shed, batchId) => {
    if (!sheds.has(shed)) sheds.set(shed, new Map());
    const byBatch = sheds.get(shed);
    if (!byBatch.has(batchId)) {
      const batch = batchById.get(batchId);
      const plant = plantById.get(idStr(batch?.plantCmsId));
      const subtype = (plant?.subtypes || []).find(
        (st) => idStr(st._id) === idStr(batch?.plantSubtypeId)
      );
      byBatch.set(batchId, {
        batchId,
        batchNumber: batch?.batchNumber || "",
        plantId: idStr(batch?.plantCmsId),
        subtypeId: idStr(batch?.plantSubtypeId),
        plantName: plant?.name || "",
        subtypeName: subtype?.name || "",
        sowed: 0,
        returned: 0,
        remaining: 0,
        readyRemaining: 0,
        expected: 0,
        expectedMortality: 0,
        waste: 0,
        destroyed: 0,
        toOrders: 0,
        lines: [],
        orderMap: new Map(),
        loads: [],
      });
    }
    return byBatch.get(batchId);
  };

  for (const po of outwards) {
    const batchId = idStr(po.batchId);
    const batch = batchById.get(batchId);
    if (!batch) continue;
    const secondaryDays = Number(batch.secondaryPlantReadyDays) || 0;

    for (const si of po.secondaryInward || []) {
      // Some outwards store a null lagwad row; one null used to fail the whole board.
      if (!si) continue;
      if (si.oldStock) continue;
      const sowed = qty(si.totalQuantity);
      if (sowed < 1) continue;
      const shed = shedName(si.pollyhouse);
      const remaining = remainingOnLine(si);
      const waste = isWasteStock(si);
      const counted = waste ? 0 : remaining;
      const { ready, readyDate } = lineReadiness(si, secondaryDays, today);
      const bucket = batchBucket(shed, batchId);

      const destroyed = qty(si.destroyedQuantity);
      const isReturn = Boolean(si.isReturn);
      inwardShed.set(idStr(si._id), shed);
      if (isReturn) bucket.returned += sowed;
      else bucket.sowed += sowed;
      const readyNow = waste ? 0 : readyNowOnLine(si, remaining, ready);
      const expectedParts = expectedOnLine({
        waste,
        ready,
        remaining,
        readyNow,
        si,
        today,
        secondaryDays,
      });
      bucket.remaining += counted;
      bucket.waste += waste ? remaining : 0;
      bucket.destroyed += destroyed;
      bucket.readyRemaining += readyNow;
      bucket.expected += expectedParts.expected;
      bucket.expectedMortality += expectedParts.expectedMortality;
      bucket.lines.push({
        inwardId: idStr(si._id),
        size: si.size || "",
        cavity: Number(si.cavity) || 0,
        label: String(si.label || "").trim(),
        remarks: String(si.remarks || "").trim(),
        waste,
        lagwadDate: si.secondaryInwardDate || null,
        readyDate: readyDate || null,
        ready,
        sowed,
        remaining,
        readyNow,
        current: readyNow,
        expected: expectedParts.expected,
        expectedMortality: expectedParts.expectedMortality,
        synced: qty(si.slotStockSyncedPlants),
        gone: Math.max(0, sowed - remaining),
        destroyed,
        isReturn,
        returnedAt: si.returnedAt || null,
        transferStatus: si.transferStatus || "available",
      });
    }

    for (const so of po.secondaryOutward || []) {
      if (!so) continue;
      if (so.stockSource === "SOW_READY") continue; // came from slot stock, not a shed
      const plants = qty(so.totalQuantity);
      if (plants < 1 || !so.linkedOrderId) continue;
      const shed =
        inwardShed.get(idStr(so.sourceSecondaryInwardId)) || shedName(so.pollyhouse);
      const bucket = batchBucket(shed, batchId);
      const orderId = idStr(so.linkedOrderId);
      const dispatchId = so.linkedDispatchId ? idStr(so.linkedDispatchId) : null;
      const at = so.secondaryOutwardDate || null;
      orderIds.add(orderId);
      if (dispatchId) dispatchIds.add(dispatchId);
      bucket.toOrders += plants;
      bucket.loads.push({
        loadId: idStr(so._id) || `${orderId}-${at || ""}-${plants}`,
        orderId,
        inwardId: idStr(so.sourceSecondaryInwardId),
        plants,
        loadedAt: at,
        dispatchId,
      });
      const prev = bucket.orderMap.get(orderId) || {
        orderId,
        plants: 0,
        lastAt: null,
        dispatchId,
      };
      prev.plants += plants;
      if (at && (!prev.lastAt || new Date(at) > new Date(prev.lastAt))) {
        prev.lastAt = at;
        if (dispatchId) prev.dispatchId = dispatchId;
      } else if (!prev.dispatchId && dispatchId) {
        prev.dispatchId = dispatchId;
      }
      bucket.orderMap.set(orderId, prev);
    }
  }

  const orderDocs = orderIds.size
    ? await Order.find({
        _id: { $in: [...orderIds].filter((id) => mongoose.isValidObjectId(id)) },
      })
        .select("orderId farmer dispatchHistory vehicleLoadedAt vehicleLoadedDispatchId")
        .populate("farmer", "name mobileNumber")
        .lean()
    : [];
  const orderById = new Map(orderDocs.map((o) => [idStr(o._id), o]));
  const dispatchDocs = dispatchIds.size
    ? await Dispatch.find({
        _id: { $in: [...dispatchIds].filter((id) => mongoose.isValidObjectId(id)) },
      })
        .select("createdAt transportId vehicleNumber vehicleName")
        .lean()
    : [];
  const dispatchById = new Map(dispatchDocs.map((d) => [idStr(d._id), d]));

  const shedRows = [...sheds.entries()].map(([shed, byBatch]) => {
    const batchRows = [...byBatch.values()].map((b) => {
      const gone = Math.max(0, b.sowed + b.returned - b.remaining);
      const toOrders = Math.min(b.toOrders, gone || b.toOrders);
      const orderFields = (orderId) => {
        const order = orderById.get(orderId);
        return {
          orderNumber: order?.orderId || "",
          farmerName: order?.farmer?.name || "",
          farmerMobile: order?.farmer?.mobileNumber || "",
        };
      };
      const orders = [...b.orderMap.values()]
        .map((entry) => {
          const order = orderById.get(entry.orderId);
          const dispatch = entry.dispatchId ? dispatchById.get(entry.dispatchId) : null;
          const dates = goneFlowDates({
            dispatch,
            order,
            dispatchId: entry.dispatchId,
            loadedAt: entry.lastAt,
          });
          return {
            orderId: entry.orderId,
            ...orderFields(entry.orderId),
            plants: entry.plants,
            lastAt: entry.lastAt,
            loadedAt: dates.loadedAt,
            dispatchedAt: dates.dispatchedAt,
            dispatchId: entry.dispatchId || "",
            transportId: dispatch?.transportId || "",
          };
        })
        .sort((a, c) => new Date(c.lastAt || 0) - new Date(a.lastAt || 0));
      const loads = (b.loads || [])
        .map((entry) => {
          const order = orderById.get(entry.orderId);
          const dispatch = entry.dispatchId ? dispatchById.get(entry.dispatchId) : null;
          const dates = goneFlowDates({
            dispatch,
            order,
            dispatchId: entry.dispatchId,
            loadedAt: entry.loadedAt,
          });
          return {
            loadId: entry.loadId,
            orderId: entry.orderId,
            inwardId: entry.inwardId || "",
            ...orderFields(entry.orderId),
            plants: entry.plants,
            loadedAt: dates.loadedAt,
            dispatchedAt: dates.dispatchedAt,
            dispatchId: entry.dispatchId || "",
            transportId: dispatch?.transportId || "",
            vehicleNumber: dispatch?.vehicleNumber || dispatch?.vehicleName || "",
          };
        })
        .sort((a, c) => new Date(c.loadedAt || 0) - new Date(a.loadedAt || 0));
      return {
        batchId: b.batchId,
        batchNumber: b.batchNumber,
        plantId: b.plantId,
        subtypeId: b.subtypeId,
        plantName: b.plantName,
        subtypeName: b.subtypeName,
        sowed: b.sowed,
        returned: b.returned,
        remaining: b.remaining,
        current: b.readyRemaining,
        readyRemaining: b.readyRemaining,
        expected: b.expected,
        expectedMortality: b.expectedMortality,
        waste: b.waste,
        gone,
        destroyed: b.destroyed,
        toOrders,
        otherGone: Math.max(0, gone - toOrders - b.destroyed),
        lines: b.lines.sort((a, c) => new Date(a.lagwadDate || 0) - new Date(c.lagwadDate || 0)),
        orders,
        loads,
      };
    });
    batchRows.sort(
      (a, c) => c.remaining - a.remaining || c.sowed - a.sowed || a.batchNumber.localeCompare(c.batchNumber)
    );
    const sum = (key) => batchRows.reduce((acc, row) => acc + row[key], 0);
    return {
      shed,
      batchCount: batchRows.length,
      activeBatchCount: batchRows.filter((row) => row.remaining > 0).length,
      sowed: sum("sowed"),
      returned: sum("returned"),
      remaining: sum("remaining"),
      readyRemaining: sum("readyRemaining"),
      expected: sum("expected"),
      expectedMortality: sum("expectedMortality"),
      waste: sum("waste"),
      gone: sum("gone"),
      destroyed: sum("destroyed"),
      toOrders: sum("toOrders"),
      otherGone: sum("otherGone"),
      batches: batchRows,
    };
  });

  shedRows.sort((a, c) => c.remaining - a.remaining || c.sowed - a.sowed || a.shed.localeCompare(c.shed));

  return finalizeShedStockPayload(shedRows, today.format("YYYY-MM-DD"));
}

function emptyPayload() {
  return finalizeShedStockPayload([], moment().startOf("day").format("YYYY-MM-DD"));
}
