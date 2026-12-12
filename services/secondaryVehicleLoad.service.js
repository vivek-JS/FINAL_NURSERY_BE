import mongoose from "mongoose";
import moment from "moment";
import AppError from "../utility/appError.js";
import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import Dispatch from "../models/dispatch.model.js";
import Order from "../models/order.model.js";
import Tray from "../models/tray.model.js";
import {
  safeMongooseNumber,
  safeNonNegativeInt,
} from "../utility/safeMongooseNumber.js";
import {
  syncSecondaryInwardSlotStockAdd,
  subtractSecondaryInwardSlotStock,
  planDualStockOutflow,
} from "./secondaryShedSlotStock.service.js";
import { recordSecondaryOutwardOnLedger } from "./secondaryDispatchAvailability.service.js";
import {
  recordShedActivity,
  SHED_ACTIVITY_ACTIONS,
} from "./shedActivity.service.js";
import { updateOrderWithLedgerSync } from "../controllers/dispatch.controller.js";
import { hasPendingLinkedAgriLoadForOrder } from "./linkedAgriLoadGuard.service.js";
import {
  finalizeOrderOnShedLineLoaded,
  schedulePostShedLoadAlerts,
  schedulePendingDispatchWhatsAppForVehicle,
  syncOrderVehicleLoadedFlag,
} from "./dispatchPostLoadFinalize.service.js";
import { scheduleAdminLoadWhatsApp } from "../utility/adminLoadWhatsApp.js";
import { packQtyFromOrderDispatchRow } from "../utility/packCratesFromOrder.js";
import { alignOrderBookingSlotWithHistory } from "../utility/readySlotOrderCover.js";

const BATCH_SELECT_FIELDS =
  "batchNumber dateAdded primaryPlantReadyDays secondaryPlantReadyDays secondaryR2PlantReadyDays secondaryR3PlantReadyDays isActive plantCmsId plantSubtypeId";

export const DISPATCH_SHED_ALLOWED_STATUSES = ["PENDING", "IN_TRANSIT", "LOADED"];

/** Fort / shed aliases: WA "तोरणागड" ↔ ERP "Torna (तोरणा) (5)". */
const POLLYHOUSE_ALIAS_GROUPS = [
  ["torna", "torana", "toranagad", "toranagadh", "तोरणा", "तोरणागड"],
  ["purandar", "पुरंदर"],
  ["raigad", "रायगड"],
  ["rajgad", "राजगड"],
  ["kondhana", "kondh", "कोंढाणा", "कोंढाना"],
  ["vishalgad", "vishal", "विशाळगड", "विशालगड"],
  ["panhalgad", "panhal", "पन्हाळगड", "पन्हालगड"],
  ["salher", "सलहेर", "साळहेर"],
  ["devgiri", "देवगिरी"],
];

function compactPollyToken(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s._\-()]+/g, "");
}

/** Keys from "Torna (तोरणा) (5)" / "तोरणागड" / "Purandar (पुरंदर)". */
function pollyhouseMatchKeys(raw) {
  const s = String(raw || "").trim().toLowerCase();
  const keys = new Set();
  if (!s) return keys;
  keys.add(compactPollyToken(s));
  const noSlot = s.replace(/\(\s*\d+\s*\)\s*$/g, "").trim();
  if (noSlot) keys.add(compactPollyToken(noSlot));
  const labeled = noSlot.match(/^([^(]+?)(?:\s*\(([^)]+)\))?\s*$/);
  if (labeled) {
    const eng = labeled[1].trim();
    const inner = String(labeled[2] || "").trim();
    if (eng) keys.add(compactPollyToken(eng));
    if (inner) keys.add(compactPollyToken(inner));
  }
  for (const part of s.split(/[^a-z0-9\u0900-\u097f]+/i).filter(Boolean)) {
    keys.add(compactPollyToken(part));
  }
  const seed = [...keys];
  for (const group of POLLYHOUSE_ALIAS_GROUPS) {
    const compactGroup = group.map((g) => compactPollyToken(g)).filter(Boolean);
    if (seed.some((k) => compactGroup.includes(k))) {
      for (const g of compactGroup) keys.add(g);
    }
  }
  keys.delete("");
  return keys;
}

export function pollyhouseMatchesFilter(linePollyhouse, filterPollyhouse) {
  const a = pollyhouseMatchKeys(linePollyhouse);
  const b = pollyhouseMatchKeys(filterPollyhouse);
  if (!a.size || !b.size) return false;
  for (const k of a) {
    if (b.has(k)) return true;
  }
  // Short Marathi/English stems: तोरणा ⊂ तोरणागड, house ⊂ R1 House
  for (const x of a) {
    if (x.length < 3) continue;
    for (const y of b) {
      if (y.length < 3) continue;
      if (x.includes(y) || y.includes(x)) return true;
    }
  }
  return false;
}

/** Scale bottles when moving fewer trays than the source inward row. */
function bottlesForVehicleLoadMove(line, loadedTrayCount, plantsMoving) {
  const cavity = Math.max(1, Math.floor(Number(line.cavity) || 126));
  const inwardTrays = Math.max(1, safeNonNegativeInt(line.numberOfTrays, 1));
  const inwardBottles = Math.max(1, safeNonNegativeInt(line.numberOfBottles, 1));
  const trays = Math.max(1, safeNonNegativeInt(loadedTrayCount, 1));
  const proportionalBottles =
    trays >= inwardTrays
      ? inwardBottles
      : Math.max(1, Math.ceil((trays / inwardTrays) * inwardBottles));
  return Math.max(proportionalBottles, Math.max(1, Math.floor(Number(plantsMoving) || 0)));
}

/** FIFO allocate plants across sorted suggestion lines (full trays + optional partial last tray). */
export function allocateSecondaryFifoPlants(suggestions, totalPlantsWanted) {
  const wanted = Math.max(0, Math.floor(Number(totalPlantsWanted) || 0));
  if (wanted < 1) {
    return { ok: false, error: "plants must be at least 1", allocations: [] };
  }

  let budget = wanted;
  const allocations = [];

  for (const line of suggestions || []) {
    if (budget <= 0) break;
    const cav = Math.max(1, Math.floor(Number(line.cavity) || 126));
    const avail = Math.max(
      0,
      Number(line.remainingPlants ?? line.availableQuantity) || 0
    );
    if (avail < 1) continue;

    const takeCap = Math.min(budget, avail);
    const maxFullTraysOnLine = Math.floor(avail / cav);
    const fullTrays = Math.min(maxFullTraysOnLine, Math.floor(takeCap / cav));
    const plantsFromFull = fullTrays * cav;
    let partialTrayPlants = 0;

    const stillNeed = takeCap - plantsFromFull;
    const stillAvailOnLine = avail - plantsFromFull;
    if (stillNeed > 0 && stillNeed < cav && stillNeed <= stillAvailOnLine) {
      partialTrayPlants = stillNeed;
    }

    const plants = plantsFromFull + partialTrayPlants;
    if (plants < 1) continue;

    const numberOfFullTrays = fullTrays;
    const numberOfTrays = fullTrays + (partialTrayPlants > 0 ? 1 : 0);

    allocations.push({
      batchId: String(line.batchId),
      secondaryInwardId: String(line.secondaryInwardId),
      batchNumber: line.batchNumber,
      cavity: cav,
      size: line.size || "R1",
      numberOfFullTrays,
      partialTrayPlants,
      numberOfTrays,
      plants,
      pollyhouse: line.pollyhouse,
      numberOfBottles: bottlesForVehicleLoadMove(line, numberOfTrays, plants),
    });
    budget -= plants;
  }

  const totalAllocated = wanted - budget;
  if (totalAllocated < 1) {
    return {
      ok: false,
      error: "No eligible FIFO stock for requested quantity",
      allocations: [],
    };
  }
  if (budget > 0) {
    return {
      ok: false,
      error: `Only ${totalAllocated} plants available in shed (FIFO)`,
      allocations,
      partial: true,
      totalAllocated,
      requested: wanted,
    };
  }

  return { ok: true, allocations, totalAllocated };
}

const SIZE_KEYS = ["R1", "R2", "R3"];

const parseSizeSplit = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const split = { R1: 0, R2: 0, R3: 0 };
  let any = false;
  for (const sz of SIZE_KEYS) {
    const n = Math.max(0, Math.floor(Number(raw[sz]) || 0));
    split[sz] = n;
    if (n > 0) any = true;
  }
  return any ? split : null;
};

/** Parse API body into per-shed inputs (optional R1/R2/R3 split). */
export function normalizeShedLoadInputs(body = {}) {
  if (Array.isArray(body.shedLoads) && body.shedLoads.length > 0) {
    return body.shedLoads
      .map((row) => {
        const pollyhouse = String(row?.pollyhouse || "").trim();
        if (!pollyhouse) return null;
        const sizeSplit = parseSizeSplit(row?.sizeSplit);
        if (sizeSplit) return { pollyhouse, sizeSplit };
        const plants = Math.max(0, Math.floor(Number(row?.plants) || 0));
        if (plants > 0) return { pollyhouse, plants };
        return null;
      })
      .filter(Boolean);
  }
  const ph = String(body.pollyhouse || "").trim();
  const plants = Math.max(0, Math.floor(Number(body.plants) || 0));
  if (ph && plants > 0) return [{ pollyhouse: ph, plants }];
  return [];
}

/** Expand shed inputs to FIFO rows (per size when sizeSplit provided). */
export function expandShedLoadsToFifoRows(shedInputs) {
  const rows = [];
  for (const input of shedInputs || []) {
    const pollyhouse = String(input?.pollyhouse || "").trim();
    if (!pollyhouse) continue;
    const sizeSplit = parseSizeSplit(input?.sizeSplit);
    if (sizeSplit) {
      for (const sz of SIZE_KEYS) {
        if (sizeSplit[sz] > 0) {
          rows.push({ pollyhouse, size: sz, plants: sizeSplit[sz] });
        }
      }
      continue;
    }
    const plants = Math.max(0, Math.floor(Number(input?.plants) || 0));
    if (plants > 0) rows.push({ pollyhouse, plants });
  }
  return rows;
}

