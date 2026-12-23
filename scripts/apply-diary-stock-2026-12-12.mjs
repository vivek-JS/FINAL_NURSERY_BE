/**
 * Diary stock count 12 Dec 2026.
 * - Add Chili Gauri sowing 17136 on 26/11 (mortality like new sow).
 * - Ensure Old / Pingat / Fresh / फुले लागलेली stock rows per variety.
 * - Keep listed dated sowings; restore Bhujang 10710 (23/11).
 * - Mark every other open sowing for these varieties old + irrelevant.
 *
 *   node scripts/apply-diary-stock-2026-12-12.mjs
 *   node scripts/apply-diary-stock-2026-12-12.mjs --apply
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import { applyPlantsToLinkedSlots, pushEvent } from "../controllers/sowingCompleteHelpers.js";
import { toSowYmd } from "../controllers/sowingSlotReadyHelpers.js";
import { sowingNameOf } from "../modules/sowingEntries/mapSowingEntry.js";
import { setSowBatchIrrelevant } from "../services/sowBatchIrrelevant.service.js";
import { applyStockFieldUpdates } from "../utility/slotStockTrail.js";
import { excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";
import { plantMortalityPct } from "../utility/plantSowingBuffer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const APPLY = process.argv.includes("--apply");
const STOCK_DAY = "2026-12-12";
const STOCK_DATE = "12-12-2026";
const KEY_PREFIX = "diary-stock-2026-12-12";

/** Dated sowings to keep open (plantsSowed + sowDay). */
const KEEP_SOWS = [
  { subtype: /^force-9$/i, plants: 25830, sowDay: "2026-12-10" },
  { subtype: /^s[ií]mbha$/i, plants: 13608, sowDay: "2026-12-10" },
  { subtype: /^impact$/i, plants: 104013, sowDay: "2026-11-27" },
  { subtype: /^bhujang$/i, plants: 10710, sowDay: "2026-11-23", restore: true },
  { subtype: /^maxx$/i, plants: 51282, sowDay: "2026-12-01" },
  { subtype: /^shershah$/i, plants: 9198, sowDay: "2026-11-20" },
  { subtype: /^vijay$/i, plant: /muskmelon/i, plants: 13482, sowDay: "2026-12-04" },
  { subtype: /^layalpur$/i, plants: 2016, sowDay: "2026-11-27", pick: "first" },
  { subtype: /^layalpur$/i, plants: 13734, sowDay: "2026-11-24" },
  { subtype: /^layalpur$/i, plants: 19908, sowDay: "2026-12-01" },
  { subtype: /^layalpur$/i, plants: 14616, sowDay: "2026-11-21" },
];

/** Stock-count rows (no mortality). */
const STOCK_ROWS = [
  { plant: /^watermelon$/i, subtype: /^navkiran$/i, key: "navkiran-old", name: "Old", plants: 21000, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^navkiran$/i, key: "navkiran-pingat", name: "Pingat", plants: 13250, oldBatch: false },
  { plant: /^watermelon$/i, subtype: /^navkiran$/i, key: "navkiran-fule", name: "फुले लागलेली", plants: 6000, oldBatch: false },

  { plant: /^watermelon$/i, subtype: /^redking$/i, key: "redking-old", name: "Old", plants: 22500, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^redking$/i, key: "redking-pingat", name: "Pingat", plants: 11200, oldBatch: false },
  { plant: /^watermelon$/i, subtype: /^redking$/i, key: "redking-fresh", name: "Fresh", plants: 16125, oldBatch: false },

  { plant: /^watermelon$/i, subtype: /^ganraj_555$/i, key: "ganraj-old", name: "Old", plants: 9625, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^ganraj_555$/i, key: "ganraj-pingat", name: "Pingat", plants: 12250, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^ganraj_555$/i, key: "ganraj-fresh", name: "Fresh", plants: 9250, oldBatch: false },

  { plant: /^watermelon$/i, subtype: /^force-9$/i, key: "force9-old", name: "Old", plants: 2500, oldBatch: true },

  { plant: /^watermelon$/i, subtype: /^impact$/i, key: "impact-old", name: "Old", plants: 65000, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^impact$/i, key: "impact-fresh", name: "Fresh", plants: 55500, oldBatch: false },

  { plant: /^watermelon$/i, subtype: /^mannat$/i, key: "mannat-fresh", name: "Fresh", plants: 850, oldBatch: false, reuseReq: "SR202611090011" },

  { plant: /^watermelon$/i, subtype: /^bhujang$/i, key: "bhujang-old", name: "Old", plants: 3375, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^bhujang$/i, key: "bhujang-pingat", name: "Pingat", plants: 14125, oldBatch: false },
  { plant: /^watermelon$/i, subtype: /^bhujang$/i, key: "bhujang-fresh", name: "Fresh", plants: 47500, oldBatch: false },

  { plant: /^watermelon$/i, subtype: /^maxx$/i, key: "maxx-old", name: "Old", plants: 2200, oldBatch: true, preferName: /^old/i },

  { plant: /^watermelon$/i, subtype: /^shershah$/i, key: "shershah-old", name: "Old", plants: 7250, oldBatch: true },
  { plant: /^watermelon$/i, subtype: /^shershah$/i, key: "shershah-fresh", name: "Fresh", plants: 6500, oldBatch: false },
];

