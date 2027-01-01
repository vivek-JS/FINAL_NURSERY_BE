import mongoose from "mongoose";
import AppError from "../utility/appError.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantCms from "../models/plantCms.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import PrimaryBatchLedger from "../models/primaryBatchLedger.model.js";
import WhatsAppPrimarySlip from "../models/whatsappPrimarySlip.model.js";
import {
  BOTTLES_PER_TRAY,
  addCalendarDays,
  applySend,
  applySow,
  mortalityExpectedPlants,
  parseDay,
  plantsNotSent,
  readyDaysForSize,
  returnBottles,
  stockBySize,
  takeBottles,
  traySplit,
  normalizeSize,
} from "../utility/primaryLedgerMath.js";
import { notifyPrimaryShed, notifySecondaryReceive } from "./primaryShedNotice.service.js";

function presentSow(sow) {
  const raw = typeof sow.toObject === "function" ? sow.toObject() : sow;
  const sent = Math.floor(Number(raw.plantsSent) || 0);
  return {
    id: String(raw._id),
    sowDate: raw.sowDate,
    bottlesUsed: raw.bottlesUsed,
    trays: Number(raw.trays) > 0 ? Number(raw.trays) : (Math.floor(Number(raw.bottlesUsed) || 0) / BOTTLES_PER_TRAY),
    notFullTrays: raw.bottlesUsed % BOTTLES_PER_TRAY !== 0,
    size: raw.size,
    expectedPlants: raw.expectedPlants,
    mortalityExpectedPlants: raw.mortalityExpectedPlants,
    readyDate: raw.readyDate,
    plantsSent: sent,
    plantsNotSent: plantsNotSent(raw.mortalityExpectedPlants, sent),
    laboursLadies: Math.floor(Number(raw.laboursLadies) || 0),
    laboursGents: Math.floor(Number(raw.laboursGents) || 0),
  };
}

function presentLedger(doc, label = {}) {
  const split = traySplit(doc.bottlesLeft);
  const sows = [...(doc.sows || [])]
    .map(presentSow)
    .sort((a, b) => new Date(b.sowDate) - new Date(a.sowDate));
  return {
    batchId: String(doc.batchId),
    batchNumber: label.batchNumber || "",
    plant: label.plant || "",
    subtype: label.subtype || "",
    primaryPlantReadyDays: label.primaryPlantReadyDays || 0,
    bottlesReceived: doc.bottlesReceived || 0,
    bottlesSown: doc.bottlesSown || 0,
    bottlesLeft: split.bottles,
    completeTrays: split.completeTrays,
    incompleteBottles: split.incompleteBottles,
    expectedPlants: doc.expectedPlants || 0,
    mortalityExpectedPlants: doc.mortalityExpectedPlants || 0,
    plantsSent: doc.plantsSent || 0,
    plantsNotSent: plantsNotSent(doc.mortalityExpectedPlants, doc.plantsSent),
    readyDaysBySize: label.readyDaysBySize || { R1: 1, R2: 1, R3: 1 },
    sizes: stockBySize(doc.receipts, doc.sows),
    sows,
  };
}

async function labelsFor(batchIds) {
  const ids = [...new Set(batchIds.map(String).filter(Boolean))];
  if (!ids.length) return new Map();
  const batches = await DispatchBatch.find({ _id: { $in: ids } })
    .select("batchNumber primaryPlantReadyDays primaryR2PlantReadyDays primaryR3PlantReadyDays plantCmsId plantSubtypeId")
    .lean();
  const plantIds = [...new Set(batches.map((b) => b.plantCmsId).filter(Boolean).map(String))];
  const plants = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } }).select("name subtypes._id subtypes.name").lean()
    : [];
  const plantById = new Map(plants.map((plant) => [String(plant._id), plant]));
  const map = new Map();
  for (const batch of batches) {
    const plant = plantById.get(String(batch.plantCmsId || ""));
    const subtype = plant?.subtypes?.find((row) => String(row._id) === String(batch.plantSubtypeId));
    map.set(String(batch._id), {
      batchNumber: batch.batchNumber || "",
      plant: plant?.name || "",
      subtype: subtype?.name || "",
      primaryPlantReadyDays: batch.primaryPlantReadyDays || 0,
      readyDaysBySize: {
        R1: readyDaysForSize(batch, "R1"),
        R2: readyDaysForSize(batch, "R2"),
        R3: readyDaysForSize(batch, "R3"),
      },
    });
  }
  return map;
}