/** @deprecated use normalizeShedLoadInputs + expandShedLoadsToFifoRows */
export function normalizeShedLoads(body = {}) {
  return expandShedLoadsToFifoRows(normalizeShedLoadInputs(body));
}

/** FIFO allocate per shed (+ size when given), merge allocations. */
export function allocateMultiShedFifoLoads(suggestions, shedInputs) {
  const inputs = (shedInputs || []).filter((row) => row?.pollyhouse);
  const fifoRows = expandShedLoadsToFifoRows(inputs);
  if (!fifoRows.length) {
    return {
      ok: false,
      error: "At least one shed with plants is required",
      allocations: [],
      byShed: [],
      totalAllocated: 0,
      requested: 0,
    };
  }

  const allocations = [];
  const byShed = [];
  const errors = [];
  let totalAllocated = 0;
  const requested = fifoRows.reduce((s, row) => s + row.plants, 0);

  for (const input of inputs) {
    const pollyhouse = input.pollyhouse;
    let inShed = (suggestions || []).filter(
      (s) =>
        s.dispatchEligible && pollyhouseMatchesFilter(s.pollyhouse, pollyhouse)
    );
    // If nothing is calendar-ready, still take oldest stock in the shed — do not block.
    if (!inShed.length) {
      inShed = (suggestions || [])
        .filter((s) => pollyhouseMatchesFilter(s.pollyhouse, pollyhouse))
        .slice()
        .sort(
          (a, b) =>
            moment(a.secondaryInwardDate || a.sortInward || 0).valueOf() -
            moment(b.secondaryInwardDate || b.sortInward || 0).valueOf()
        );
    }
    const shedAvailable = inShed.reduce(
      (sum, l) =>
        sum + (Number(l.remainingPlants ?? l.availableQuantity) || 0),
      0
    );
    const sizeSplit = parseSizeSplit(input.sizeSplit);
    const requestedBySize = sizeSplit || { R1: 0, R2: 0, R3: 0 };
    const shedAllocations = [];
    let shedRequested = 0;
    let shedAllocated = 0;
    const shedErrors = [];

    const rowsForShed = fifoRows.filter((r) => r.pollyhouse === pollyhouse);
    for (const { size, plants } of rowsForShed) {
      shedRequested += plants;
      let pool = inShed;
      if (size) pool = inShed.filter((ln) => ln.size === size);
      const fifo = allocateSecondaryFifoPlants(pool, plants);
      const tagged = (fifo.allocations || []).map((a) => ({
        ...a,
        pollyhouse,
      }));
      shedAllocations.push(...tagged);
      shedAllocated += fifo.totalAllocated || 0;
      if (!fifo.ok) {
        const label = size ? `${pollyhouse} ${size}` : pollyhouse;
        shedErrors.push(`${label}: ${fifo.error}`);
      }
    }

    allocations.push(...shedAllocations);
    totalAllocated += shedAllocated;
    byShed.push({
      pollyhouse,
      requested: shedRequested,
      requestedBySize: sizeSplit || undefined,
      shedAvailablePlants: shedAvailable,
      byBatch: groupPolyhouseStockByBatch(inShed),
      ok: shedErrors.length === 0 && shedAllocated === shedRequested,
      error: shedErrors.length ? shedErrors.join("; ") : undefined,
      allocations: shedAllocations,
      totalAllocated: shedAllocated,
    });
    errors.push(...shedErrors);
  }

  const ok = errors.length === 0 && totalAllocated === requested;
  return {
    ok,
    error: errors.length ? errors.join("; ") : undefined,
    allocations,
    byShed,
    totalAllocated,
    requested,
    partial: totalAllocated > 0 && totalAllocated < requested,
  };
}

/**
 * Shed dispatch load: user picks shed names + qty; stock comes FIFO from entire pool
 * (not filtered by shed tag on inward lines). Outward records use the chosen pollyhouse.
 */
export function allocateDirectShedLoads(suggestions, shedInputs, opts = {}) {
  const inputs = (shedInputs || []).filter((row) => row?.pollyhouse);
  const fifoRows = expandShedLoadsToFifoRows(inputs);
  if (!fifoRows.length) {
    return {
      ok: false,
      error: "At least one shed with plants is required",
      allocations: [],
      byShed: [],
      totalAllocated: 0,
      requested: 0,
    };
  }

  const pool = (suggestions || [])
    .filter((s) => s?.secondaryInwardId && s.dispatchEligible !== false)
    .map((s) => ({
      ...s,
      _remaining: Math.max(
        0,
        Number(s.remainingPlants ?? s.availableQuantity) || 0
      ),
    }));

  const takeFromPool = (linePool, wanted, pollyhouse) => {
    const budget = Math.max(0, Math.floor(Number(wanted) || 0));
    if (budget < 1) return { ok: true, allocations: [], totalAllocated: 0 };

    let left = budget;
    const allocations = [];
    for (const line of linePool) {
      if (left <= 0) break;
      const cav = Math.max(1, Math.floor(Number(line.cavity) || 126));
      const avail = Math.max(0, Number(line._remaining) || 0);
      if (avail < 1) continue;

      const takeCap = Math.min(left, avail);
      const maxFullTraysOnLine = Math.floor(avail / cav);
      const fullTrays = Math.min(maxFullTraysOnLine, Math.floor(takeCap / cav));
      const plantsFromFull = fullTrays * cav;
      let partialTrayPlants = 0;
      const stillNeed = takeCap - plantsFromFull;
      const stillAvailOnLine = avail - plantsFromFull;
      if (stillNeed > 0 && stillNeed < cav && stillNeed <= stillAvailOnLine) {
        partialTrayPlants = stillNeed;
      }
      const plants = plantsFromFull + partialTrayPlants;
      if (plants < 1) continue;

      const numberOfFullTrays = fullTrays;
      const numberOfTrays = fullTrays + (partialTrayPlants > 0 ? 1 : 0);
      line._remaining = avail - plants;
      allocations.push({
        batchId: String(line.batchId),
        secondaryInwardId: String(line.secondaryInwardId),
        batchNumber: line.batchNumber,
        cavity: cav,
        size: line.size || "R1",
        numberOfFullTrays,
        partialTrayPlants,
        numberOfTrays,
        plants,
        pollyhouse,
        numberOfBottles: bottlesForVehicleLoadMove(line, numberOfTrays, plants),
      });
      left -= plants;
    }

    const totalAllocated = budget - left;
    if (totalAllocated < 1) {
      return {
        ok: false,
        error: "No eligible stock for requested quantity",
        allocations: [],
        totalAllocated: 0,
      };
    }
    if (left > 0) {
      return {
        ok: false,
        error: `Only ${totalAllocated} plants available (FIFO)`,
        allocations,
        partial: true,
        totalAllocated,
        requested: budget,
      };
    }
    return { ok: true, allocations, totalAllocated };
  };

  const allocations = [];
  const byShed = [];
  const errors = [];
  let totalAllocated = 0;
  const requested = fifoRows.reduce((s, row) => s + row.plants, 0);
  const capPlants = Math.max(
    0,
    Math.floor(Number(opts.capPlants ?? requested) || 0)
  );

  if (requested > capPlants) {
    return {
      ok: false,
      error: `Selection ${requested} exceeds remaining vehicle need ${capPlants}`,
      allocations: [],
      byShed: [],
      totalAllocated: 0,
      requested,
    };
  }

  for (const input of inputs) {
    const pollyhouse = input.pollyhouse;
    const rowsForShed = fifoRows.filter((r) => r.pollyhouse === pollyhouse);
    const shedAllocations = [];
    let shedRequested = 0;
    let shedAllocated = 0;
    const shedErrors = [];

    for (const { size, plants } of rowsForShed) {
      shedRequested += plants;
      const linePool = size
        ? pool.filter((ln) => ln.size === size)
        : pool;
      const fifo = takeFromPool(linePool, plants, pollyhouse);
      shedAllocations.push(...(fifo.allocations || []));
      shedAllocated += fifo.totalAllocated || 0;
      if (!fifo.ok) {
        const label = size ? `${pollyhouse} ${size}` : pollyhouse;
        shedErrors.push(`${label}: ${fifo.error}`);
      }
    }

    allocations.push(...shedAllocations);
    totalAllocated += shedAllocated;
    byShed.push({
      pollyhouse,
      requested: shedRequested,
      shedAvailablePlants: pool.reduce((s, ln) => s + (Number(ln._remaining) || 0), 0),
      ok: shedErrors.length === 0 && shedAllocated === shedRequested,
      error: shedErrors.length ? shedErrors.join("; ") : undefined,
      allocations: shedAllocations,
      totalAllocated: shedAllocated,
    });
    errors.push(...shedErrors);
  }

  const ok = errors.length === 0 && totalAllocated === requested;
  return {
    ok,
    error: errors.length ? errors.join("; ") : undefined,
    allocations,
    byShed,
    totalAllocated,
    requested,
    partial: totalAllocated > 0 && totalAllocated < requested,
  };
}

