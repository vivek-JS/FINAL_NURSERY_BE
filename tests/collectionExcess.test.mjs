import test from "node:test";
import assert from "node:assert/strict";
import { bookableExcess, collectionExcessRows, isHandReadyStockName, releasedPlantsForEntry } from "../modules/sowingEntries/collectionExcess.js";
import { daysThroughNextMonthEnd } from "../utility/excessCoverWindow.js";

const docs = [
  {
    _id: "near",
    requestNumber: "SR-NEAR",
    plantReadyDate: "13-11-2026",
    sowDay: "2026-10-26",
    plantsSowed: 1000,
    orderCoveredPlants: 600,
    noMortalityReserve: true,
    excessPlants: 400,
  },
  {
    _id: "far",
    requestNumber: "SR-FAR",
    plantReadyDate: "01-12-2026",
    plantsSowed: 900,
    noMortalityReserve: true,
    excessPlants: 900,
  },
  {
    _id: "zero",
    requestNumber: "SR-ZERO",
    plantReadyDate: "13-11-2026",
    plantsSowed: 250,
    orderCoveredPlants: 250,
    noMortalityReserve: true,
    excessPlants: 0,
    sourceBatchId: "batch-a",
  },
];

test("GH ready plants keep the flags that separate them from a sowing", () => {
  const data = collectionExcessRows(
    [
      {
        _id: "gh-ready",
        requestNumber: "SR-GH",
        subtypeName: "GH15",
        batchNumber: "GH_2611",
        readyPlants: true,
        readyPlantsReceived: true,
        plantReadyDate: "13-11-2026",
        plantsSowed: 100,
        noMortalityReserve: true,
        excessPlants: 1,
      },
    ],
    { deliveryDate: "2026-11-13", windowDays: 3, pastWindowDays: 12 }
  );
  assert.equal(data.entries[0].readyPlants, true);
  assert.equal(data.entries[0].readyPlantsReceived, true);
  assert.equal(data.entries[0].batchNumber, "GH_2611");
  assert.equal(data.entries[0].subtypeName, "GH15");
});

test("a 10 Dec delivery reaches the last day of January", () => {
  assert.equal(daysThroughNextMonthEnd("2026-12-10"), 52);
});

test("nursery supply does not treat the unreceived plan as free excess", () => {
  const doc = {
    _id: "gh-pandurang",
    nurseryCode: "GH",
    readyPlantsReceived: true,
    plantsSowed: 20040,
    plantsReceived: 8000,
    orderCoveredPlants: 12000,
    excessPlants: 20040,
    plantReadyDate: "16-12-2026",
  };
  assert.equal(bookableExcess(doc), 0);
});

test("pending nursery receive stays bookable from the planned sowing", () => {
  const doc = {
    _id: "an-w46",
    nurseryCode: "AN",
    shedName: "Pending receive",
    readyPlantsReceived: false,
    plantsSowed: 7000,
    plantsReceived: 0,
    orderCoveredPlants: 0,
    noMortalityReserve: true,
    excessPlants: 0,
    plantReadyDate: "30-12-2026",
  };
  assert.equal(bookableExcess(doc), 7000);
});

test("a stale excess stamp is ignored; sowing-entries excess is used", () => {
  const doc = {
    _id: "sr-stale",
    requestNumber: "SR202611270004",
    plantReadyDate: "07-01-2027",
    plantsSowed: 10800,
    orderCoveredPlants: 5800,
    sowingBufferPct: 15,
    bufferPlants: 1620,
    excessPlants: 524,
  };
  assert.equal(bookableExcess(doc), 3380);
});

test("a January sowing with a stored zero still shows its leftover plants", () => {
  const doc = {
    _id: "jan-taiwan",
    requestNumber: "SR-JAN",
    plantReadyDate: "21-01-2027",
    plantsSowed: 36480,
    orderCoveredPlants: 7327,
    bufferPlants: 5472,
    sowingBufferPct: 15,
    excessPlants: 0,
  };
  assert.equal(bookableExcess(doc), 23681);
  const data = collectionExcessRows([doc], {
    deliveryDate: "2026-12-10",
    windowDays: 52,
    pastWindowDays: 40,
  });
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].freePlants, 23681);
  assert.equal(data.totalFree, 23681);
});

test("only ready days inside the delivery window are free", () => {
  const data = collectionExcessRows(docs, {
    deliveryDate: "2026-11-13",
    windowDays: 3,
    pastWindowDays: 12,
  });
  assert.equal(data.totalFree, 400);
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].requestNumber, "SR-NEAR");
  assert.equal(data.entries[0].offsetDays, 0);
});