async function labelFor(batchId) {
  const map = await labelsFor([batchId]);
  return map.get(String(batchId)) || {};
}

function assertId(value, name) {
  if (!mongoose.isValidObjectId(value)) throw new AppError(`${name} is required`, 400);
}

async function saveLedger(ledger) {
  try {
    await ledger.save();
  } catch (err) {
    if (err?.name === "VersionError") {
      throw new AppError("Stock changed. Refresh and try again.", 409);
    }
    throw err;
  }
}

export async function listPrimaryBoard() {
  const [ledgers, outwards] = await Promise.all([
    PrimaryBatchLedger.find().lean(),
    PlantOutward.find({ "outward.0": { $exists: true } })
      .select(
        "batchId outward._id outward.outwardDate outward.size outward.bottles outward.plants outward.rootingDate outward.primaryReviewStatus outward.transferStatus"
      )
      .lean(),
  ]);

  const received = new Set();
  for (const ledger of ledgers) {
    for (const receipt of ledger.receipts || []) received.add(String(receipt.labOutwardId));
  }

  const toReceive = [];
  const batchIds = ledgers.map((row) => row.batchId);
  for (const doc of outwards) {
    batchIds.push(doc.batchId);
    for (const lab of doc.outward || []) {
      if (lab.primaryReviewStatus === "rejected") continue;
      if (lab.transferStatus && lab.transferStatus !== "available") continue;
      if (received.has(String(lab._id))) continue;
      const bottles = Math.floor(Number(lab.bottles) || 0);
      if (bottles < 1) continue;
      const split = traySplit(bottles);
      toReceive.push({
        batchId: String(doc.batchId),
        labOutwardId: String(lab._id),
        outwardDate: lab.outwardDate,
        rootingDate: lab.rootingDate,
        size: lab.size,
        bottles,
        plants: Math.floor(Number(lab.plants) || 0),
        completeTrays: split.completeTrays,
        incompleteBottles: split.incompleteBottles,
      });
    }
  }

  const labels = await labelsFor(batchIds);
  for (const line of toReceive) Object.assign(line, labels.get(line.batchId) || {});
  toReceive.sort((a, b) => new Date(b.outwardDate || 0) - new Date(a.outwardDate || 0));

  const batches = ledgers
    .map((row) => presentLedger(row, labels.get(String(row.batchId))))
    .sort((a, b) => String(a.batchNumber).localeCompare(String(b.batchNumber)));

  return { toReceive, batches };
}

async function loadOrCreateLedger(batchId) {
  let ledger = await PrimaryBatchLedger.findOne({ batchId });
  if (ledger) return ledger;
  try {
    return await PrimaryBatchLedger.create({ batchId });
  } catch (err) {
    if (err?.code !== 11000) throw err;
    return PrimaryBatchLedger.findOne({ batchId });
  }
}

export async function receiveLabLine({ batchId, labOutwardId }) {
  assertId(batchId, "Batch");
  assertId(labOutwardId, "Lab line");
  const plantOutward = await PlantOutward.findOne({ batchId }).select("outward");
  if (!plantOutward) throw new AppError("No lab outward for this batch", 404);
  const lab = plantOutward.outward.id(labOutwardId);
  if (!lab) throw new AppError("Lab line not found", 404);
  if (lab.primaryReviewStatus === "rejected") throw new AppError("This lab line was rejected", 400);
  if (lab.transferStatus && lab.transferStatus !== "available") {
    throw new AppError("This lab line is already transferred", 400);
  }
  const bottles = Math.floor(Number(lab.bottles) || 0);
  if (bottles < 1) throw new AppError("Lab line has no bottles", 400);

  const ledger = await loadOrCreateLedger(batchId);
  if (ledger.receipts.some((row) => String(row.labOutwardId) === String(lab._id))) {
    throw new AppError("This lab line is already received", 400);
  }
  ledger.receipts.push({
    labOutwardId: lab._id,
    bottles,
    bottlesLeft: bottles,
    plants: Math.max(0, Math.floor(Number(lab.plants) || 0)),
    size: lab.size,
    outwardDate: lab.outwardDate,
    rootingDate: lab.rootingDate,
    receivedAt: new Date(),
  });
  ledger.bottlesReceived += bottles;
  ledger.bottlesLeft += bottles;
  await saveLedger(ledger);
  notifyPrimaryShed("receive").catch(() => {});
  return presentLedger(ledger, await labelFor(batchId));
}