/** Dedup + sanitize manual inward selections (aggregate plants per inward entry). */
export function normalizeInwardSelections(raw) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  for (const sel of raw) {
    const sid = String(sel?.secondaryInwardId || "").trim();
    const plants = Math.max(0, Math.floor(Number(sel?.plants) || 0));
    if (!sid || plants < 1) continue;
    const prev =
      byId.get(sid) || {
        secondaryInwardId: sid,
        batchId: sel?.batchId != null ? String(sel.batchId) : "",
        plants: 0,
        orderAllocations: [],
        orderIds: [],
      };
    prev.plants += plants;
    if (!prev.batchId && sel?.batchId != null) prev.batchId = String(sel.batchId);

    const allocs = Array.isArray(sel?.orderAllocations) ? sel.orderAllocations : [];
    for (const a of allocs) {
      const oid = String(a?.orderId || "").trim();
      const p = Math.max(0, Math.floor(Number(a?.plants) || 0));
      if (!oid || p < 1) continue;
      const existing = prev.orderAllocations.find((x) => x.orderId === oid);
      if (existing) existing.plants += p;
      else prev.orderAllocations.push({ orderId: oid, plants: p });
    }

    const ids = Array.isArray(sel?.orderIds) ? sel.orderIds : [];
    for (const id of ids) {
      const oid = String(id || "").trim();
      if (oid && !prev.orderIds.includes(oid)) prev.orderIds.push(oid);
    }

    byId.set(sid, prev);
  }
  return [...byId.values()].map((row) => {
    const out = {
      secondaryInwardId: row.secondaryInwardId,
      batchId: row.batchId,
      plants: row.plants,
    };
    if (row.orderAllocations.length) out.orderAllocations = row.orderAllocations;
    if (row.orderIds.length) out.orderIds = row.orderIds;
    return out;
  });
}

/**
 * Split plants across order ids by remaining need on the dispatch line (FIFO).
 * Used when UI sends orderIds without explicit plant splits.
 */
export function splitPlantsAcrossOrdersFifo(plants, orderIds, remainingByOrderId) {
  const total = Math.max(0, Math.floor(Number(plants) || 0));
  const ids = (orderIds || [])
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  if (total < 1 || !ids.length) return [];

  let budget = total;
  const out = [];
  for (const oid of ids) {
    if (budget < 1) break;
    const rem =
      remainingByOrderId && remainingByOrderId.has(oid)
        ? Math.max(0, Math.floor(Number(remainingByOrderId.get(oid)) || 0))
        : 0;
    if (rem < 1) continue;
    const take = Math.min(budget, rem);
    out.push({ orderId: oid, plants: take });
    budget -= take;
  }
  return out;
}

/**
 * Resolve per-order plant splits for one inward allocation.
 * Prefers explicit orderAllocations; else orderIds FIFO; else single linkedOrderId.
 */
export function resolveOrderAllocationsForSelection(
  selectionOrAllocation,
  {
    linkedOrderId,
    dispatchDoc,
  } = {}
) {
  const plants = Math.max(
    0,
    Math.floor(Number(selectionOrAllocation?.plants) || 0)
  );
  if (plants < 1) return [];

  const explicit = Array.isArray(selectionOrAllocation?.orderAllocations)
    ? selectionOrAllocation.orderAllocations
        .map((a) => ({
          orderId: String(a?.orderId || "").trim(),
          plants: Math.max(0, Math.floor(Number(a?.plants) || 0)),
        }))
        .filter((a) => a.orderId && a.plants > 0)
    : [];

  if (explicit.length) {
    const sum = explicit.reduce((s, a) => s + a.plants, 0);
    if (sum !== plants) {
      return { error: `orderAllocations plants ${sum} must equal selection ${plants}` };
    }
    return { allocations: explicit };
  }

  const orderIds = Array.isArray(selectionOrAllocation?.orderIds)
    ? selectionOrAllocation.orderIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];

  if (orderIds.length) {
    const remMap = new Map();
    for (const oid of orderIds) {
      const rem = dispatchLineRemainingPlants(dispatchDoc, oid);
      remMap.set(oid, rem != null ? rem : 0);
    }
    const allocations = splitPlantsAcrossOrdersFifo(plants, orderIds, remMap);
    const sum = allocations.reduce((s, a) => s + a.plants, 0);
    if (sum < plants) {
      return {
        error: `Only ${sum} plants can be assigned across selected orders (requested ${plants})`,
      };
    }
    return { allocations };
  }

  if (linkedOrderId) {
    return {
      allocations: [{ orderId: String(linkedOrderId), plants }],
    };
  }

  return { allocations: [{ orderId: null, plants }] };
}

/**
 * Manual allocation: honor exactly the inward entries the user picked.
 * Each selection is validated against the inward line's available stock and the
 * overall plant cap (= remaining vehicle need). Plants -> trays mirror the
 * partial-last-tray model used by FIFO so executeOneSecondaryOutwardLine is reusable.
 */
/**
 * Attach per-cavity `numberPerCrate` (from Tray master) onto suggestion lines so
 * each inward entry's crate math uses its own cavity definition (mixed cavities supported).
 */
export async function enrichSuggestionsWithPerCrate(suggestions) {
  const lines = Array.isArray(suggestions) ? suggestions : [];
  const sizes = [
    ...new Set(lines.map((s) => Math.floor(Number(s.cavity) || 0)).filter((n) => n > 0)),
  ];
  if (!sizes.length) return lines;
  const trays = await Tray.find({ cavity: { $in: sizes } })
    .select("cavity numberPerCrate")
    .lean();
  const perByCavity = new Map();
  for (const t of trays) {
    const c = Math.floor(Number(t.cavity) || 0);
    const per = Math.max(0, Math.floor(Number(t.numberPerCrate) || 0));
    if (c > 0 && per > 0 && !perByCavity.has(c)) perByCavity.set(c, per);
  }
  return lines.map((s) => ({
    ...s,
    numberPerCrate:
      perByCavity.get(Math.floor(Number(s.cavity) || 0)) || s.numberPerCrate || 0,
  }));
}

export function allocateManualSecondaryLoads(suggestions, inwardSelections, opts = {}) {
  const selections = normalizeInwardSelections(inwardSelections);
  if (!selections.length) {
    return {
      ok: false,
      error: "At least one inward entry with plants is required",
      allocations: [],
      byShed: [],
      totalAllocated: 0,
      requested: 0,
    };
  }

  const lineById = new Map(
    (suggestions || []).map((s) => [String(s.secondaryInwardId), s])
  );
  const allocations = [];
  const errors = [];
  let totalAllocated = 0;
  let requested = 0;

  for (const sel of selections) {
    requested += sel.plants;
    const line = lineById.get(sel.secondaryInwardId);
    if (!line) {
      errors.push(`Inward entry ${sel.secondaryInwardId} not found`);
      continue;
    }
    // Not-ready lines still load — do not block vehicle dispatch (WA/shed).
    // Prefer an older ready inward on the same batch when one exists in suggestions.
    let useLine = line;
    if (line.dispatchEligible === false) {
      const sameBatch = (suggestions || []).filter(
        (s) =>
          String(s.batchId || "") === String(line.batchId || "") &&
          String(s.secondaryInwardId) !== String(line.secondaryInwardId) &&
          (Number(s.remainingPlants ?? s.availableQuantity) || 0) > 0
      );
      const byAge = (a, b) =>
        moment(a.secondaryInwardDate || a.sortInward || 0).valueOf() -
        moment(b.secondaryInwardDate || b.sortInward || 0).valueOf();
      const readyOlder = sameBatch
        .filter((s) => s.dispatchEligible !== false)
        .slice()
        .sort(byAge);
      const anyOlder = sameBatch.slice().sort(byAge);
      useLine = readyOlder[0] || anyOlder[0] || line;
    }
    const cav = Math.max(1, Math.floor(Number(useLine.cavity) || 126));
    const allowNegative = Boolean(useLine.allowNegativeStock || sel.allowNegativeStock);
    const rawAvail = Math.trunc(
      Number(useLine.remainingPlants ?? useLine.availableQuantity) || 0
    );
    const avail = allowNegative ? rawAvail : Math.max(0, rawAvail);
    if (!allowNegative && sel.plants > avail) {
      errors.push(
        `${useLine.batchNumber || sel.secondaryInwardId}: only ${avail} available`
      );
      continue;
    }
    const fullTrays = Math.floor(sel.plants / cav);
    const partialTrayPlants = sel.plants - fullTrays * cav;
    const numberOfTrays = fullTrays + (partialTrayPlants > 0 ? 1 : 0);
    allocations.push({
      batchId: String(useLine.batchId),
      secondaryInwardId: String(useLine.secondaryInwardId),
      batchNumber: useLine.batchNumber,
      cavity: cav,
      numberPerCrate: Math.max(0, Math.floor(Number(useLine.numberPerCrate) || 0)),
      size: useLine.size || "R1",
      numberOfFullTrays: fullTrays,
      partialTrayPlants,
      numberOfTrays,
      plants: sel.plants,
      pollyhouse: useLine.pollyhouse,
      numberOfBottles: bottlesForVehicleLoadMove(useLine, numberOfTrays, sel.plants),
      ...(allowNegative ? { allowNegativeStock: true } : {}),
      ...(Array.isArray(sel.orderAllocations) && sel.orderAllocations.length
        ? { orderAllocations: sel.orderAllocations }
        : {}),
      ...(Array.isArray(sel.orderIds) && sel.orderIds.length
        ? { orderIds: sel.orderIds }
        : {}),
    });
    totalAllocated += sel.plants;
  }

  const capPlants =
    opts.capPlants != null
      ? Math.max(0, Math.floor(Number(opts.capPlants) || 0))
      : null;
  if (capPlants != null && requested > capPlants) {
    errors.push(`Selected ${requested} exceeds remaining need ${capPlants}`);
  }

  const byShedMap = new Map();
  for (const a of allocations) {
    const ph = a.pollyhouse || "";
    const cur =
      byShedMap.get(ph) || { pollyhouse: ph, allocations: [], totalAllocated: 0 };
    cur.allocations.push(a);
    cur.totalAllocated += a.plants;
    byShedMap.set(ph, cur);
  }
  const byShed = [...byShedMap.values()].map((sh) => ({
    pollyhouse: sh.pollyhouse,
    requested: sh.totalAllocated,
    shedAvailablePlants: sh.totalAllocated,
    allocations: sh.allocations,
    totalAllocated: sh.totalAllocated,
    ok: true,
  }));

  const ok = errors.length === 0 && allocations.length > 0;
  return {
    ok,
    error: errors.length ? errors.join("; ") : undefined,
    allocations,
    byShed,
    totalAllocated,
    requested,
    partial: false,
  };
}