const VARIETY_FILTERS = [
  { label: "Gauri", plant: /^chili|^chilli/i, subtype: /^gauri$/i },
  { label: "Navkiran", plant: /^watermelon$/i, subtype: /^navkiran$/i },
  { label: "Redking", plant: /^watermelon$/i, subtype: /^redking$/i },
  { label: "Ganraj_555", plant: /^watermelon$/i, subtype: /^ganraj_555$/i },
  { label: "Force-9", plant: /^watermelon$/i, subtype: /^force-9$/i },
  { label: "SImbha", plant: /^watermelon$/i, subtype: /^s[ií]mbha$/i },
  { label: "Impact", plant: /^watermelon$/i, subtype: /^impact$/i },
  { label: "Mannat", plant: /^watermelon$/i, subtype: /^mannat$/i },
  { label: "Bhujang", plant: /^watermelon$/i, subtype: /^bhujang$/i },
  { label: "Bhujang Plus", plant: /^watermelon$/i, subtype: /^bhujang plus$/i },
  { label: "Maxx", plant: /^watermelon$/i, subtype: /^maxx$/i },
  { label: "Shershah", plant: /^watermelon$/i, subtype: /^shershah$/i },
  { label: "Vijay Muskmelon", plant: /^muskmelon$/i, subtype: /^vijay$/i },
  { label: "Layalpur", plant: /^muskmelon$/i, subtype: /^layalpur$/i },
];

function noonUtc(ymd) {
  return new Date(`${ymd}T12:00:00.000Z`);
}

function findBatch(plantSlot, batchId) {
  for (const st of plantSlot?.subtypeSlots || []) {
    for (const slot of st.slots || []) {
      const batch = slot.sowingBatches.id(batchId);
      if (batch) return { slot, batch };
    }
  }
  return null;
}

async function loadSlot(batchId) {
  if (!batchId) return null;
  const plantSlot = await PlantSlot.findOne({ "subtypeSlots.slots.sowingBatches._id": batchId });
  if (!plantSlot) return null;
  const found = findBatch(plantSlot, batchId);
  return found ? { plantSlot, ...found } : null;
}

/** Pre-existing slot counters can be negative and block mongoose min:0 saves. */
function clampSlotNonNeg(slot) {
  if (!slot) return;
  for (const key of ["orderReservedPlants", "availablePlants", "actualPlants", "plantsSowed", "primarySowed"]) {
    if (Number(slot[key]) < 0) slot[key] = 0;
  }
  if (slot.excessiveSowing && Number(slot.excessiveSowing.plants) < 0) {
    slot.excessiveSowing.plants = 0;
  }
}

function brief(row) {
  return {
    id: String(row._id),
    req: row.requestNumber || "",
    subtype: row.subtypeName || "",
    name: row.sowingName || "",
    sow: row.sowingDate || row.sowDay || "",
    sowed: row.plantsSowed || 0,
    cover: row.orderCoveredPlants || 0,
    out: row.dispatchedPlants || 0,
    rem: row.remainingPlants || 0,
    excess: row.excessPlants || 0,
    irr: !!row.isIrrelevant,
  };
}

function notesFor(key) {
  return `Stock count · ${KEY_PREFIX} · ${key}`;
}

async function resolveCms(plantRe, subtypeRe) {
  const plant = await PlantCms.findOne({ name: plantRe })
    .select("name sowingMortality sowingBuffer subtypes._id subtypes.name subtypes.sowingMortality subtypes.plantReadyDays")
    .lean();
  const subtype = (plant?.subtypes || []).find((s) => subtypeRe.test(s.name));
  if (!plant || !subtype) throw new Error(`CMS missing ${plantRe} / ${subtypeRe}`);
  return { plant, subtype, mort: plantMortalityPct(plant, subtype._id), readyDays: subtype.plantReadyDays || 18 };
}