function labourCounts(laboursLadies, laboursGents, required) {
  const ladies = Math.max(0, Math.floor(Number(laboursLadies) || 0));
  const gents = Math.max(0, Math.floor(Number(laboursGents) || 0));
  if (required && ladies + gents < 1) throw new AppError("Enter ladies or gents", 400);
  return { ladies, gents };
}

function planSow(ledger, batch, jobs, { ladies, gents, sowDate }) {
  const seen = new Set();
  let working = {
    receipts: ledger.receipts.map((row) => (typeof row.toObject === "function" ? row.toObject() : { ...row })),
    bottlesLeft: ledger.bottlesLeft,
    bottlesSown: ledger.bottlesSown,
    expectedPlants: ledger.expectedPlants,
    mortalityExpectedPlants: ledger.mortalityExpectedPlants,
  };
  const created = [];
  for (const line of jobs) {
    const sowSize = normalizeSize(line.size);
    if (seen.has(sowSize)) throw new AppError(`${sowSize} is already on this entry`, 400);
    seen.add(sowSize);
    const asked = Math.floor(Number(line.readyDays) || 0);
    const applied = applySow(working, {
      bottles: line.bottles,
      expectedPlants: line.expectedPlants,
      size: sowSize,
      sowDate: sowDate || line.sowDate || undefined,
      readyDays: asked > 0 ? Math.min(365, asked) : readyDaysForSize(batch, sowSize),
    });
    if (applied.error) throw new AppError(applied.error, 400);
    working = applied;
    created.push({ ...applied.sow, laboursLadies: ladies, laboursGents: gents });
  }
  return { working, created };
}

function receiptObjects(ledger) {
  return (ledger.receipts || []).map((row) => (typeof row.toObject === "function" ? row.toObject() : { ...row }));
}

function recomputeLedger(ledger) {
  const receipts = receiptObjects(ledger);
  ledger.bottlesLeft = receipts.reduce((sum, row) => sum + Math.max(0, Math.floor(Number(row.bottlesLeft) || 0)), 0);
  ledger.bottlesSown = (ledger.sows || []).reduce((sum, row) => sum + Math.max(0, Math.floor(Number(row.bottlesUsed) || 0)), 0);
  ledger.expectedPlants = (ledger.sows || []).reduce(
    (sum, row) => sum + Math.max(0, Math.floor(Number(row.expectedPlants) || 0)),
    0
  );
  ledger.mortalityExpectedPlants = (ledger.sows || []).reduce(
    (sum, row) => sum + Math.max(0, Math.floor(Number(row.mortalityExpectedPlants) || 0)),
    0
  );
  ledger.plantsSent = (ledger.sows || []).reduce((sum, row) => sum + Math.max(0, Math.floor(Number(row.plantsSent) || 0)), 0);
}

function wholeCount(value, name) {
  const n = Math.floor(Number(String(value ?? "").replace(/,/g, "")));
  if (!Number.isFinite(n) || n < 1) throw new AppError(`Enter ${name}`, 400);
  return n;
}

function writeSow(ledger, planned) {
  ledger.receipts = planned.working.receipts;
  ledger.bottlesLeft = planned.working.bottlesLeft;
  ledger.bottlesSown = planned.working.bottlesSown;
  ledger.expectedPlants = planned.working.expectedPlants;
  ledger.mortalityExpectedPlants = planned.working.mortalityExpectedPlants;
  for (const sow of planned.created) ledger.sows.push(sow);
}