export function groupPolyhouseStockByBatch(lines) {
  const map = new Map();
  for (const ln of lines || []) {
    const bid = ln.batchId != null ? String(ln.batchId) : "";
    if (!bid) continue;
    const plants = Math.max(
      0,
      Number(ln.remainingPlants ?? ln.availableQuantity) || 0
    );
    const cur = map.get(bid) || {
      batchId: bid,
      batchNumber: ln.batchNumber != null ? String(ln.batchNumber) : "",
      totalPlants: 0,
      lineCount: 0,
    };
    cur.totalPlants += plants;
    cur.lineCount += 1;
    map.set(bid, cur);
  }
  return [...map.values()].sort((a, b) => b.totalPlants - a.totalPlants);
}

export async function sumPlantsLoadedOnDispatch(dispatchId, { session } = {}) {
  const map = await sumPlantsLoadedOnDispatches([dispatchId], { session });
  return (
    map.get(String(dispatchId)) || {
      total: 0,
      byOrder: new Map(),
      byRow: new Map(),
      maxFulfillmentSeq: 0,
    }
  );
}

/** One PlantOutward scan for many dispatches — avoids N+1 on list APIs. */
export async function sumPlantsLoadedOnDispatches(dispatchIds, { session } = {}) {
  const result = new Map();
  const oids = [];
  for (const id of dispatchIds || []) {
    const key = String(id || "");
    if (!key || !mongoose.isValidObjectId(key)) continue;
    if (!result.has(key)) {
      result.set(key, {
        total: 0,
        byOrder: new Map(),
        byRow: new Map(),
        maxFulfillmentSeq: 0,
      });
      oids.push(new mongoose.Types.ObjectId(key));
    }
  }
  if (!oids.length) return result;

  const idSet = new Set(oids.map(String));
  // Keep only this vehicle's lines. The outward array on a plant is the whole history.
  let agg = PlantOutward.aggregate([
    { $match: { "secondaryOutward.linkedDispatchId": { $in: oids } } },
    {
      $project: {
        secondaryOutward: {
          $filter: {
            input: "$secondaryOutward",
            as: "so",
            cond: { $in: ["$$so.linkedDispatchId", oids] },
          },
        },
      },
    },
  ]);
  if (session) agg = agg.session(session);
  const pos = await agg;

  for (const po of pos) {
    for (const so of po.secondaryOutward || []) {
      const did = String(so.linkedDispatchId || "");
      if (!idSet.has(did)) continue;
      const bucket = result.get(did);
      if (!bucket) continue;
      const q = Number(so.totalQuantity) || 0;
      bucket.total += q;
      const row = Math.max(0, Number(so.linkedDispatchPlantRowIndex) || 0);
      bucket.byRow.set(row, (bucket.byRow.get(row) || 0) + q);
      if (so.linkedOrderId) {
        const key = String(so.linkedOrderId);
        bucket.byOrder.set(key, (bucket.byOrder.get(key) || 0) + q);
      }
      const seq = Number(so.dispatchFulfillmentSequence) || 0;
      if (seq > bucket.maxFulfillmentSeq) bucket.maxFulfillmentSeq = seq;
    }
  }
  return result;
}

/** D 5013 → also try INSTANT-5013 (farmer pickup rows). */
export function transportIdLookupCandidates(idParam) {
  const raw = String(idParam ?? "").trim();
  if (!raw) return [];
  const out = [raw];
  if (/^\d{2,}$/.test(raw)) out.push(`INSTANT-${raw}`);
  const instant = raw.match(/^instant[\s_\-]?(\d+)$/i);
  if (instant) {
    out.push(`INSTANT-${instant[1]}`, instant[1]);
  }
  return [...new Set(out)];
}

export async function findDispatchActiveByIdOrTransport(idParam) {
  const raw = String(idParam ?? "").trim();
  if (!raw) return null;
  if (mongoose.isValidObjectId(raw)) {
    const d = await Dispatch.findOne({ _id: raw, isDeleted: { $ne: true } });
    if (d) return d;
  }
  for (const tid of transportIdLookupCandidates(raw)) {
    const d = await Dispatch.findOne({ transportId: tid, isDeleted: { $ne: true } });
    if (d) return d;
  }
  return null;
}

export function unionDispatchOrderObjectIds(dispatchDoc) {
  const plain = dispatchDoc?.toObject?.() ?? dispatchDoc;
  const ids = new Set();
  for (const id of plain.orderIds || []) {
    if (id) ids.add(String(id));
  }
  for (const ord of plain.orderDispatchDetails || []) {
    if (ord?.orderId) ids.add(String(ord.orderId));
  }
  return [...ids]
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
}

const orderRemainingPlantsValue = (doc) => {
  const rem = doc?.remainingPlants;
  if (rem != null && Number.isFinite(Number(rem))) return Number(rem);
  return (
    Number(doc?.numberOfPlants || 0) + Number(doc?.additionalPlants || 0)
  );
};

const dispatchLineRemainingPlants = (dispatchDoc, orderId) => {
  const row = (dispatchDoc?.orderDispatchDetails || []).find(
    (d) => String(d.orderId) === String(orderId)
  );
  if (!row) return null;
  // Load target = pack qty (order + free on full crates), not billable dispatchQuantity.
  const target = packQtyFromOrderDispatchRow(row);
  const loaded = Math.max(0, Number(row.shedLoadedQuantity) || 0);
  return Math.max(0, target - loaded);
};

const VEHICLE_LOAD_EXCLUDED_ORDER_STATUSES = ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"];

/**
 * Orders on this vehicle for one plant row that still need plants, oldest orderId first.
 * Order status is not used: the office sets DISPATCHED when it creates the vehicle.
 */
export async function resolveVehicleOrderIdsForPlantRow(dispatchDoc, plantCmsId, plantSubtypeId) {
  const unionIds = unionDispatchOrderObjectIds(dispatchDoc);
  if (!unionIds.length || !plantCmsId) return [];
  const rootMatch = { plantName: plantCmsId };
  if (plantSubtypeId) rootMatch.plantSubtype = plantSubtypeId;
  const lineMatch = { plantName: plantCmsId };
  if (plantSubtypeId) lineMatch.plantSubtype = plantSubtypeId;
  const filter = {
    _id: { $in: unionIds },
    orderStatus: { $nin: VEHICLE_LOAD_EXCLUDED_ORDER_STATUSES },
    // Multi-plant instant orders carry the other plants in plantLineItems.
    $or: [rootMatch, { plantLineItems: { $elemMatch: lineMatch } }],
  };
  const orders = await Order.find(filter).select("_id orderId").sort({ orderId: 1 }).lean();
  const withNeed = orders
    .map((o) => String(o._id))
    .filter((id) => (dispatchLineRemainingPlants(dispatchDoc, id) ?? 0) > 0);
  if (withNeed.length) return withNeed;
  const withoutLine = orders.filter((o) => dispatchLineRemainingPlants(dispatchDoc, o._id) == null);
  return orders.length === 1 && withoutLine.length === 1 ? [String(orders[0]._id)] : [];
}

/** Remaining plants per order line on the vehicle (for a running FIFO split across allocations). */
export function vehicleLineRemainingMap(dispatchDoc, orderIds) {
  return new Map(
    (orderIds || []).map((id) => [String(id), dispatchLineRemainingPlants(dispatchDoc, id) ?? 0])
  );
}

/**
 * Take `plants` FIFO from orders' remaining need and decrement `remMap` in place.
 * Returns { allocations: [{ orderId, plants }], unassigned }.
 */
export function takePlantsFromOrdersFifo(plants, orderIds, remMap) {
  const allocations = splitPlantsAcrossOrdersFifo(plants, orderIds, remMap);
  let assigned = 0;
  for (const a of allocations) {
    remMap.set(a.orderId, Math.max(0, (Number(remMap.get(a.orderId)) || 0) - a.plants));
    assigned += a.plants;
  }
  return { allocations, unassigned: Math.max(0, Math.floor(Number(plants) || 0) - assigned) };
}

const orderReservedAtOfficeDispatch = (orderDoc) => {
  if (orderDoc.orderStatus === "DISPATCHED" || orderDoc.orderStatus === "COMPLETED") {
    return true;
  }
  const remaining = orderRemainingPlantsValue(orderDoc);
  return (
    remaining === 0 &&
    (orderDoc.orderStatus === "DISPATCH_PROCESS" ||
      orderDoc.orderStatus === "READY_FOR_DISPATCH")
  );
};

const orderMatchesDispatchBatch = (orderDoc, batchLean) => {
  if (!batchLean?.plantCmsId || !batchLean?.plantSubtypeId) return false;
  const same = (plant, subtype) =>
    String(plant) === String(batchLean.plantCmsId) &&
    String(subtype) === String(batchLean.plantSubtypeId);
  return (
    same(orderDoc.plantName, orderDoc.plantSubtype) ||
    (orderDoc.plantLineItems || []).some((l) => same(l.plantName, l.plantSubtype))
  );
};

const buildSecondaryOrderLinkSnapshot = (orderDoc, batchLean) => {
  let pos = orderDoc.productOrderSnapshot;
  if (pos && typeof pos.toObject === "function") pos = pos.toObject();
  return {
    orderIdNumeric: orderDoc.orderId,
    publicOrderCode: orderDoc.publicOrderCode ?? null,
    batchNumber: batchLean?.batchNumber ?? null,
    plantNameId: orderDoc.plantName,
    plantSubtypeId: orderDoc.plantSubtype,
    productOrderSnapshot: pos || undefined,
    productName: orderDoc.productName,
    productMappingId: orderDoc.productMappingId,
  };
};

