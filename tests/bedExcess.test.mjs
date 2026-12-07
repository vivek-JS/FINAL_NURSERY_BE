import test from "node:test";
import assert from "node:assert/strict";
import { bedExcess, excessFieldsForBatch } from "../utility/sowingBatchExcessStamp.js";
import {
  availableCardGroups,
  coverNegativeExcess,
  pairPandurangRows,
  coverOpenOrders,
  dispatchExcessAdjustments,
  excessWindowForPlant,
} from "../utility/bedExcessSplit.js";
import { boardExcessForVariety } from "../utility/capacityBoardExcess.js";

const rows = [
  [1000, 800, 0, 0, 0, 200],
  [1000, 800, 200, 0, 0, 200],
  [1000, 800, 0, 200, 0, 400],
  [1000, 800, 100, 100, 0, 300],
  [1000, 800, 0, 100, 100, 200],
  [1000, 800, 200, 100, 100, 200],
  [1000, 800, 800, 0, 0, 200],
  [1000, 800, 0, 800, 0, 1000],
  [1000, 800, 0, 0, 200, 0],
  [1000, 0, 0, 0, 0, 1000],
];

test("bed excess matches the ten ready, cover, and out cases", () => {
  for (const [expectedReady, covered, fromCoveredStock, fromOther, otherOut, expected] of rows) {
    assert.equal(
      bedExcess({
        expectedReady,
        covered,
        coveredOutFromCoveredStock: fromCoveredStock,
        coveredOutFromOtherStock: fromOther,
        otherOrderOutFromThisBed: otherOut,
      }),
      expected
    );
  }
});

test("dispatch terms default to zero so a covered bed with no out is unchanged", () => {
  const fields = excessFieldsForBatch(
    { plantsSowed: 1000, orderCoveredPlants: 800, noMortalityReserve: true },
    0
  );
  assert.equal(fields.signedExcess, 200);
  assert.equal(fields.shownExcess, 200);
});

test("other-order out can take excess below zero", () => {
  const fields = excessFieldsForBatch(
    {
      plantsSowed: 1000,
      orderCoveredPlants: 800,
      noMortalityReserve: true,
      otherOrderOutFromThisBed: 400,
    },
    0
  );
  assert.equal(fields.signedExcess, -200);
  assert.equal(fields.shownExcess, 0);
});

test("own-bed dispatch of a covered order does not change excess", () => {
  const adjust = dispatchExcessAdjustments([
    {
      sourceBatchId: "a",
      orderCovers: [{ orderId: "o", plants: 800 }],
      dispatchedOrders: [{ orderId: "o", plants: 200 }],
    },
  ]);
  const row = adjust.get("a");
  assert.equal(row.coveredOutFromCoveredStock, 200);
  assert.equal(row.coveredOutFromOtherStock, 0);
  assert.equal(row.otherOrderOutFromThisBed, 0);
});

test("a covered order that leaves from another bed raises the cover bed and lowers the source", () => {
  const adjust = dispatchExcessAdjustments([
    { sourceBatchId: "a", orderCovers: [{ orderId: "o", plants: 800 }] },
    { sourceBatchId: "b", dispatchedOrders: [{ orderId: "o", plants: 200 }] },
  ]);
  assert.equal(adjust.get("a").coveredOutFromOtherStock, 200);
  assert.equal(adjust.get("a").otherOrderOutFromThisBed, 0);
  assert.equal(adjust.get("b").otherOrderOutFromThisBed, 200);
  assert.equal(adjust.get("b").coveredOutFromCoveredStock, 0);
});

test("a non-covered out lowers only the source bed", () => {
  const adjust = dispatchExcessAdjustments([
    { sourceBatchId: "a", dispatchedOrders: [{ orderId: "o", plants: 100 }] },
  ]);
  assert.equal(adjust.get("a").otherOrderOutFromThisBed, 100);
  assert.equal(adjust.get("a").coveredOutFromOtherStock, 0);
});

test("split dispatch counts own cover first and the rest as from another bed", () => {
  const adjust = dispatchExcessAdjustments([
    {
      sourceBatchId: "a",
      orderCovers: [{ orderId: "o", plants: 800 }],
      dispatchedOrders: [{ orderId: "o", plants: 200 }],
    },
    { sourceBatchId: "b", dispatchedOrders: [{ orderId: "o", plants: 100 }] },
  ]);
  assert.equal(adjust.get("a").coveredOutFromCoveredStock, 200);
  assert.equal(adjust.get("a").coveredOutFromOtherStock, 100);
  assert.equal(adjust.get("a").otherOrderOutFromThisBed, 0);
  assert.equal(adjust.get("b").otherOrderOutFromThisBed, 100);
});