async function sampleShed(subtypeId) {
  const row = await SowingEntry.findOne({ subtypeId, shedName: { $ne: "" } })
    .sort({ sowDay: -1 })
    .select("shedName plantId plantName subtypeId subtypeName")
    .lean();
  return row?.shedName || "Panhalgad (पन्हाळगड)";
}

async function markOld(entry, admin) {
  const located = await loadSlot(entry.sourceBatchId);
  let slotOk = false;
  if (APPLY && located && !entry.isIrrelevant) {
    try {
      clampSlotNonNeg(located.slot);
      await located.plantSlot.save({ validateBeforeSave: false });
      await setSowBatchIrrelevant({
        slotId: String(located.slot._id),
        batchId: String(entry.sourceBatchId),
        isIrrelevant: true,
        performedBy: admin?._id,
      });
      slotOk = true;
      if (located.slot.sowingBatches.length === 1) {
        const again = await PlantSlot.findOne({ "subtypeSlots.slots._id": located.slot._id });
        const slot = findBatch(again, entry.sourceBatchId)?.slot;
        if (slot) {
          if (!slot.excessiveSowing) slot.excessiveSowing = { packets: 0, plants: 0 };
          slot.excessiveSowing.plants = 0;
          clampSlotNonNeg(slot);
          applyStockFieldUpdates(
            slot,
            { availablePlants: 0 },
            admin?._id,
            `Sowing marked old · ${entry.requestNumber || entry.sowingName || entry.subtypeName}`
          );
          await again.save({ validateBeforeSave: false });
        }
      }
    } catch (err) {
      slotOk = false;
      located.slotError = String(err?.message || err);
    }
  }
  if (APPLY) {
    await SowingEntry.updateOne(
      { _id: entry._id },
      { $set: { isIrrelevant: true, oldBatch: true, excessPlants: 0 } }
    );
  }
  return {
    action: "markOld",
    ...brief(entry),
    hadSlot: Boolean(located),
    slotOk,
    slotError: located?.slotError || null,
  };
}

async function restoreRelevant(entry, admin) {
  const located = await loadSlot(entry.sourceBatchId);
  if (!APPLY) {
    return { action: "restore", ...brief(entry), hadSlot: Boolean(located) };
  }
  if (located && entry.isIrrelevant) {
    await setSowBatchIrrelevant({
      slotId: String(located.slot._id),
      batchId: String(entry.sourceBatchId),
      isIrrelevant: false,
      performedBy: admin?._id,
    });
  }
  // Slot batch may already be gone (older mark-old). Entry-only restore is enough.
  const excess = excessFieldsForBatch(
    entry.toObject ? entry.toObject() : entry,
    entry.sowingBufferPct || 0
  ).shownExcess;
  await SowingEntry.updateOne(
    { _id: entry._id },
    {
      $set: {
        isIrrelevant: false,
        oldBatch: false,
        excessPlants: excess,
        remainingPlants: Math.max(0, (entry.plantsSowed || 0) - (entry.bufferPlants || 0) - (entry.dispatchedPlants || 0)),
        sowingName: "",
      },
    }
  );
  const saved = await SowingEntry.findById(entry._id).lean();
  return { action: "restore", before: brief(entry), after: brief(saved), hadSlot: Boolean(located) };
}

