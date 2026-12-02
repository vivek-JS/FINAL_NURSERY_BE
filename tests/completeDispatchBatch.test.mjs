import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveCompleteDispatchBatch,
  dispatchDetailForOrder,
} from "../services/completeDispatchBatch.service.js";

const oid = "6773f61461f4388d1bb59b7b";

test("dispatchDetailForOrder finds row by orderId", () => {
  const dispatch = {
    orderDispatchDetails: [
      { orderId: oid, shedLoadedBatches: [{ batchNumber: "B-1" }] },
    ],
  };
  const row = dispatchDetailForOrder(dispatch, oid);
  assert.equal(row?.shedLoadedBatches?.[0]?.batchNumber, "B-1");
});

test("single shedLoadedBatches forces vehicle snapshot (ignores client)", () => {
  const dispatch = {
    orderDispatchDetails: [
      {
        orderId: oid,
        shedLoadedBatches: [
          {
            batchNumber: "APP-99",
            pollyhouse: "PH-2",
            batchId: "507f1f77bcf86cd799439011",
            plants: 500,
          },
        ],
      },
    ],
  };
  const snap = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    clientPayload: { batchNumber: "WRONG", batchSource: "manual" },
  });
  assert.equal(snap.batchNumber, "APP-99");
  assert.equal(snap.pollyhouse, "PH-2");
  assert.equal(snap.source, "vehicle_load");
});

test("instant pickup uses pickupDetails when shed load is empty", () => {
  const dispatch = {
    isInstantPickup: true,
    plantsDetails: [
      {
        pickupDetails: [
          {
            batchNumber: "SB-19",
            batchId: "507f1f77bcf86cd799439011",
            pollyhouseMatched: "PH-1",
            secondaryInwardId: "507f1f77bcf86cd799439012",
            quantity: 9000,
          },
        ],
      },
    ],
    orderDispatchDetails: [{ orderId: oid, shedLoadedBatches: [] }],
  };
  const snap = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    clientPayload: {},
  });
  assert.equal(snap.batchNumber, "SB-19");
  assert.equal(snap.pollyhouse, "PH-1");
  assert.equal(snap.source, "vehicle_load");
  assert.equal(snap.secondaryInwardId, "507f1f77bcf86cd799439012");
});

test("office dispatch uses the batch selected on pickupDetails", () => {
  const dispatch = {
    isInstantPickup: false,
    plantsDetails: [
      {
        plantId: "68fdf6d45832d541b274acfa",
        subTypeId: "6944c7e75845df7093731ba2",
        pickupDetails: [
          {
            batchNumber: "RB 1811",
            pollyhouseMatched: "Sinhagad",
            quantity: 1500,
          },
        ],
      },
    ],
    orderDispatchDetails: [{ orderId: oid, shedLoadedBatches: [] }],
  };
  const snap = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    order: {
      plantName: "68fdf6d45832d541b274acfa",
      plantSubtype: "6944c7e75845df7093731ba2",
    },
    clientPayload: {},
  });
  assert.equal(snap.batchNumber, "RB 1811");
  assert.equal(snap.pollyhouse, "Sinhagad");
  assert.equal(snap.source, "vehicle_load");
});

test("instant pickup prefers a shed-loaded batch over pickupDetails", () => {
  const dispatch = {
    isInstantPickup: true,
    plantsDetails: [
      {
        pickupDetails: [{ batchNumber: "PICK-1", pollyhouseMatched: "PH-9" }],
      },
    ],
    orderDispatchDetails: [
      {
        orderId: oid,
        shedLoadedBatches: [{ batchNumber: "APP-99", pollyhouse: "PH-2" }],
      },
    ],
  };
  const snap = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    clientPayload: { batchNumber: "PICK-1" },
  });
  assert.equal(snap.batchNumber, "APP-99");
  assert.equal(snap.source, "vehicle_load");
});

test("no vehicle load requires batchNumber", () => {
  const dispatch = { orderDispatchDetails: [{ orderId: oid, shedLoadedBatches: [] }] };
  assert.throws(
    () =>
      resolveCompleteDispatchBatch({
        dispatch,
        orderId: oid,
        clientPayload: {},
      }),
    /Batch number is required/
  );
});

test("banana requires existing batch when no vehicle load", () => {
  const dispatch = { orderDispatchDetails: [{ orderId: oid, shedLoadedBatches: [] }] };
  assert.throws(
    () =>
      resolveCompleteDispatchBatch({
        dispatch,
        orderId: oid,
        order: { plantName: { name: "Banana" } },
        clientPayload: {},
      }),
    /banana/i
  );
  assert.throws(
    () =>
      resolveCompleteDispatchBatch({
        dispatch,
        orderId: oid,
        order: { plantName: { name: "Banana" } },
        clientPayload: { batchNumber: "LOT-X", batchSource: "manual" },
      }),
    /existing lagwad/
  );
  const fromStock = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    order: { plantName: { name: "Banana" } },
    clientPayload: {
      batchNumber: "SB-19",
      batchSource: "shed_stock",
      batchId: "507f1f77bcf86cd799439011",
    },
  });
  assert.equal(fromStock.batchNumber, "SB-19");
  assert.equal(fromStock.source, "shed_stock");
});

test("non-banana may complete without batch or with a typed lot", () => {
  const dispatch = { orderDispatchDetails: [{ orderId: oid, shedLoadedBatches: [] }] };
  const empty = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    order: { plantName: { name: "Papaya" } },
    clientPayload: {},
  });
  assert.equal(empty.batchNumber, "");
  assert.equal(empty.source, "manual");

  const typed = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    order: { plantName: { name: "Papaya" } },
    clientPayload: { batchNumber: "LOT-X", batchSource: "manual" },
  });
  assert.equal(typed.batchNumber, "LOT-X");
  assert.equal(typed.source, "manual");
});

test("requiresPollyhouse when client flag set", () => {
  const dispatch = { orderDispatchDetails: [{ orderId: oid }] };
  assert.throws(
    () =>
      resolveCompleteDispatchBatch({
        dispatch,
        orderId: oid,
        clientPayload: {
          batchNumber: "B-1",
          requiresPollyhouse: true,
          pollyhouse: "",
        },
      }),
    /Shed selection is required/
  );
});

test("multiple vehicle loads must match client selection", () => {
  const dispatch = {
    orderDispatchDetails: [
      {
        orderId: oid,
        shedLoadedBatches: [
          { batchNumber: "A", pollyhouse: "S1", plants: 100 },
          { batchNumber: "B", pollyhouse: "S2", plants: 200 },
        ],
      },
    ],
  };
  assert.throws(
    () =>
      resolveCompleteDispatchBatch({
        dispatch,
        orderId: oid,
        clientPayload: { batchNumber: "Z" },
      }),
    /Select a batch that was loaded from the shed app/
  );
  const snap = resolveCompleteDispatchBatch({
    dispatch,
    orderId: oid,
    clientPayload: { batchNumber: "B", pollyhouse: "S2" },
  });
  assert.equal(snap.batchNumber, "B");
  assert.equal(snap.source, "vehicle_load");
});