test("two dispatches of the same uncovered order add together", () => {
  const adjust = dispatchExcessAdjustments([
    {
      sourceBatchId: "a",
      dispatchedOrders: [
        { orderId: "o", plants: 40 },
        { orderId: "o", plants: 60 },
      ],
    },
  ]);
  assert.equal(adjust.get("a").otherOrderOutFromThisBed, 100);
});

test("an empty cover list falls back to the order cover source for that batch", () => {
  const adjust = dispatchExcessAdjustments(
    [{ sourceBatchId: "a", linkedOrderIds: ["o"], dispatchedOrders: [] }],
    [{ _id: "o", sowingCoverSources: [{ batchId: "a", plants: 800 }] }]
  );
  const other = dispatchExcessAdjustments([
    { sourceBatchId: "a", linkedOrderIds: ["o"] },
    { sourceBatchId: "b", dispatchedOrders: [{ orderId: "o", plants: 200 }] },
  ], [{ _id: "o", sowingCoverSources: [{ batchId: "a", plants: 800 }] }]);
  assert.equal(adjust.get("a"), undefined);
  assert.equal(other.get("a").coveredOutFromOtherStock, 200);
});

function excessByReady(rows) {
  return new Map(rows.map((row) => [row.readyYmd, row.excess]));
}

test("a 5 Dec short is covered from 2 Dec through 15 Dec, nearest date first", () => {
  const covered = coverNegativeExcess([
    { id: "dec1", readyYmd: "2026-12-01", excess: 999 },
    { id: "dec2", readyYmd: "2026-12-02", excess: 40 },
    { id: "dec4", readyYmd: "2026-12-04", excess: 80 },
    { id: "dec5", readyYmd: "2026-12-05", excess: -100 },
    { id: "dec6", readyYmd: "2026-12-06", excess: 50 },
    { id: "dec15", readyYmd: "2026-12-15", excess: 40 },
    { id: "dec16", readyYmd: "2026-12-16", excess: 999 },
  ]);
  const byDay = excessByReady(covered);
  assert.equal(byDay.get("2026-12-05"), 0);
  assert.equal(byDay.get("2026-12-04"), 0);
  assert.equal(byDay.get("2026-12-06"), 30);
  assert.equal(byDay.get("2026-12-02"), 40);
  assert.equal(byDay.get("2026-12-15"), 40);
  assert.equal(byDay.get("2026-12-01"), 999);
  assert.equal(byDay.get("2026-12-16"), 999);
});

test("a donor is not taken below zero and a leftover minus stays", () => {
  const covered = coverNegativeExcess([
    { id: "dec4", readyYmd: "2026-12-04", excess: 100 },
    { id: "dec5", readyYmd: "2026-12-05", excess: -500 },
    { id: "dec1", readyYmd: "2026-12-01", excess: 999 },
  ]);
  const byDay = excessByReady(covered);
  assert.equal(byDay.get("2026-12-04"), 0);
  assert.equal(byDay.get("2026-12-05"), -400);
  assert.equal(byDay.get("2026-12-01"), 999);
});

test("an uncovered waiting order takes the nearest sowing in the delivery window", () => {
  const { rows: covered, placedBySlot } = coverOpenOrders(
    [
      { id: "dec1", readyYmd: "2026-12-01", excess: 500, slotId: "old" },
      { id: "dec4", readyYmd: "2026-12-04", excess: 200, slotId: "near" },
      { id: "dec10", readyYmd: "2026-12-10", excess: 200, slotId: "later" },
    ],
    [{ id: "5010", readyYmd: "2026-12-05", plants: 300, slotId: "delivery" }]
  );
  const byDay = excessByReady(covered);
  assert.equal(byDay.get("2026-12-04"), 0);
  assert.equal(byDay.get("2026-12-10"), 100);
  assert.equal(byDay.get("2026-12-01"), 500);
  assert.equal(placedBySlot.get("delivery"), 300);
});

test("the part of an uncovered order the window cannot hold stays on the nearest sowing", () => {
  const { rows: covered } = coverOpenOrders(
    [
      { id: "dec1", readyYmd: "2026-12-01", excess: 500 },
      { id: "dec4", readyYmd: "2026-12-04", excess: 100 },
    ],
    [{ id: "5011", readyYmd: "2026-12-05", plants: 300, slotId: "delivery" }]
  );
  const byDay = excessByReady(covered);
  assert.equal(byDay.get("2026-12-04"), -200);
  assert.equal(byDay.get("2026-12-01"), 500);
});