const handReadyDocs = [
  {
    _id: "ready-stock",
    requestNumber: "SR-READY",
    sowingName: "Ready",
    plantReadyDate: "19-11-2026",
    plantsSowed: 79125,
    noMortalityReserve: true,
    excessPlants: 1,
  },
  {
    _id: "pingat-old",
    requestNumber: "SR-PINGAT",
    sowingName: "Pingat Ready",
    plantReadyDate: "19-11-2026",
    plantsSowed: 4000,
    noMortalityReserve: true,
    excessPlants: 1,
  },
  {
    _id: "sowing-old",
    requestNumber: "SR-OLD",
    sowingName: "07 Nov",
    plantReadyDate: "19-11-2026",
    plantsSowed: 900,
    noMortalityReserve: true,
    excessPlants: 1,
  },
  {
    _id: "pingat-future",
    requestNumber: "SR-LATER",
    sowingName: "Ready pingat",
    plantReadyDate: "20-12-2026",
    plantsSowed: 500,
    noMortalityReserve: true,
    excessPlants: 1,
  },
  {
    _id: "pingat-sowday",
    requestNumber: "",
    sowingName: "Ready pingat",
    sowDay: "2026-12-01",
    plantsSowed: 2000,
    noMortalityReserve: true,
    excessPlants: 1,
  },
];

test("a dated Ready name is still hand stock", () => {
  assert.equal(isHandReadyStockName("Ready"), true);
  assert.equal(isHandReadyStockName("Ready - 01/12"), true);
  assert.equal(isHandReadyStockName("Ready - 03/12"), true);
  assert.equal(isHandReadyStockName("Fresh"), false);
});

test("Ready and Ready pingat stay in the list when delivery is today or within a week", () => {
  const today = collectionExcessRows(handReadyDocs, {
    deliveryDate: "2026-12-04",
    windowDays: 15,
    pastWindowDays: 12,
    today: "2026-12-04",
  });
  assert.deepEqual(
    today.entries.map((row) => row.entryId),
    ["pingat-sowday", "ready-stock", "pingat-old"]
  );
  assert.equal(today.entries.find((row) => row.entryId === "ready-stock").offsetDays, -15);

  const nextWeek = collectionExcessRows(handReadyDocs, {
    deliveryDate: "2026-12-11",
    windowDays: 15,
    pastWindowDays: 12,
    today: "2026-12-04",
  });
  assert.ok(nextWeek.entries.some((row) => row.sowingName === "Ready"));
  assert.ok(nextWeek.entries.some((row) => row.entryId === "pingat-old"));

  const later = collectionExcessRows(handReadyDocs, {
    deliveryDate: "2026-12-12",
    windowDays: 15,
    pastWindowDays: 12,
    today: "2026-12-04",
  });
  assert.equal(later.entries.some((row) => row.sowingName === "Ready"), false);
  assert.equal(later.entries.some((row) => row.entryId === "pingat-old"), false);
});

test("show all sowings keeps a ready day outside the cover window", () => {
  const docs = [
    {
      _id: "near-cover",
      requestNumber: "SR-NEAR",
      plantReadyDate: "04-01-2027",
      plantsSowed: 1000,
      noMortalityReserve: true,
    },
    {
      _id: "far-cover",
      requestNumber: "SR-FAR",
      plantReadyDate: "26-12-2026",
      plantsSowed: 800,
      noMortalityReserve: true,
    },
  ];
  const near = collectionExcessRows(docs, {
    deliveryDate: "2027-01-07",
    windowDays: 15,
    pastWindowDays: 3,
  });
  assert.deepEqual(
    near.entries.map((row) => row.requestNumber),
    ["SR-NEAR"]
  );
  const all = collectionExcessRows(docs, {
    deliveryDate: "2027-01-07",
    windowDays: 15,
    pastWindowDays: 3,
    allSowings: true,
  });
  assert.equal(all.entries.length, 2);
  assert.equal(all.totalFree, 1800);
});

test("released cover on this order is free again", () => {
  const released = releasedPlantsForEntry(
    { sourceBatchId: "batch-a", requestNumber: "SR-ZERO" },
    [{ batchId: "batch-a", requestNumber: "SR-ZERO", plants: 250 }]
  );
  assert.equal(released, 250);
  const data = collectionExcessRows(docs, {
    deliveryDate: "2026-11-13",
    windowDays: 3,
    pastWindowDays: 12,
    releasedById: new Map([["zero", released]]),
  });
  const zero = data.entries.find((row) => row.entryId === "zero");
  assert.equal(zero.freePlants, 250);
  assert.equal(data.totalFree, 650);
});