async function upsertStockRow(row, admin) {
  const { plant, subtype } = await resolveCms(row.plant, row.subtype);
  const sowingName = sowingNameOf(row.name);
  const shedName = await sampleShed(subtype._id);
  const notes = notesFor(row.key);

  let entry = null;
  if (row.reuseReq) {
    entry = await SowingEntry.findOne({ requestNumber: row.reuseReq });
    if (!entry) throw new Error(`${row.reuseReq} missing for ${row.key}`);
  } else if (row.preferName) {
    entry = await SowingEntry.findOne({
      subtypeId: subtype._id,
      isIrrelevant: { $ne: true },
      sowingName: row.preferName,
      $or: [{ stockCount: true }, { noMortalityReserve: true }],
    });
  }
  if (!entry) {
    const req = await SowingRequest.findOne({ notes }).select("_id requestNumber").lean();
    if (req) entry = await SowingEntry.findOne({ sowingRequestId: req._id });
  }

  if (!APPLY) {
    return {
      action: entry ? "updateStock" : "createStock",
      key: row.key,
      name: sowingName,
      plants: row.plants,
      existing: entry ? brief(entry) : null,
    };
  }

  async function writeExistingStock(target) {
    const located = await loadSlot(target.sourceBatchId);
    if (located) {
      located.batch.plantsSowed = row.plants;
      located.batch.bufferPlants = 0;
      located.batch.sowingBufferPct = 0;
      located.batch.mortalityPct = 0;
      located.batch.noMortalityReserve = true;
      located.batch.excessPlants = row.plants;
      located.batch.shownExcess = row.plants;
      located.batch.availablePlantsApplied = row.plants;
      located.batch.actualPlantsApplied = row.plants;
      located.batch.expectedMortalityApplied = 0;
      located.batch.isIrrelevant = false;
      if (!located.slot.excessiveSowing) located.slot.excessiveSowing = { packets: 0, plants: 0 };
      located.slot.excessiveSowing.plants = row.plants;
      clampSlotNonNeg(located.slot);
      applyStockFieldUpdates(
        located.slot,
        { availablePlants: row.plants, actualPlants: row.plants, expectedMortality: 0 },
        admin?._id,
        `Stock count · ${row.key} → ${row.plants}`
      );
      clampSlotNonNeg(located.slot);
      await located.plantSlot.save({ validateBeforeSave: false });
    }
    await SowingEntry.updateOne(
      { _id: target._id },
      {
        $set: {
          sowingName,
          plantsSowed: row.plants,
          remainingPlants: row.plants,
          excessPlants: row.plants,
          bufferPlants: 0,
          sowingBufferPct: 0,
          noMortalityReserve: true,
          stockCount: true,
          oldBatch: row.oldBatch,
          isIrrelevant: false,
          dispatchedPlants: row.reuseReq ? 0 : target.dispatchedPlants || 0,
          orderCoveredPlants: row.reuseReq ? 0 : target.orderCoveredPlants || 0,
        },
      }
    );
    if (target.sowingRequestId) {
      await SowingRequest.updateOne({ _id: target.sowingRequestId }, { $set: { sowedQuantity: row.plants } });
    }
    return { action: "updateStock", key: row.key, saved: brief(await SowingEntry.findById(target._id).lean()) };
  }

  if (entry && (row.reuseReq || row.preferName)) {
    return writeExistingStock(entry);
  }

  let request = await SowingRequest.findOne({ notes }).select("_id requestNumber").lean();
  if (!request) {
    const sowedAt = noonUtc(STOCK_DAY);
    const doc = new SowingRequest({
      requestNumber: await SowingRequest.generateRequestNumber(),
      plantId: plant._id,
      plantName: plant.name,
      subtypeId: subtype._id,
      subtypeName: subtype.name,
      packetsNeeded: 0,
      packetsRequested: 0,
      excessPackets: 0,
      conversionFactor: 1,
      unitName: "plants",
      status: "issued",
      requestedBy: admin._id,
      issuedBy: admin._id,
      issuedDate: sowedAt,
      notes,
      linkedSlotIds: [],
      linkedOrderIds: [],
      isExcessiveSowing: true,
      seedSource: "COMPANY",
      packetsFromCompany: 0,
      packetsFromRaising: 0,
      packetsIssued: 0,
      packetsUsed: 0,
      packetsReturned: 0,
      sowedQuantity: row.plants,
      shedName,
      completionNotes: notes,
      completedBy: admin._id,
      sowingCompleted: true,
      sowingCompletedDate: sowedAt,
      sowingInProgress: false,
      remainingSowingNeeded: 0,
    });
    await doc.saveWithUniqueRequestNumber();
    request = { _id: doc._id, requestNumber: doc.requestNumber };
  } else {
    await SowingRequest.updateOne({ _id: request._id }, { $set: { sowedQuantity: row.plants } });
  }

  const fields = {
    sourceBatchId: new mongoose.Types.ObjectId(),
    sowingRequestId: request._id,
    requestNumber: request.requestNumber,
    sowingName,
    plantId: plant._id,
    plantName: plant.name,
    subtypeId: subtype._id,
    subtypeName: subtype.name,
    shedName,
    year: 2026,
    sowingDate: STOCK_DATE,
    sowDay: STOCK_DAY,
    plantReadyDate: STOCK_DATE,
    out: STOCK_DATE,
    plantsSowed: row.plants,
    orderCoveredPlants: 0,
    sowingBufferPct: 0,
    bufferPlants: 0,
    excessPlants: row.plants,
    noMortalityReserve: true,
    entryKind: "sowing",
    oldBatch: row.oldBatch,
    isIrrelevant: false,
    stockCount: true,
    stockPlan: false,
    remainingPlants: row.plants,
    dispatchedPlants: 0,
    readyPlants: false,
    readyPlantsReceived: true,
  };

  const existing = await SowingEntry.findOne({ sowingRequestId: request._id }).select("_id").lean();
  if (existing) {
    delete fields.sourceBatchId;
    await SowingEntry.updateOne({ _id: existing._id }, { $set: fields });
  } else {
    await SowingEntry.create(fields);
  }
  return { action: "createStock", key: row.key, saved: brief(await SowingEntry.findOne({ sowingRequestId: request._id }).lean()) };
}