export async function computeSuggestedFulfillmentSequence(dispatchId) {
  if (!mongoose.isValidObjectId(String(dispatchId))) return 1;
  const oid = new mongoose.Types.ObjectId(String(dispatchId));
  const pos = await PlantOutward.aggregate([
    { $match: { "secondaryOutward.linkedDispatchId": oid } },
    {
      $project: {
        seqs: {
          $map: {
            input: {
              $filter: {
                input: "$secondaryOutward",
                as: "so",
                cond: { $eq: ["$$so.linkedDispatchId", oid] },
              },
            },
            as: "so",
            in: "$$so.dispatchFulfillmentSequence",
          },
        },
      },
    },
  ]);

  let maxSeq = 0;
  for (const po of pos) {
    for (const seq of po.seqs || []) {
      const n = Number(seq) || 0;
      if (n > maxSeq) maxSeq = n;
    }
  }
  return maxSeq + 1;
}

/**
 * Which loader runs.
 * A picked lagwad inward (shed + batch) is deducted even when the crop is
 * sowing-allowed. Sow-ready slot FIFO is only for loads that did not name a batch.
 */
export function resolveSecondaryVehicleLoadPath({
  source,
  sowBatchSelections,
  sowReadySelections,
  inwardSelections,
} = {}) {
  const batchSels = Array.isArray(sowBatchSelections) ? sowBatchSelections : [];
  if (batchSels.length > 0) return "sow_batch";
  const manual = (Array.isArray(inwardSelections) ? inwardSelections : []).filter(
    (row) =>
      String(row?.secondaryInwardId || "").trim() &&
      Math.floor(Number(row?.plants) || 0) > 0
  );
  if (manual.length > 0) return "inward";
  const sowSels = Array.isArray(sowReadySelections) ? sowReadySelections : [];
  const sowReady =
    String(source || "") === "SOW_READY" ||
    sowSels.some((row) => row?.slotId && Number(row?.plants) > 0);
  if (sowReady) return "sow_ready";
  return "shed";
}

export function computeSecondaryDispatchEligibility(
  siPlain,
  secondaryDays,
  todayStart
) {
  const bypass = siPlain.readinessBypassAt != null;
  const inwardYmd = siPlain.secondaryInwardDate
    ? moment(siPlain.secondaryInwardDate).format("YYYY-MM-DD")
    : null;
  let expectedReadyByCalendar = null;
  if (siPlain.expectedReadyDate && moment(siPlain.expectedReadyDate).isValid()) {
    expectedReadyByCalendar = moment(siPlain.expectedReadyDate)
      .startOf("day")
      .toISOString();
  } else if (inwardYmd && secondaryDays > 0) {
    expectedReadyByCalendar = moment(inwardYmd)
      .add(secondaryDays, "days")
      .startOf("day")
      .toISOString();
  }
  const calendarEligible =
    expectedReadyByCalendar != null
      ? !todayStart.isBefore(moment(expectedReadyByCalendar).startOf("day"))
      : false;
  const dispatchEligible = Boolean(calendarEligible || bypass);
  return { dispatchEligible, expectedReadyByCalendar, calendarEligible };
}

/** Total plants required on vehicle (all plant rows, else order dispatch lines). */
export function computeTotalVehiclePlantNeed(dispatchDoc) {
  const plain = dispatchDoc?.toObject?.() ?? dispatchDoc;
  let fromRows = 0;
  for (const p of plain.plantsDetails || []) {
    fromRows += Math.max(0, Number(p.quantity ?? p.totalPlants ?? 0) || 0);
  }
  if (fromRows > 0) return fromRows;
  return (plain.orderDispatchDetails || []).reduce(
    (s, r) => s + Math.max(0, Number(r.dispatchQuantity ?? 0) || 0),
    0
  );
}

export async function resolvePlantRowFromDispatch(dispatchDoc, plantRowIndex) {
  let row = dispatchDoc.plantsDetails?.[plantRowIndex];
  if (!row) {
    const unionIds = unionDispatchOrderObjectIds(dispatchDoc);
    if (!unionIds.length) {
      throw new AppError(
        "Invalid plant row index for this dispatch (no plant rows and no orders)",
        400
      );
    }
    const inferOrder = await Order.findById(unionIds[0])
      .select("plantName plantSubtype")
      .lean();
    if (!inferOrder?.plantName || !inferOrder?.plantSubtype) {
      throw new AppError(
        "Cannot infer plant/subtype for this vehicle — add plant rows or fix orders",
        400
      );
    }
    const qtyFromDetails = (dispatchDoc.orderDispatchDetails || []).reduce(
      (s, r) => s + (Number(r.dispatchQuantity) || 0),
      0
    );
    const fallbackQty = qtyFromDetails || 1;
    row = {
      name: "Vehicle load",
      plantId: inferOrder.plantName,
      subTypeId: inferOrder.plantSubtype,
      quantity: fallbackQty,
      totalPlants: fallbackQty,
    };
  }
  return row;
}