async function loadSowPair(batchId) {
  assertId(batchId, "Batch");
  const batch = await DispatchBatch.findById(batchId).select(
    "primaryPlantReadyDays primaryR2PlantReadyDays primaryR3PlantReadyDays batchNumber"
  );
  if (!batch) throw new AppError("Batch not found", 404);
  const ledger = await loadOrCreateLedger(batchId);
  if (!ledger) throw new AppError("Could not open primary ledger", 400);
  return { batch, ledger };
}

export async function sowBottles({
  batchId,
  bottles,
  expectedPlants,
  sowDate,
  size,
  lines,
  laboursLadies,
  laboursGents,
}) {
  const { batch, ledger } = await loadSowPair(batchId);
  const usingLines = Array.isArray(lines);
  const jobs = (usingLines ? lines : [{ size, bottles, expectedPlants }]).filter(
    (line) => Math.floor(Number(line?.bottles) || 0) > 0
  );
  if (!jobs.length) throw new AppError("Enter bottles for lagwad", 400);
  const crew = labourCounts(laboursLadies, laboursGents, usingLines);
  const planned = planSow(ledger, batch, jobs, { ...crew, sowDate });
  writeSow(ledger, planned);
  await saveLedger(ledger);
  notifyPrimaryShed("sow").catch(() => {});
  return presentLedger(ledger, await labelFor(batchId));
}

/** One lagwad save can cover several batches. Nothing is written if any batch fails the check. */
export async function sowMany({ batches, laboursLadies, laboursGents, sowDate }) {
  if (!Array.isArray(batches) || batches.length < 1) throw new AppError("Choose a batch", 400);
  const crew = labourCounts(laboursLadies, laboursGents, true);
  const seen = new Set();
  const ready = [];
  for (const item of batches) {
    const id = String(item?.batchId || "");
    if (seen.has(id)) throw new AppError("That batch is already on this lagwad", 400);
    seen.add(id);
    const { batch, ledger } = await loadSowPair(id);
    const jobs = (Array.isArray(item?.lines) ? item.lines : []).filter(
      (line) => Math.floor(Number(line?.bottles) || 0) > 0
    );
    if (!jobs.length) throw new AppError(`Enter bottles for ${batch.batchNumber || "each batch"}`, 400);
    ready.push({ batchId: id, ledger, planned: planSow(ledger, batch, jobs, { ...crew, sowDate }) });
  }
  const saved = [];
  for (const row of ready) {
    writeSow(row.ledger, row.planned);
    await saveLedger(row.ledger);
    saved.push(await presentLedger(row.ledger, await labelFor(row.batchId)));
  }
  notifyPrimaryShed("sow").catch(() => {});
  return { batches: saved };
}

export async function sendPlants({ batchId, sowId, plants }) {
  assertId(batchId, "Batch");
  assertId(sowId, "Sowing row");
  const count = Math.floor(Number(plants) || 0);
  if (count < 1) throw new AppError("Enter plants to send", 400);

  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const ledger = await PrimaryBatchLedger.findOne({ batchId }).session(session);
    if (!ledger) throw new AppError("Nothing received for this batch", 404);
    const sow = ledger.sows.id(sowId);
    if (!sow) throw new AppError("Sowing row not found", 404);
    const applied = applySend(sow, count);
    if (applied.error) throw new AppError(applied.error, 400);

    let outward = await PlantOutward.findOne({ batchId }).session(session).select("_id");
    if (!outward) {
      const batch = await DispatchBatch.findById(batchId).session(session).select("dateAdded");
      if (!batch) throw new AppError("Batch not found", 404);
      const created = await PlantOutward.create(
        [{ batchId, dateAdded: batch.dateAdded || new Date() }],
        { session }
      );
      outward = created[0];
    }

    const pushed = await PlantOutward.findOneAndUpdate(
      { _id: outward._id },
      {
        $push: {
          primaryOutward: {
            primaryOutwardDate: new Date(),
            numberOfBottles: 0,
            size: sow.size,
            cavity: 1,
            numberOfTrays: 0,
            totalQuantity: count,
            numberOfPlants: count,
            availableQuantity: count,
            pollyhouse: "Primary",
            laboursEngaged: 1,
            transferStatus: "available",
            remarks: "Primary ledger send",
            qualityOfDispatch: "Primary ledger",
            isReceived: false,
            dateOfPlantation: new Date(),
            numberOfDaysTaken: 0,
            ledgerSowId: sow._id,
          },
        },
      },
      { new: true, session, runValidators: true }
    );
    if (!pushed) throw new AppError("Could not send plants", 400);

    sow.plantsSent = applied.plantsSent;
    ledger.plantsSent += count;
    await ledger.save({ session });
    await session.commitTransaction();
    const sentLine = pushed.primaryOutward[pushed.primaryOutward.length - 1];
    const presented = presentLedger(ledger, await labelFor(batchId));
    notifySecondaryReceive({
      batchId,
      batchNumber: presented.batchNumber,
      plant: presented.plant,
      size: sow.size,
      plants: count,
      primaryOutwardId: sentLine?._id,
    }).catch(() => {});
    return presented;
  } catch (err) {
    await session.abortTransaction();
    if (err?.name === "VersionError") {
      throw new AppError("Stock changed. Refresh and try again.", 409);
    }
    throw err;
  } finally {
    session.endSession();
  }
}