test("papaya delivery on 10 Dec is covered from 5 Dec through 25 Dec", () => {
  assert.deepEqual(excessWindowForPlant("Papaya"), { daysBefore: 5, daysAfter: 15 });
  const { rows: covered } = coverOpenOrders(
    [
      { id: "dec4", readyYmd: "2026-12-04", excess: 100 },
      { id: "dec5", readyYmd: "2026-12-05", excess: 40 },
      { id: "dec25", readyYmd: "2026-12-25", excess: 80 },
      { id: "dec26", readyYmd: "2026-12-26", excess: 100 },
    ],
    [{ id: "order", readyYmd: "2026-12-10", plants: 100, slotId: "delivery" }],
    excessWindowForPlant("Papaya")
  );
  const byDay = excessByReady(covered);
  assert.equal(byDay.get("2026-12-05"), 0);
  assert.equal(byDay.get("2026-12-25"), 20);
  assert.equal(byDay.get("2026-12-04"), 100);
  assert.equal(byDay.get("2026-12-26"), 100);
});

test("Pandurang and GH 15 share one card labeled Pandurang + GH15", () => {
  const groups = availableCardGroups([
    { _id: "gh", name: "GH 15", plantReadyDays: 45 },
    { _id: "pan", name: "Pandurang", plantReadyDays: 45 },
    { _id: "tw", name: "Taiwan", plantReadyDays: 40 },
  ]);
  assert.deepEqual(
    groups.map((group) => group.subtypeName),
    ["Pandurang + GH15", "Taiwan"]
  );
  assert.deepEqual(
    groups[0].members.map((row) => row.name),
    ["Pandurang", "GH 15"]
  );
});

test("Taiwan and GH Taiwan share one card", () => {
  const groups = availableCardGroups([
    { _id: "ght", name: "GH Taiwan", plantReadyDays: 0 },
    { _id: "tw", name: "Taiwan", plantReadyDays: 40 },
    { _id: "pan", name: "Pandurang", plantReadyDays: 45 },
  ]);
  assert.deepEqual(
    groups.map((group) => group.subtypeName),
    ["Taiwan + GH Taiwan", "Pandurang"]
  );
  const rows = pairPandurangRows([
    { plantId: "papaya", subtypeId: "ght", subtypeName: "GH Taiwan", orders: [{ orderId: "g" }] },
    { plantId: "papaya", subtypeId: "tw", subtypeName: "Taiwan", orders: [{ orderId: "t" }] },
  ]);
  assert.equal(rows[0].subtypeName, "Taiwan + GH Taiwan");
  assert.deepEqual(rows[0].subtypeIds, ["tw", "ght"]);
});

test("Excess rows for Pandurang and GH 15 become one line", () => {
  const rows = pairPandurangRows([
    { plantId: "papaya", subtypeId: "gh", subtypeName: "GH15", orders: [{ orderId: "g", plants: 10 }] },
    { plantId: "papaya", subtypeId: "pan", subtypeName: "Pandurang", orders: [{ orderId: "p", plants: 20 }] },
    { plantId: "papaya", subtypeId: "tw", subtypeName: "Taiwan", orders: [] },
  ]);
  assert.deepEqual(
    rows.map((row) => row.subtypeName),
    ["Pandurang + GH15", "Taiwan"]
  );
  assert.deepEqual(rows[0].subtypeIds, ["pan", "gh"]);
  assert.equal(rows[0].orders.length, 2);
});

test("board excess uses the dispatch source, then the ready window", () => {
  const todayYmd = "2026-12-03";
  const include = () => true;
  const adjust = new Map([
    ["ready", { coveredOutFromOtherStock: 0, otherOrderOutFromThisBed: 200 }],
  ]);
  const { excessBySlot, byFutureReady, placedBySlot } = boardExcessForVariety(
    [
      {
        slotId: "now",
        sowingBatches: [
          {
            batchId: "ready",
            plantsSowed: 1000,
            orderCoveredPlants: 0,
            noMortalityReserve: true,
            plantReadyDate: "03-12-2026",
          },
        ],
      },
      {
        slotId: "later",
        sowingBatches: [
          {
            batchId: "dec9",
            plantsSowed: 500,
            orderCoveredPlants: 0,
            noMortalityReserve: true,
            plantReadyDate: "09-12-2026",
          },
        ],
      },
    ],
    0,
    include,
    todayYmd,
    adjust,
    [{ id: "5010", readyYmd: "2026-12-05", plants: 300, slotId: "gap" }]
  );
  // 1000 - 200 out = 800 on 3 Dec, which is one day nearer to 5 Dec than 9 Dec.
  assert.equal(excessBySlot.get("now"), 500);
  assert.equal(byFutureReady.get("2026-12-09"), 500);
  assert.equal(placedBySlot.get("gap"), 300);
});