async function executeOneSecondaryOutwardLine({
  session,
  batchId,
  allocation,
  pollyhouse,
  linkedDispatchDoc,
  dispatchPlantRowIdx,
  fulfillmentSeq,
  linkedOrderId,
  remarks,
  performedBy,
  /** Reuse docs across workItems on the same load request. */
  cache = null,
}) {
  const {
    secondaryInwardId,
    numberOfTrays,
    numberOfFullTrays,
    partialTrayPlants,
    cavity,
    size,
    numberOfBottles,
    plants,
  } = allocation;

  const batchKey = String(batchId);
  const outwardCache = cache?.outwardByBatch;
  const batchCache = cache?.batchById;
  const orderCache = cache?.orderById;

  let plantOutward = outwardCache?.get(batchKey) || null;
  if (!plantOutward) {
    plantOutward = await PlantOutward.findOne({ batchId }).session(session);
    if (plantOutward && outwardCache) outwardCache.set(batchKey, plantOutward);
  }
  if (!plantOutward) {
    throw new AppError("No plant outward found with this batch ID", 404);
  }

  const secondaryInward = plantOutward.secondaryInward.id(secondaryInwardId);
  if (!secondaryInward) {
    throw new AppError("Secondary inward entry not found", 404);
  }

  let batchDoc = batchCache?.get(batchKey) || null;
  if (!batchDoc) {
    batchDoc = await DispatchBatch.findById(plantOutward.batchId)
      .select(BATCH_SELECT_FIELDS)
      .session(session)
      .lean();
    if (batchDoc && batchCache) batchCache.set(batchKey, batchDoc);
  }

  const siPlain =
    typeof secondaryInward.toObject === "function"
      ? secondaryInward.toObject()
      : secondaryInward;

  const resolvedPollyhouse =
    (typeof pollyhouse === "string" && pollyhouse.trim()) ||
    String(siPlain.pollyhouse || "").trim();
  if (!resolvedPollyhouse) {
    throw new AppError("Pollyhouse is required for shed pickup", 400);
  }

  const plantsMoving = Math.max(1, Math.floor(Number(plants) || 0));
  const fullTrays = Math.max(0, Math.floor(Number(numberOfFullTrays) || 0));
  const partialPlants = Math.max(0, Math.floor(Number(partialTrayPlants) || 0));
  const loadedTrayCount = Math.max(1, Math.floor(Number(numberOfTrays) || 0));
  const expectedPlants = fullTrays * cavity + partialPlants;
  if (expectedPlants !== plantsMoving) {
    throw new AppError("FIFO tray math mismatch", 500);
  }

  const allowNegative = Boolean(
    allocation.allowNegativeStock || secondaryInward.allowNegativeStock
  );
  if (!allowNegative) {
    plantOutward.validateTransfer(
      "secondaryInward",
      secondaryInwardId,
      plantsMoving
    );
  }

  let linkedOrderDoc = null;
  if (linkedOrderId) {
    const orderKey = String(linkedOrderId);
    linkedOrderDoc = orderCache?.get(orderKey) || null;
    if (!linkedOrderDoc) {
      linkedOrderDoc = await Order.findById(linkedOrderId).session(session);
      if (linkedOrderDoc && orderCache) orderCache.set(orderKey, linkedOrderDoc);
    }
    if (!linkedOrderDoc) {
      throw new AppError("Linked order not found", 404);
    }
    if (VEHICLE_LOAD_EXCLUDED_ORDER_STATUSES.includes(linkedOrderDoc.orderStatus)) {
      throw new AppError(`Order is ${linkedOrderDoc.orderStatus} — cannot load`, 400);
    }
    if (!orderMatchesDispatchBatch(linkedOrderDoc, batchDoc)) {
      throw new AppError("Order plant/subtype does not match batch", 400);
    }
    const currentOrderRemaining = orderRemainingPlantsValue(linkedOrderDoc);
    const lineRemaining = dispatchLineRemainingPlants(
      linkedDispatchDoc,
      linkedOrderId
    );
    const loadCap =
      lineRemaining != null && lineRemaining > 0
        ? lineRemaining
        : currentOrderRemaining;
    if (plantsMoving > loadCap) {
      throw new AppError(
        `Quantity (${plantsMoving}) exceeds load cap (${loadCap}) for this dispatch line`,
        400
      );
    }
    const onVehicle = unionDispatchOrderObjectIds(linkedDispatchDoc).some(
      (oid) => String(oid) === String(linkedOrderId)
    );
    if (!onVehicle) {
      throw new AppError("linkedOrderId must be on the linked vehicle dispatch", 400);
    }
  }

  const orderLinkSnapshot =
    linkedOrderDoc != null
      ? buildSecondaryOrderLinkSnapshot(linkedOrderDoc, batchDoc)
      : undefined;

  const resolvedOutDate = new Date();
  const loadRemarks = remarks || "Vehicle fulfillment";
  const transferHistory = {
    transferDate: resolvedOutDate,
    quantityTransferred: plantsMoving,
    remarks: loadRemarks,
  };

  const secondaryOutwardEntry = {
    secondaryOutwardDate: resolvedOutDate,
    numberOfBottles,
    size,
    cavity,
    numberOfTrays: loadedTrayCount,
    numberOfFullTrays: fullTrays,
    partialTrayPlants: partialPlants,
    totalQuantity: plantsMoving,
    numberOfPlants: plantsMoving,
    availableQuantity: plantsMoving,
    pollyhouse: resolvedPollyhouse,
    laboursEngaged: 1,
    transferStatus: "available",
    transferHistory: [transferHistory],
    sourceSecondaryInwardId: secondaryInwardId,
    ...(linkedOrderDoc != null && linkedOrderId
      ? { linkedOrderId, orderLinkSnapshot }
      : {}),
    linkedDispatchId: linkedDispatchDoc._id,
    linkedDispatchPlantRowIndex: dispatchPlantRowIdx,
    dispatchFulfillmentSequence: fulfillmentSeq,
    dispatchFulfillmentSnapshot: {
      transportId: linkedDispatchDoc.transportId,
      driverName: linkedDispatchDoc.driverName,
      vehicleName: linkedDispatchDoc.vehicleName,
      vehicleNumber: linkedDispatchDoc.vehicleNumber,
      remarks: loadRemarks,
    },
  };

  const secondaryDaysForElig = batchDoc
    ? Number(safeMongooseNumber(batchDoc.secondaryPlantReadyDays)) || 0
    : 0;
  const dispatchElig = computeSecondaryDispatchEligibility(
    siPlain,
    secondaryDaysForElig,
    moment().startOf("day")
  );

  let slotSubtract = 0;
  let loadSourceSlotId = siPlain?.linkedBookingSlotId || null;
  let syncedBeforeBurn = Math.max(0, Number(siPlain.slotStockSyncedPlants) || 0);

  // 1) Catch up pending sync onto slot first
  try {
    const syncResult = await syncSecondaryInwardSlotStockAdd({
      session,
      batchId,
      secondaryInwardId,
      batchLean: batchDoc,
      siPlain,
      dispatchEligible: dispatchElig.dispatchEligible,
      force: true,
      readyPositionOnly: true,
      performedBy,
    });
    loadSourceSlotId =
      syncResult?.slotId || siPlain.linkedBookingSlotId || loadSourceSlotId;
    syncedBeforeBurn += syncResult?.applied ?? 0;
  } catch (syncErr) {
    console.error(
      "[secondaryVehicleLoad] slot sync FAILED:",
      syncErr?.message || syncErr
    );
    throw syncErr instanceof AppError
      ? syncErr
      : new AppError(`Slot sync failed: ${syncErr?.message || syncErr}`, 500);
  }

  // 2) Always burn shed stock + synced together in one write
  const dual = planDualStockOutflow({
    availableQuantity: secondaryInward.availableQuantity,
    slotStockSyncedPlants: syncedBeforeBurn,
    quantity: plantsMoving,
    allowNegative,
  });
  const newSecondaryInwardStatus =
    dual.newAvail === 0 ? "fully_transferred" : "partially_transferred";

  const updatedDoc = await PlantOutward.findOneAndUpdate(
    { batchId, "secondaryInward._id": secondaryInwardId },
    {
      $push: {
        secondaryOutward: secondaryOutwardEntry,
        "secondaryInward.$.transferHistory": transferHistory,
      },
      $set: {
        "secondaryInward.$.transferStatus": newSecondaryInwardStatus,
        "secondaryInward.$.availableQuantity": dual.newAvail,
        "secondaryInward.$.slotStockSyncedPlants": dual.newSynced,
      },
    },
    { new: true, session, runValidators: true }
  );
  if (updatedDoc && outwardCache) outwardCache.set(batchKey, updatedDoc);

  const outArr = updatedDoc?.secondaryOutward || [];
  const newSo = outArr[outArr.length - 1];
  if (!newSo?._id) {
    throw new AppError("Could not resolve new secondary outward id", 500);
  }

  // 3) Slot actualReady follows the same burn (synced already applied on line)
  try {
    const subResult = await subtractSecondaryInwardSlotStock({
      session,
      batchId,
      secondaryInwardId,
      batchLean: batchDoc,
      siPlain: {
        ...siPlain,
        linkedBookingSlotId: loadSourceSlotId || null,
        slotStockSyncedPlants: dual.newSynced,
        availableQuantity: dual.newAvail,
      },
      quantity: plantsMoving,
      performedBy,
      syncedAlreadyApplied: true,
    });
    slotSubtract = subResult?.subtracted ?? 0;
    if (
      loadSourceSlotId &&
      subResult?.skipped &&
      subResult.skipped !== "no_actual_ready"
    ) {
      throw new AppError(
        `Slot ready deduct skipped (${subResult.skipped}) for slot ${loadSourceSlotId}`,
        500
      );
    }
  } catch (slotErr) {
    console.error(
      "[secondaryVehicleLoad] slot subtract FAILED:",
      slotErr?.message || slotErr
    );
    throw slotErr instanceof AppError
      ? slotErr
      : new AppError(
          `Slot ready deduct failed: ${slotErr?.message || slotErr}`,
          500
        );
  }

  await recordSecondaryOutwardOnLedger(session, {
    dispatchBatchId: batchId,
    plantOutwardId: updatedDoc._id,
    secondaryInwardId,
    secondaryOutwardId: newSo._id,
    quantity: plantsMoving,
    performedBy,
    metadata: {
      ...(linkedOrderDoc != null
        ? { orderId: linkedOrderId, orderNumber: linkedOrderDoc.orderId }
        : {}),
      dispatchId: linkedDispatchDoc._id,
    },
  });

  if (linkedOrderDoc) {
    const currentOrderRemaining = orderRemainingPlantsValue(linkedOrderDoc);
    const reservedAtOffice = orderReservedAtOfficeDispatch(linkedOrderDoc);

    if (!reservedAtOffice) {
      const newRemaining = currentOrderRemaining - plantsMoving;
      let newOrderStatus = linkedOrderDoc.orderStatus;
      if (newRemaining === 0) {
        newOrderStatus = "DISPATCHED";
      } else if (newRemaining < currentOrderRemaining) {
        newOrderStatus = "DISPATCH_PROCESS";
      }

      const secondaryInvoiceLabel = String(
        linkedOrderDoc?.deliveryChallanInvoiceNumber || ""
      ).trim();
      const officialSet = {};
      const canAssignDc =
        newOrderStatus === "DISPATCHED" &&
        newRemaining === 0 &&
        !(await hasPendingLinkedAgriLoadForOrder(linkedOrderId, session));
      if (!canAssignDc && newOrderStatus === "DISPATCHED" && newRemaining === 0) {
        newOrderStatus = "DISPATCH_PROCESS";
      }

      const dispatchHistoryEntry = {
        date: new Date(),
        quantity: plantsMoving,
        remainingAfterDispatch: newRemaining,
        processedBy:
          performedBy && mongoose.isValidObjectId(String(performedBy))
            ? performedBy
            : undefined,
        driverName: linkedDispatchDoc?.driverName || "",
        vehicleName: linkedDispatchDoc?.vehicleName || "",
        dispatchId: linkedDispatchDoc._id,
        source: "SECONDARY_SHED",
        secondaryOutwardId: newSo._id,
        plantOutwardId: updatedDoc._id,
        dispatchBatchId: plantOutward.batchId,
        productSnapshot: orderLinkSnapshot,
        ...(secondaryInvoiceLabel ? { invoiceNumber: secondaryInvoiceLabel } : {}),
      };

      const secondaryOrderSet = {
        remainingPlants: newRemaining,
        orderStatus: newOrderStatus,
        ...officialSet,
      };

      await updateOrderWithLedgerSync({
        orderId: linkedOrderId,
        existingDoc: linkedOrderDoc,
        session,
        userId: performedBy,
        contextLabel: "secondary_vehicle_load",
        updateOperation: {
          $set: secondaryOrderSet,
          $push: { dispatchHistory: dispatchHistoryEntry },
        },
      });

      if (loadSourceSlotId) {
        await alignOrderBookingSlotWithHistory({
          orderId: linkedOrderId,
          toSlotId: loadSourceSlotId,
          by: performedBy,
          session,
          markDispatchedFromAnotherSlot: true,
          notes: `App/shed dispatch · secondary load ${plantsMoving} plants`,
        });
      }
    }
  }

  await recordShedActivity({
    batchId,
    stage: "secondary_inward",
    subdocId: secondaryInwardId,
    action: SHED_ACTIVITY_ACTIONS.SECONDARY_OUTWARD,
    activityName: `जावक · ${plantsMoving} रोप`,
    performedBy,
    quantity: plantsMoving,
    metadata: {
      secondaryOutwardId: newSo._id,
      linkedDispatchId: linkedDispatchDoc._id,
      slotSubtract,
    },
    session,
  });

  return {
    batchId,
    secondaryInwardId,
    secondaryOutwardId: newSo._id,
    plants: plantsMoving,
    trays: loadedTrayCount,
    cavity,
    slotSubtract,
  };
}