/**
 * Correct an accepted primary lagwad. R1, R2, and R3 stay on the same sowing.
 * Bottles go back to lab receipts, then the new bottle counts are taken again.
 */
export async function editPrimaryLagwad({
  sowId,
  sowIds,
  batchId,
  shed,
  sowDate,
  laboursLadies,
  laboursGents,
  lines,
}) {
  assertId(sowId, "Sowing row");
  const ids = [...new Set((Array.isArray(sowIds) && sowIds.length ? sowIds : [sowId]).map(String))];
  for (const id of ids) assertId(id, "Sowing row");

  const source = await PrimaryBatchLedger.findOne({ "sows._id": sowId });
  if (!source) throw new AppError("Sowing row not found", 404);
  const sows = ids.map((id) => {
    const sow = source.sows.id(id);
    if (!sow) throw new AppError("Sowing row not found", 404);
    return sow;
  });

  const nextBatchId = batchId || source.batchId;
  assertId(nextBatchId, "Batch");
  const batch = await DispatchBatch.findById(nextBatchId).select(
    "primaryPlantReadyDays primaryR2PlantReadyDays primaryR3PlantReadyDays batchNumber"
  );
  if (!batch) throw new AppError("Batch not found", 404);

  const moving = String(nextBatchId) !== String(source.batchId);
  if (moving && sows.some((sow) => Math.floor(Number(sow.plantsSent) || 0) > 0)) {
    throw new AppError("This sowing has already been sent. Keep the same batch.", 400);
  }

  const crew = labourCounts(laboursLadies, laboursGents, true);
  const day = parseDay(sowDate);
  if (!day) throw new AppError("Lagwad date is invalid", 400);
  const shedName = String(shed || "").trim();
  if (!shedName) throw new AppError("Choose a shed", 400);

  const lineById = new Map(
    (Array.isArray(lines) ? lines : []).map((line) => [String(line?.id || line?.sowId || ""), line])
  );

  const ledger = await PrimaryBatchLedger.findById(source._id);
  if (!ledger) throw new AppError("Sowing row not found", 404);
  let target = ledger;
  if (moving) {
    target = await loadOrCreateLedger(nextBatchId);
    if (!target) throw new AppError("Could not open primary ledger", 400);
  }

  try {

    const snapshots = [];
    for (const id of ids) {
      const sow = ledger.sows.id(id);
      if (!sow) throw new AppError("Sowing row not found", 404);
      const line = lineById.get(id) || {};
      const size = normalizeSize(line.size || sow.size);
      if (size !== sow.size) throw new AppError("Size cannot change on an edit", 400);
      const bottles = wholeCount(line.bottles ?? sow.bottlesUsed, "bottles");
      const plants = wholeCount(line.plants ?? sow.expectedPlants, "plants");
      const mortality = mortalityExpectedPlants(plants);
      const sent = Math.floor(Number(sow.plantsSent) || 0);
      if (mortality < sent) {
        throw new AppError(`${size} already sent ${sent} plants. Expected plants cannot go below that.`, 400);
      }
      snapshots.push({
        id,
        size,
        bottles,
        plants,
        mortality,
        sent,
        taken: Math.floor(Number(sow.bottlesTaken) || 0),
        data: typeof sow.toObject === "function" ? sow.toObject() : { ...sow },
      });
    }

    let receipts = receiptObjects(ledger);
    for (const row of snapshots) {
      const given = returnBottles(receipts, row.taken, row.size);
      receipts = given.receipts;
    }
    ledger.receipts = receipts;
    if (moving) {
      for (const row of snapshots) ledger.sows.pull(row.id);
      recomputeLedger(ledger);
      receipts = receiptObjects(target);
    }

    for (const row of snapshots) {
      const taken = takeBottles(receipts, row.bottles, row.size, { allowShort: true });
      receipts = taken?.receipts || receipts;
      const deducted = Math.max(0, Math.floor(Number(taken?.taken) || 0));
      const readyDays = readyDaysForSize(batch, row.size);
      const nextSow = {
        ...row.data,
        _id: row.data._id,
        sowDate: day,
        bottlesUsed: row.bottles,
        bottlesTaken: deducted,
        trays: row.bottles / BOTTLES_PER_TRAY,
        size: row.size,
        expectedPlants: row.plants,
        mortalityExpectedPlants: row.mortality,
        readyDate: addCalendarDays(day, readyDays),
        plantsSent: row.sent,
        laboursLadies: crew.ladies,
        laboursGents: crew.gents,
      };
      if (moving) target.sows.push(nextSow);
      else {
        const sow = ledger.sows.id(row.id);
        sow.sowDate = nextSow.sowDate;
        sow.bottlesUsed = nextSow.bottlesUsed;
        sow.bottlesTaken = nextSow.bottlesTaken;
        sow.trays = nextSow.trays;
        sow.expectedPlants = nextSow.expectedPlants;
        sow.mortalityExpectedPlants = nextSow.mortalityExpectedPlants;
        sow.readyDate = nextSow.readyDate;
        sow.laboursLadies = nextSow.laboursLadies;
        sow.laboursGents = nextSow.laboursGents;
      }
    }

    if (moving) {
      target.receipts = receipts;
      recomputeLedger(target);
      await saveLedger(ledger);
      await saveLedger(target);
    } else {
      ledger.receipts = receipts;
      recomputeLedger(ledger);
      await saveLedger(ledger);
    }

    const objectIds = ids.map((id) => new mongoose.Types.ObjectId(id));
    const slips = await WhatsAppPrimarySlip.find({ "lines.sowId": { $in: objectIds } });
    for (const slip of slips) {
      slip.shed = shedName;
      slip.batchId = batch._id;
      slip.batchNumber = batch.batchNumber || slip.batchNumber;
      slip.sowDate = String(sowDate).slice(0, 10);
      slip.laboursLadies = crew.ladies;
      slip.laboursGents = crew.gents;
      for (const line of slip.lines || []) {
        const match = snapshots.find((row) => String(row.id) === String(line.sowId));
        if (!match) continue;
        line.plants = match.plants;
        line.bottles = match.bottles;
      }
      slip.totalPlants = (slip.lines || []).reduce((sum, line) => sum + Math.floor(Number(line.plants) || 0), 0);
      slip.totalBottles = (slip.lines || []).reduce((sum, line) => sum + Math.floor(Number(line.bottles) || 0), 0);
      slip.trays = slip.totalBottles > 0 ? slip.totalBottles / 30 : 0;
      const people = crew.ladies + crew.gents;
      slip.plantsPerPerson = people > 0 && slip.totalPlants > 0 ? Math.round(slip.totalPlants / people) : 0;
      await slip.save();
    }
  } catch (err) {
    if (err?.name === "VersionError") throw new AppError("Stock changed. Refresh and try again.", 409);
    throw err;
  }

  notifyPrimaryShed("sow").catch(() => {});
  return listPrimaryLagwadEntries();
}