async function addGauriSowing(admin) {
  const { plant, subtype, mort, readyDays } = await resolveCms(/^chili|^chilli/i, /^gauri$/i);
  const PLANTS = 17136;
  const SOW_DAY = "2026-11-26";
  const existing = await SowingEntry.findOne({
    subtypeId: subtype._id,
    sowDay: SOW_DAY,
    plantsSowed: PLANTS,
  }).lean();
  if (existing) {
    if (APPLY && existing.isIrrelevant) {
      await restoreRelevant(existing, admin);
    }
    return { action: "gauriExists", ...brief(existing), mort, readyDays };
  }
  if (!APPLY) {
    return { action: "createGauri", plants: PLANTS, sowDay: SOW_DAY, mort, readyDays, shed: "Office" };
  }

  const sowedAt = noonUtc(SOW_DAY);
  const notes = `Diary sow · Gauri · 26/11/2026 · ${PLANTS}`;
  const requestNumber = await SowingRequest.generateRequestNumber();
  const request = new SowingRequest({
    requestNumber,
    plantId: plant._id,
    plantName: plant.name,
    subtypeId: subtype._id,
    subtypeName: subtype.name,
    packetsNeeded: 0,
    packetsRequested: 0,
    excessPackets: 0,
    conversionFactor: 1,
    unitName: "plants",
    status: "issued",
    requestedBy: admin._id,
    issuedBy: admin._id,
    issuedDate: sowedAt,
    notes,
    linkedSlotIds: [],
    linkedOrderIds: [],
    isExcessiveSowing: true,
    seedSource: "COMPANY",
    packetsFromCompany: 0,
    packetsFromRaising: 0,
    packetsIssued: 0,
    packetsUsed: 0,
    packetsReturned: 0,
    sowedQuantity: PLANTS,
    shedName: "Office",
    completionNotes: notes,
    completedBy: admin._id,
    sowingCompleted: true,
    sowingCompletedDate: sowedAt,
    sowingInProgress: false,
    remainingSowingNeeded: 0,
    completionEvents: [],
  });
  const slotResult = await applyPlantsToLinkedSlots(request, PLANTS, {
    packetsUsed: 0,
    requestNumber,
    linkedOrderIds: [],
    isExcessiveSowing: true,
    shedName: "Office",
    sowedAt,
    plantReadyDays: readyDays,
    mortalityPct: mort,
    resolveByReadyDate: true,
    userId: admin._id,
  });
  pushEvent(request, {
    type: "SOW_COMPLETED",
    by: admin._id,
    quantity: PLANTS,
    unit: "plants",
    message: notes,
    meta: { diary: true, sowDate: toSowYmd(sowedAt), plantReadyDate: slotResult.plantReadyDate || null },
  });
  await request.saveWithUniqueRequestNumber();
  const saved = await SowingEntry.findOne({ sowingRequestId: request._id }).lean();
  return { action: "createGauri", mort, readyDays, saved: brief(saved) };
}

function matchesKeep(entry, keep) {
  if (!keep.subtype.test(entry.subtypeName || "")) return false;
  if (keep.plant && !keep.plant.test(entry.plantName || "")) return false;
  const day = entry.sowDay || "";
  const dmy = String(entry.sowingDate || "");
  const dayOk =
    day === keep.sowDay ||
    dmy === keep.sowDay.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3-$2-$1");
  return dayOk && Number(entry.plantsSowed) === keep.plants;
}