export async function updateDispatchOrderShedLoaded({
  session,
  dispatchDoc,
  orderId,
  plantsLoaded,
  batchMeta,
  /** When false, mutate in memory only — caller saves once after the loop. */
  persist = true,
}) {
  if (!orderId || plantsLoaded < 1) return null;
  const oid = String(orderId);
  const details = dispatchDoc.orderDispatchDetails || [];
  let idx = details.findIndex((d) => String(d.orderId) === oid);
  if (idx < 0) return null;

  const row = details[idx];
  const prev = Math.max(0, Number(row.shedLoadedQuantity) || 0);
  const next = prev + plantsLoaded;
  const dispatchQty = Math.max(0, Number(row.dispatchQuantity) || 0);
  const packQty = packQtyFromOrderDispatchRow(row);

  dispatchDoc.orderDispatchDetails[idx].shedLoadedQuantity = next;
  dispatchDoc.orderDispatchDetails[idx].shedLoadedAt = new Date();
  dispatchDoc.orderDispatchDetails[idx].shedLoadedFromSecondary = true;

  const batchLines = (Array.isArray(batchMeta) ? batchMeta : batchMeta ? [batchMeta] : []).filter(
    (line) =>
      line &&
      (line.batchId ||
        line.batchNumber ||
        line.secondaryInwardId ||
        String(line.sowingDate || "").trim())
  );
  if (batchLines.length) {
    if (!Array.isArray(dispatchDoc.orderDispatchDetails[idx].shedLoadedBatches)) {
      dispatchDoc.orderDispatchDetails[idx].shedLoadedBatches = [];
    }
    for (const line of batchLines) {
      dispatchDoc.orderDispatchDetails[idx].shedLoadedBatches.push({
        batchId: line.batchId || undefined,
        batchNumber: line.batchNumber != null ? String(line.batchNumber) : "",
        plants: Math.max(0, Number(line.plants) || plantsLoaded),
        secondaryInwardId: line.secondaryInwardId || undefined,
        pollyhouse: line.pollyhouse != null ? String(line.pollyhouse) : "",
        sowingDate: String(line.sowingDate || "").trim(),
        loadedAt: new Date(),
      });
    }
  }

  if (persist !== false) {
    await dispatchDoc.save({ session, validateBeforeSave: true });
  }

  return {
    orderId: oid,
    shedLoadedQuantity: next,
    dispatchQuantity: dispatchQty,
    packQuantity: packQty,
    fullyLoaded: packQty > 0 && next >= packQty,
  };
}

/** A vehicle short by at most this share of its plants still counts as LOADED. */
export const VEHICLE_SHORT_LOAD_TOLERANCE = 0.02;

export function isVehicleLoadComplete(loaded, need) {
  const n = Math.max(0, Number(need) || 0);
  const l = Math.max(0, Number(loaded) || 0);
  if (n <= 0 || l <= 0) return false;
  return l >= n - Math.floor(n * VEHICLE_SHORT_LOAD_TOLERANCE);
}

/**
 * Every plant row with a need must be loaded (within tolerance); one row can't make up for another.
 * Vehicles without plant rows fall back to the total.
 */
export function isVehicleLoadCompleteByRows(dispatchDoc, { total, byRow }) {
  const plain = dispatchDoc?.toObject?.() ?? dispatchDoc;
  const rows = (plain?.plantsDetails || [])
    .map((p, i) => ({ need: Math.max(0, Number(p.quantity ?? p.totalPlants ?? 0) || 0), i }))
    .filter((r) => r.need > 0);
  if (!rows.length) return isVehicleLoadComplete(total, computeTotalVehiclePlantNeed(dispatchDoc));
  return rows.every((r) => isVehicleLoadComplete(byRow?.get(r.i) || 0, r.need));
}

export async function syncDispatchTransportStatusAfterShedChange({
  session,
  dispatchDoc,
  plantRowIndex = 0,
  /** Skip re-aggregate when caller already has loaded totals. */
  loadedSums = null,
  /** When false, mutate status in memory only — caller saves. */
  persist = true,
}) {
  void plantRowIndex;
  const current = String(dispatchDoc.transportStatus || "");
  // A finished trip stays finished. Shed reload must not put it back on Loaded.
  if (current === "DELIVERED" || current === "CANCELLED") return current;
  const sums =
    loadedSums || (await sumPlantsLoadedOnDispatch(dispatchDoc._id, { session }));
  const complete = isVehicleLoadCompleteByRows(dispatchDoc, sums);

  if (complete) {
    if (dispatchDoc.transportStatus !== "LOADED") {
      dispatchDoc.transportStatus = "LOADED";
      if (persist !== false) {
        await dispatchDoc.save({ session, validateBeforeSave: true });
      }
    }
    return "LOADED";
  }

  if (dispatchDoc.transportStatus === "LOADED" && !complete) {
    dispatchDoc.transportStatus = "PENDING";
    if (persist !== false) {
      await dispatchDoc.save({ session, validateBeforeSave: true });
    }
    return "PENDING";
  }

  return dispatchDoc.transportStatus;
}

export async function previewSecondaryVehicleLoad({
  dispatchId,
  pollyhouse,
  plants,
  shedLoads,
  inwardSelections,
  plantRowIndex = 0,
  collectSuggestionsFn,
}) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(dispatchId);
  if (!dispatchDoc) {
    throw new AppError("Vehicle dispatch not found", 404);
  }
  if (!DISPATCH_SHED_ALLOWED_STATUSES.includes(dispatchDoc.transportStatus)) {
    throw new AppError("Vehicle must be PENDING, IN_TRANSIT, or LOADED", 400);
  }

  const row = await resolvePlantRowFromDispatch(dispatchDoc, plantRowIndex);
  const plantCmsId = row.plantId;
  const plantSubtypeId = row.subTypeId;
  if (!plantCmsId || !plantSubtypeId) {
    throw new AppError("Dispatch plant row missing plant/subtype ids", 400);
  }

  const { suggestions } = await collectSuggestionsFn(plantCmsId, plantSubtypeId);
  const { byRow } = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  const vehicleNeed = Number(row.quantity ?? row.totalPlants ?? 0) || 0;
  const capPlants = Math.max(
    0,
    vehicleNeed - (byRow.get(Math.max(0, Number(plantRowIndex) || 0)) || 0)
  );

  const useManual = Array.isArray(inwardSelections) && inwardSelections.length > 0;
  let normalizedInputs = [];
  let multi;
  if (useManual) {
    const enriched = await enrichSuggestionsWithPerCrate(suggestions);
    multi = allocateManualSecondaryLoads(enriched, inwardSelections, {
      capPlants,
    });
  } else {
    normalizedInputs = normalizeShedLoadInputs({ pollyhouse, plants, shedLoads });
    if (!normalizedInputs.length) {
      throw new AppError(
        "shedLoads, inwardSelections, or pollyhouse+plants is required",
        400
      );
    }
    multi = allocateMultiShedFifoLoads(suggestions, normalizedInputs);
  }

  return {
    dispatchId: dispatchDoc._id,
    pollyhouse:
      normalizedInputs.length === 1 ? normalizedInputs[0].pollyhouse : undefined,
    shedLoads: normalizedInputs,
    plantRowIndex,
    plantRowQuantity: vehicleNeed,
    shedLoadedPlantsTotal: alreadyLoaded,
    shedAvailablePlants: multi.byShed.reduce(
      (s, sh) => s + (Number(sh.shedAvailablePlants) || 0),
      0
    ),
    byShed: multi.byShed,
    byBatch: groupPolyhouseStockByBatch(
      multi.allocations.map((a) => ({
        batchId: a.batchId,
        batchNumber: a.batchNumber,
        availableQuantity: a.plants,
      }))
    ),
    ok: multi.ok,
    error: multi.error,
    allocations: multi.allocations,
    totalAllocated: multi.totalAllocated,
    requested: multi.requested,
    partial: multi.partial,
  };
}

function scaleAllocationToPlants(allocation, plantsWanted) {
  const plants = Math.max(0, Math.floor(Number(plantsWanted) || 0));
  if (plants < 1) return null;
  const cav = Math.max(1, Math.floor(Number(allocation.cavity) || 126));
  const fullTrays = Math.floor(plants / cav);
  const partialTrayPlants = plants - fullTrays * cav;
  const numberOfTrays = fullTrays + (partialTrayPlants > 0 ? 1 : 0);
  return {
    ...allocation,
    plants,
    numberOfFullTrays: fullTrays,
    partialTrayPlants,
    numberOfTrays,
    numberOfBottles: Math.max(
      1,
      Math.floor(Number(allocation.numberOfBottles) || 0)
        ? Math.max(1, Math.ceil((numberOfTrays / Math.max(1, Number(allocation.numberOfTrays) || 1)) * (Number(allocation.numberOfBottles) || plants)))
        : plants
    ),
  };
}

