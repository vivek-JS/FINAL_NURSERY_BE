/**
 * Dummy sowings on local Mongo (nursery_leftover_dummy). Not production.
 * One variety already has an Old row. A load leaves 400 plants. 300 go to Mix sowing.
 * The last 100 move to a later sowing the shed picks.
 */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import SowingEntry from "../models/sowingEntry.model.js";
import { mixSowingRemainder } from "../modules/sowingEntries/mixRemainder.service.js";
import { leftoverPreview, transferRemaining } from "../modules/sowingEntries/leftoverSowing.service.js";
import {
  getLeftoverSowing,
  postTransferRemaining,
} from "../modules/sowingEntries/leftoverSowing.controller.js";
import { leftoversOfLoaded, sowingsForDispatch } from "../services/sowDispatchBatches.service.js";

const uri = "mongodb://127.0.0.1:27017/nursery_leftover_dummy";

function resCapture() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test.before(async () => {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 4000 });
  await mongoose.connection.dropDatabase();
});

test.after(async () => {
  if (mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test("dummy leftover: load remainder, Mix sowing, then a chosen later sowing", async () => {
  const plantId = new mongoose.Types.ObjectId();
  const subtypeId = new mongoose.Types.ObjectId();
  const sourceBatchId = new mongoose.Types.ObjectId();
  const laterBatchId = new mongoose.Types.ObjectId();
  const oldBatchId = new mongoose.Types.ObjectId();

  const source = await SowingEntry.create({
    sourceBatchId,
    requestNumber: "SR-DUMMY",
    plantId,
    plantName: "Tomato",
    subtypeId,
    subtypeName: "Dummy",
    sowingDate: "01-10-2026",
    sowDay: "2026-10-01",
    plantReadyDate: "01-11-2026",
    plantsSowed: 5000,
    dispatchedPlants: 4600,
    remainingPlants: 400,
    noMortalityReserve: true,
    bufferPlants: 0,
    sowingBufferPct: 0,
  });
  const later = await SowingEntry.create({
    sourceBatchId: laterBatchId,
    requestNumber: "SR-LATER",
    plantId,
    plantName: "Tomato",
    subtypeId,
    subtypeName: "Dummy",
    sowingDate: "01-11-2026",
    sowDay: "2026-11-01",
    plantReadyDate: "20-12-2026",
    plantsSowed: 2000,
    remainingPlants: 2000,
    noMortalityReserve: true,
    bufferPlants: 0,
    sowingBufferPct: 0,
  });
  await SowingEntry.create({
    sourceBatchId: oldBatchId,
    requestNumber: "Old",
    plantId,
    plantName: "Tomato",
    subtypeId,
    subtypeName: "Dummy",
    sowingDate: "01-09-2026",
    sowDay: "2026-09-01",
    plantReadyDate: "01-09-2026",
    plantsSowed: 50,
    remainingPlants: 50,
    noMortalityReserve: true,
    bufferPlants: 0,
    oldBatch: true,
    isMixBatch: true,
    entryKind: "excess",
  });

  const afterLoad = await leftoversOfLoaded({ lines: [{ batchId: String(sourceBatchId) }] });
  assert.equal(afterLoad.length, 1);
  assert.equal(afterLoad[0].entryId, String(source._id));
  assert.equal(afterLoad[0].requestNumber, "SR-DUMMY");
  assert.equal(afterLoad[0].plantName, "Tomato");
  assert.equal(afterLoad[0].remaining, 400);

  const shed = resCapture();
  await getLeftoverSowing({ user: { role: "SHED" }, params: { id: String(source._id) } }, shed);
  assert.equal(shed.statusCode, 200);
  assert.equal(shed.body.remaining, 400);
  assert.deepEqual(
    shed.body.later.map((row) => row.requestNumber),
    ["SR-LATER"]
  );

  const outsider = resCapture();
  await getLeftoverSowing({ user: { role: "DRIVER" }, params: { id: String(source._id) } }, outsider);
  assert.equal(outsider.statusCode, 403);

  const mixed = await mixSowingRemainder(String(source._id), 300);
  assert.equal(mixed.plants, 300);
  assert.equal(mixed.created, false);
  assert.equal(mixed.sourceLeft, 100);

  const mixRows = await SowingEntry.find({ plantId, subtypeId, isMixBatch: true });
  assert.equal(mixRows.length, 1);
  assert.equal(mixRows[0].requestNumber, "Mix sowing");
  assert.equal(mixRows[0].plantsSowed, 350);
  const sourceAfterMix = await SowingEntry.findById(source._id);
  assert.equal(sourceAfterMix.plantsTransferredOut, 300);
  assert.equal(sourceAfterMix.plantsSowed, 5000);

  const stillThere = await leftoversOfLoaded({ lines: [{ batchId: String(sourceBatchId) }] });
  assert.equal(stillThere[0].remaining, 100);

  const picker = sowingsForDispatch(
    [
      {
        batchId: String(mixRows[0].sourceBatchId),
        requestNumber: mixRows[0].requestNumber,
        isMixBatch: true,
        availablePlants: 350,
        plantReadyDate: mixRows[0].plantReadyDate,
      },
      {
        batchId: "empty-mix",
        requestNumber: "Mix sowing",
        isMixBatch: true,
        availablePlants: 0,
        plantReadyDate: "01-09-2026",
      },
      {
        batchId: String(laterBatchId),
        requestNumber: "SR-LATER",
        availablePlants: 2000,
        plantReadyDate: "20-12-2026",
      },
    ],
    []
  );
  assert.deepEqual(
    picker.map((row) => row.requestNumber),
    ["Mix sowing", "SR-LATER"]
  );

  await assert.rejects(
    () => transferRemaining(String(source._id), 100, null, String(mixRows[0]._id)),
    /later sowing/
  );

  const moved = await postTransferRemaining(
    {
      user: { role: "SHED_OPS", _id: new mongoose.Types.ObjectId() },
      params: { id: String(source._id) },
      body: { plants: 100, targetEntryId: String(later._id) },
    },
    resCapture()
  );
  assert.equal(moved.statusCode, 200);
  assert.match(moved.body.message, /SR-LATER/);

  const sourceAfter = await SowingEntry.findById(source._id);
  const laterAfter = await SowingEntry.findById(later._id);
  assert.equal(sourceAfter.plantsSowed, 4900);
  assert.equal(laterAfter.plantsSowed, 2100);
  assert.equal(laterAfter.plantsTransferredIn, 100);
  assert.equal(laterAfter.transferLog.at(-1).otherRequestNumber, "SR-DUMMY");
});

test("a variety with no Old row gets one Mix sowing, and the next add uses that row", async () => {
  const plantId = new mongoose.Types.ObjectId();
  const subtypeId = new mongoose.Types.ObjectId();
  const source = await SowingEntry.create({
    sourceBatchId: new mongoose.Types.ObjectId(),
    requestNumber: "SR-NEW",
    plantId,
    plantName: "Chilli",
    subtypeId,
    subtypeName: "Dummy",
    sowingDate: "01-10-2026",
    sowDay: "2026-10-01",
    plantReadyDate: "01-11-2026",
    plantsSowed: 800,
    remainingPlants: 800,
    noMortalityReserve: true,
    bufferPlants: 0,
  });

  const first = await mixSowingRemainder(String(source._id), 200);
  assert.equal(first.created, true);
  const second = await mixSowingRemainder(String(source._id), 100);
  assert.equal(second.created, false);
  assert.equal(second.mixEntryId, first.mixEntryId);

  const rows = await SowingEntry.find({ plantId, isMixBatch: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requestNumber, "Mix sowing");
  assert.equal(rows[0].plantsSowed, 300);

  const preview = await leftoverPreview(String(source._id));
  assert.equal(preview.later.length, 0);
  assert.equal(preview.remaining, 500);
});