async function resolveKeepIds() {
  const keepIds = new Set();
  const restoreIds = new Set();
  const resolved = [];
  for (const keep of KEEP_SOWS) {
    const q = {
      subtypeName: keep.subtype,
      plantsSowed: keep.plants,
      $or: [
        { sowDay: keep.sowDay },
        { sowingDate: keep.sowDay.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3-$2-$1") },
      ],
    };
    if (keep.plant) q.plantName = keep.plant;
    let rows = await SowingEntry.find(q).sort({ createdAt: 1 }).lean();
    if (keep.pick === "first") rows = rows.slice(0, 1);
    if (!rows.length) {
      resolved.push({ ...keep, found: null });
      continue;
    }
    for (const row of rows) {
      keepIds.add(String(row._id));
      if (keep.restore) restoreIds.add(String(row._id));
      resolved.push({ ...keep, found: brief(row) });
    }
  }
  return { keepIds, restoreIds, resolved };
}

async function main() {
  const uri = process.env.PROD_MONGO_URL || process.env.MONGO_URL;
  if (!uri) throw new Error("PROD_MONGO_URL is required");
  await mongoose.connect(uri);
  const admin = await mongoose.connection.db.collection("users").findOne({ jobTitle: "SUPER_ADMIN" });
  if (!admin?._id) throw new Error("Super admin missing");

  const { keepIds, restoreIds, resolved } = await resolveKeepIds();
  const missingKeep = resolved.filter((r) => !r.found && !r.restore);
  // Bhujang restore may be irrelevant but must exist
  const missingRestore = resolved.filter((r) => r.restore && !r.found);
  if (missingRestore.length) {
    throw new Error(`Keep/restore sowing missing: ${JSON.stringify(missingRestore)}`);
  }

  const report = {
    apply: APPLY,
    keep: resolved,
    gauri: null,
    stock: [],
    restore: [],
    markOld: [],
    openAfter: {},
  };

  report.gauri = await addGauriSowing(admin);

  for (const row of STOCK_ROWS) {
    report.stock.push(await upsertStockRow(row, admin));
  }

  for (const id of restoreIds) {
    const entry = await SowingEntry.findById(id);
    if (entry) report.restore.push(await restoreRelevant(entry, admin));
  }

  // Re-fetch stock row ids so they are not marked old
  const stockKeys = STOCK_ROWS.map((r) => notesFor(r.key));
  const stockReqs = await SowingRequest.find({ notes: { $in: stockKeys } }).select("_id").lean();
  const stockEntries = await SowingEntry.find({
    $or: [
      { sowingRequestId: { $in: stockReqs.map((r) => r._id) } },
      { requestNumber: "SR202611090011" },
      { subtypeName: /^maxx$/i, sowingName: /^old/i, isIrrelevant: { $ne: true }, stockCount: true },
      { subtypeName: /^maxx$/i, sowingName: /^old/i, isIrrelevant: { $ne: true }, noMortalityReserve: true },
    ],
  })
    .select("_id")
    .lean();
  for (const row of stockEntries) keepIds.add(String(row._id));
  if (report.gauri?.saved?.id) keepIds.add(report.gauri.saved.id);
  if (report.gauri?.id) keepIds.add(report.gauri.id);

  for (const v of VARIETY_FILTERS) {
    const cms = await resolveCms(v.plant, v.subtype).catch(() => null);
    if (!cms) continue;
    const open = await SowingEntry.find({
      subtypeId: cms.subtype._id,
      isIrrelevant: { $ne: true },
    });
    for (const entry of open) {
      if (keepIds.has(String(entry._id))) continue;
      // freshly created stock rows share keepIds via notes lookup; also protect by notes key
      if (entry.stockCount && String(entry.sowDay) === STOCK_DAY) {
        keepIds.add(String(entry._id));
        continue;
      }
      report.markOld.push(await markOld(entry, admin));
    }
  }

  for (const v of VARIETY_FILTERS) {
    const cms = await resolveCms(v.plant, v.subtype).catch(() => null);
    if (!cms) continue;
    const open = await SowingEntry.find({ subtypeId: cms.subtype._id, isIrrelevant: { $ne: true } })
      .select("requestNumber sowingName sowingDate sowDay plantsSowed orderCoveredPlants dispatchedPlants remainingPlants excessPlants isIrrelevant subtypeName")
      .lean();
    report.openAfter[v.label] = open.map(brief);
  }

  if (missingKeep.length) {
    report.warningMissingKeep = missingKeep;
  }

  console.log(JSON.stringify(report, null, 2));
}

try {
  await main();
} finally {
  if (mongoose.connection.readyState) await mongoose.disconnect();
}