export async function executeSecondaryVehicleLoad({
  dispatchId,
  pollyhouse,
  plants,
  shedLoads,
  inwardSelections,
  plantRowIndex = 0,
  linkedOrderId,
  remarks,
  performedBy,
  directShedLoad = false,
  collectSuggestionsFn,
  collectSuggestionsByIdsFn = null,
  deferAdminWhatsApp = false,
}) {
  const t0 = Date.now();
  const dispatchDoc = await findDispatchActiveByIdOrTransport(dispatchId);
  if (!dispatchDoc) {
    throw new AppError("Vehicle dispatch not found", 404);
  }
  if (!DISPATCH_SHED_ALLOWED_STATUSES.includes(dispatchDoc.transportStatus)) {
    throw new AppError("Vehicle must be PENDING, IN_TRANSIT, or LOADED", 400);
  }

  const dispatchPlantRowIdx = Math.max(0, Number(plantRowIndex) || 0);
  const row = await resolvePlantRowFromDispatch(dispatchDoc, dispatchPlantRowIdx);
  const plantCmsId = row.plantId;
  const plantSubtypeId = row.subTypeId;

  const useManual = Array.isArray(inwardSelections) && inwardSelections.length > 0;
  const manualIds = useManual
    ? [
        ...new Set(
          inwardSelections
            .map((s) => String(s?.secondaryInwardId || "").trim())
            .filter(Boolean)
        ),
      ]
    : [];

  // Manual load only needs the picked inward lines — skip full plant/subtype stock scan.
  const { suggestions } =
    useManual && typeof collectSuggestionsByIdsFn === "function"
      ? await collectSuggestionsByIdsFn(manualIds)
      : await collectSuggestionsFn(plantCmsId, plantSubtypeId);

  const hasExplicitOrderMap = (Array.isArray(inwardSelections) ? inwardSelections : []).some(
    (s) =>
      (Array.isArray(s?.orderAllocations) && s.orderAllocations.length > 0) ||
      (Array.isArray(s?.orderIds) && s.orderIds.length > 0)
  );

  let resolvedOrderId = linkedOrderId;
  /** Several orders share this plant row: split plants FIFO across them. */
  let fifoOrderIds = [];
  if (!resolvedOrderId && !hasExplicitOrderMap) {
    const rowOrderIds = await resolveVehicleOrderIdsForPlantRow(
      dispatchDoc,
      plantCmsId,
      plantSubtypeId
    );
    if (rowOrderIds.length === 1) resolvedOrderId = rowOrderIds[0];
    else if (rowOrderIds.length > 1) fifoOrderIds = rowOrderIds;
  }

  const loadedBefore = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  const alreadyLoaded = loadedBefore.total || 0;
  const vehicleNeedTotal = computeTotalVehiclePlantNeed(dispatchDoc);
  let capPlants = Math.max(0, vehicleNeedTotal - alreadyLoaded);
  if (resolvedOrderId && !hasExplicitOrderMap) {
    const lineRem = dispatchLineRemainingPlants(dispatchDoc, resolvedOrderId);
    if (lineRem != null && lineRem > 0) {
      capPlants = capPlants > 0 ? Math.min(capPlants, lineRem) : lineRem;
    }
  }
  const fifoRemaining = vehicleLineRemainingMap(dispatchDoc, fifoOrderIds);
  if (fifoOrderIds.length) {
    const rowRem = [...fifoRemaining.values()].reduce((s, n) => s + n, 0);
    capPlants = capPlants > 0 ? Math.min(capPlants, rowRem) : rowRem;
  }

  let fifo;
  if (useManual) {
    const enriched = await enrichSuggestionsWithPerCrate(suggestions);
    fifo = allocateManualSecondaryLoads(enriched, inwardSelections, {
      capPlants,
    });
  } else {
    const normalizedInputs = normalizeShedLoadInputs({ pollyhouse, plants, shedLoads });
    if (!normalizedInputs.length) {
      throw new AppError(
        "shedLoads, inwardSelections, or pollyhouse+plants is required",
        400
      );
    }
    if (directShedLoad) {
      fifo = allocateDirectShedLoads(suggestions, normalizedInputs, { capPlants });
    } else {
      fifo = allocateMultiShedFifoLoads(suggestions, normalizedInputs);
    }
  }
  if (!fifo.ok) {
    throw new AppError(fifo.error || "Allocation failed", 400);
  }

  if (
    !hasExplicitOrderMap &&
    (resolvedOrderId || fifoOrderIds.length) &&
    fifo.totalAllocated > capPlants
  ) {
    throw new AppError(
      `Selection ${fifo.totalAllocated} exceeds remaining cap ${capPlants}`,
      400
    );
  }

  /** Expand stock allocations into per-order plant slices. */
  const workItems = [];
  for (const allocation of fifo.allocations) {
    let resolved;
    if (fifoOrderIds.length) {
      const take = takePlantsFromOrdersFifo(allocation.plants, fifoOrderIds, fifoRemaining);
      if (take.unassigned > 0) {
        throw new AppError(
          `Selection exceeds remaining need of orders on this vehicle by ${take.unassigned}`,
          400
        );
      }
      resolved = { allocations: take.allocations };
    } else {
      resolved = resolveOrderAllocationsForSelection(allocation, {
        linkedOrderId: resolvedOrderId,
        dispatchDoc,
      });
    }
    if (resolved.error) {
      throw new AppError(resolved.error, 400);
    }
    for (const part of resolved.allocations || []) {
      const scaled = scaleAllocationToPlants(allocation, part.plants);
      if (!scaled) continue;
      const oid = part.orderId ? String(part.orderId) : null;
      if (oid) {
        const onVehicle = unionDispatchOrderObjectIds(dispatchDoc).some(
          (id) => String(id) === oid
        );
        if (!onVehicle) {
          throw new AppError(`Order ${oid} is not on this vehicle dispatch`, 400);
        }
        const rem = dispatchLineRemainingPlants(dispatchDoc, oid);
        if (rem != null && part.plants > rem) {
          throw new AppError(
            `Order allocation ${part.plants} exceeds remaining ${rem} for order`,
            400
          );
        }
      }
      workItems.push({
        allocation: scaled,
        linkedOrderId: oid || undefined,
      });
    }
  }

  if (!workItems.length) {
    throw new AppError("No plant allocations to load", 400);
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const freshDispatch = await Dispatch.findById(dispatchDoc._id).session(session);
    if (!freshDispatch) {
      throw new AppError("Vehicle dispatch not found", 404);
    }

    // Reuse maxSeq from the loaded-sum scan — skip a second PlantOutward aggregate.
    let seq = (Number(loadedBefore.maxFulfillmentSeq) || 0) + 1;
    const results = [];
    let slotSubtractTotal = 0;
    const plantsByOrder = new Map();
    const orderLoadedResults = [];
    const lineCache = {
      outwardByBatch: new Map(),
      batchById: new Map(),
      orderById: new Map(),
    };

    for (const item of workItems) {
      const lineResult = await executeOneSecondaryOutwardLine({
        session,
        batchId: item.allocation.batchId,
        allocation: item.allocation,
        pollyhouse: item.allocation.pollyhouse,
        linkedDispatchDoc: freshDispatch,
        dispatchPlantRowIdx,
        fulfillmentSeq: seq,
        linkedOrderId: item.linkedOrderId,
        remarks,
        performedBy,
        cache: lineCache,
      });
      results.push(lineResult);
      slotSubtractTotal += lineResult.slotSubtract || 0;
      seq += 1;

      if (item.linkedOrderId) {
        const oid = String(item.linkedOrderId);
        plantsByOrder.set(
          oid,
          (plantsByOrder.get(oid) || 0) + item.allocation.plants
        );
        const orderLoaded = await updateDispatchOrderShedLoaded({
          session,
          dispatchDoc: freshDispatch,
          orderId: oid,
          plantsLoaded: item.allocation.plants,
          batchMeta: {
            batchId: item.allocation.batchId,
            batchNumber: item.allocation.batchNumber,
            secondaryInwardId: item.allocation.secondaryInwardId,
            pollyhouse: item.allocation.pollyhouse,
          },
          persist: false,
        });
        if (orderLoaded) orderLoadedResults.push(orderLoaded);
      }
    }

    const finalizeResults = [];
    const orderLoadedById = new Map();
    for (const r of orderLoadedResults) {
      orderLoadedById.set(String(r.orderId), r);
    }
    for (const [oid] of plantsByOrder) {
      const orderLoaded = orderLoadedById.get(oid);
      const result = await finalizeOrderOnShedLineLoaded({
        session,
        orderId: oid,
        dispatchDoc: freshDispatch,
        orderLoaded,
        performedBy,
      });
      if (result) finalizeResults.push(result);
      await syncOrderVehicleLoadedFlag({ session, orderId: oid, dispatchDoc: freshDispatch });
    }

    const plantsAdded = fifo.totalAllocated || 0;
    const nextByRow = new Map(loadedBefore.byRow || []);
    nextByRow.set(
      dispatchPlantRowIdx,
      (nextByRow.get(dispatchPlantRowIdx) || 0) + plantsAdded
    );
    const nextLoadedSums = {
      total: alreadyLoaded + plantsAdded,
      byRow: nextByRow,
      byOrder: loadedBefore.byOrder || new Map(),
      maxFulfillmentSeq: seq - 1,
    };

    const transportStatus = await syncDispatchTransportStatusAfterShedChange({
      session,
      dispatchDoc: freshDispatch,
      plantRowIndex: dispatchPlantRowIdx,
      loadedSums: nextLoadedSums,
      persist: false,
    });

    // One dispatch write for all order lines + transport status.
    await freshDispatch.save({ session, validateBeforeSave: true });

    await session.commitTransaction();

    const alertChangedBy = performedBy ? String(performedBy) : "Secondary shed";
    for (const fr of finalizeResults) {
      schedulePostShedLoadAlerts({ finalizeResult: fr, changedBy: alertChangedBy });
    }
    schedulePendingDispatchWhatsAppForVehicle(dispatchDoc._id, { changedBy: alertChangedBy });
    if (!deferAdminWhatsApp) {
      scheduleAdminLoadWhatsApp(dispatchDoc, {
        plants: plantsAdded,
        detail: remarks || "",
      });
    }

    const primaryOrderId =
      resolvedOrderId ||
      (plantsByOrder.size === 1 ? [...plantsByOrder.keys()][0] : null);

    console.log("[vehicleLoad] shed ok", {
      dispatchId: String(dispatchDoc._id),
      workItems: workItems.length,
      plants: plantsAdded,
      ms: Date.now() - t0,
      manual: useManual,
    });

    return {
      allocations: results,
      totalLoaded: fifo.totalAllocated,
      slotSubtractTotal,
      orderLoaded:
        orderLoadedResults.find((r) => String(r.orderId) === String(primaryOrderId)) ||
        orderLoadedResults[0] ||
        null,
      orderLoadedList: orderLoadedResults,
      transportStatus,
      shedLoadedPlantsTotal: alreadyLoaded + (fifo.totalAllocated || 0),
      suggestedFulfillmentSequence: seq - workItems.length,
      linkedOrderId: primaryOrderId || null,
    };
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
}