/** One row per primary sow, with the lab bottles it used and any secondary inward that came from it. */
export async function listPrimaryLagwadEntries() {
  const ledgers = await PrimaryBatchLedger.find().lean();
  const batchIds = ledgers.map((row) => row.batchId).filter(Boolean);
  const [labels, slips, outwards] = await Promise.all([
    labelsFor(batchIds),
    WhatsAppPrimarySlip.find({ kind: "lagwad" }).select("shed supervisorName lines.sowId").lean(),
    PlantOutward.find({ batchId: { $in: batchIds } })
      .select(
        "primaryOutward._id primaryOutward.ledgerSowId primaryOutward.totalQuantity primaryOutward.isReceived primaryOutward.secondaryAcknowledgedAt secondaryInward.sourcePrimaryOutwardId secondaryInward.totalQuantity secondaryInward.pollyhouse"
      )
      .lean(),
  ]);

  const slipBySow = new Map();
  for (const slip of slips) {
    for (const line of slip.lines || []) {
      if (!line.sowId) continue;
      slipBySow.set(String(line.sowId), {
        shed: slip.shed || "",
        supervisorName: slip.supervisorName || "",
      });
    }
  }

  const secondaryByOutward = new Map();
  for (const doc of outwards) {
    for (const row of doc.secondaryInward || []) {
      if (!row.sourcePrimaryOutwardId) continue;
      const key = String(row.sourcePrimaryOutwardId);
      const prev = secondaryByOutward.get(key) || { plants: 0, shed: "" };
      prev.plants += Math.floor(Number(row.totalQuantity) || 0);
      if (row.pollyhouse) prev.shed = row.pollyhouse;
      secondaryByOutward.set(key, prev);
    }
  }

  const sentBySow = new Map();
  for (const doc of outwards) {
    for (const row of doc.primaryOutward || []) {
      if (!row.ledgerSowId) continue;
      const key = String(row.ledgerSowId);
      const secondary = secondaryByOutward.get(String(row._id)) || { plants: 0, shed: "" };
      const list = sentBySow.get(key) || [];
      list.push({
        plants: Math.floor(Number(row.totalQuantity) || 0),
        received: Boolean(row.isReceived),
        acknowledged: Boolean(row.secondaryAcknowledgedAt),
        secondaryPlants: secondary.plants,
        secondaryShed: secondary.shed,
      });
      sentBySow.set(key, list);
    }
  }

  const entries = [];
  for (const ledger of ledgers) {
    const label = labels.get(String(ledger.batchId)) || {};
    for (const sow of ledger.sows || []) {
      const id = String(sow._id);
      const slip = slipBySow.get(id) || {};
      const sends = sentBySow.get(id) || [];
      const plantsSent = Math.floor(Number(sow.plantsSent) || 0);
      const expectedPlants = Math.floor(Number(sow.expectedPlants) || 0);
      const dispatchablePlants = Math.floor(Number(sow.mortalityExpectedPlants) || 0);
      const secondaryPlants = sends.reduce((sum, row) => sum + row.secondaryPlants, 0);
      entries.push({
        id,
        batchId: String(ledger.batchId),
        batchNumber: label.batchNumber || "",
        plant: label.plant || "",
        subtype: label.subtype || "",
        shed: slip.shed || "",
        supervisorName: slip.supervisorName || "",
        size: sow.size || "",
        sowDate: sow.sowDate,
        readyDate: sow.readyDate,
        bottlesUsed: Math.floor(Number(sow.bottlesUsed) || 0),
        trays: Number(sow.trays) > 0 ? Number(sow.trays) : Math.floor(Number(sow.bottlesUsed) || 0) / 30,
        expectedPlants,
        dispatchablePlants,
        plantsSent,
        plantsNotSent: plantsNotSent(dispatchablePlants, plantsSent),
        laboursLadies: Math.floor(Number(sow.laboursLadies) || 0),
        laboursGents: Math.floor(Number(sow.laboursGents) || 0),
        secondaryPlants,
        secondaryShed: sends.map((row) => row.secondaryShed).find(Boolean) || "",
        acknowledged: sends.some((row) => row.acknowledged),
        stage: secondaryPlants > 0 ? "secondary" : plantsSent > 0 ? "sent" : "primary",
      });
    }
  }
  entries.sort((a, b) => new Date(b.sowDate) - new Date(a.sowDate) || String(a.size).localeCompare(String(b.size)));
  return { entries };
}
