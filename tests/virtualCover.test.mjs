import test from "node:test";
import assert from "node:assert/strict";
import {
  allocateVirtualCover,
  applyVirtualOut,
  excessDisplayCards,
  excessDisplayCardsAfterVirtual,
  remainingCards,
} from "../utility/virtualCover.js";

test("Fresh is deducted first even when order is covered from another sowing", () => {
  const sowings = [
    { entryId: "e1", batchId: "b1", requestNumber: "SR-17Nov", sowingDate: "2026-10-30", plantReadyDate: "2026-11-17", remaining: 40360 },
    { entryId: "e2", batchId: "b2", requestNumber: "SR-Fresh", sowingDate: "2026-11-01", plantReadyDate: "2026-11-19", sowingName: "Fresh", remaining: 6703 },
    { entryId: "e3", batchId: "b3", requestNumber: "SR-21Nov", sowingDate: "2026-11-03", plantReadyDate: "2026-11-21", remaining: 36369 },
    { entryId: "e4", batchId: "b4", requestNumber: "SR-25Nov", sowingDate: "2026-11-07", plantReadyDate: "2026-11-25", remaining: 45128 },
  ];
  const dispatched = [
    { orderId: "o4691", orderNumber: 4691, deliveryDate: "2026-11-24", plants: 11000, covers: [{ batchId: "b4", requestNumber: "SR-25Nov", plants: 14000 }] },
  ];
  const openOrders = [
    { orderId: "o3664", orderNumber: 3664, deliveryDate: "2026-11-25", plants: 12000, covers: [{ requestNumber: "SR-OLD-1", plants: 12000 }] },
    { orderId: "o4233", orderNumber: 4233, deliveryDate: "2026-11-25", plants: 10000, covers: [{ requestNumber: "SR-OLD-1", plants: 10000 }] },
    { orderId: "o4292", orderNumber: 4292, deliveryDate: "2026-11-25", plants: 7000, covers: [{ requestNumber: "SR-OLD-2", plants: 9000 }] },
    { orderId: "o4928", orderNumber: 4928, deliveryDate: "2026-11-26", plants: 20000, covers: [{ batchId: "b4", requestNumber: "SR-25Nov", plants: 20000 }] },
    { orderId: "o4839", orderNumber: 4839, deliveryDate: "2026-11-28", plants: 8000, covers: [{ batchId: "b1", requestNumber: "SR-17Nov", plants: 8000 }] },
  ];

  // Before dispatch: #4691 is in openOrders (11,000) -> Can Book = 60,560
  const before = allocateVirtualCover([...openOrders, ...dispatched], sowings);
  assert.equal(before.left, 60560);

  // After dispatch: #4691 moves to Virtual Out -> Can Book stays 60,560
  const afterOut = applyVirtualOut(dispatched, sowings);
  assert.equal(afterOut.totalOut, 11000);
  const freshAfterOut = afterOut.sowings.find((s) => s.requestNumber === "SR-Fresh");
  const nov25AfterOut = afterOut.sowings.find((s) => s.requestNumber === "SR-25Nov");
  assert.equal(freshAfterOut.virtualOut, 6703);
  assert.equal(freshAfterOut.virtualRemaining, 0);
  assert.equal(nov25AfterOut.virtualOut, 4297);
  assert.equal(nov25AfterOut.virtualRemaining, 40831);

  const after = allocateVirtualCover(openOrders, afterOut.sowings);
  assert.equal(after.left, 60560);
  const byReq = Object.fromEntries(after.perSowing.map((s) => [s.requestNumber, s]));
  assert.equal(byReq["SR-Fresh"].virtualExcess, 0);
  assert.equal(byReq["SR-17Nov"].virtualExcess, 3360);
  assert.equal(byReq["SR-21Nov"].virtualExcess, 36369);
  assert.equal(byReq["SR-25Nov"].virtualExcess, 20831);
});

test("A stock-plan sowing takes every virtual out and older sowings stay", () => {
  const sowings = [
    { requestNumber: "SR-Aug", sowingDate: "2026-08-18", plantReadyDate: "2026-09-27", remaining: 12988 },
    { requestNumber: "SR-3Nov", sowingDate: "2026-11-03", plantReadyDate: "2026-12-13", remaining: 48756, stockPlan: true },
    { requestNumber: "SR-10Nov", sowingDate: "2026-11-10", plantReadyDate: "2026-12-20", remaining: 26137 },
  ];
  const dispatched = [
    { orderId: "o1", orderNumber: 3986, deliveryDate: "2026-11-25", plants: 13280, covers: [{ requestNumber: "SR-Aug", plants: 13280 }] },
  ];
  const after = applyVirtualOut(dispatched, sowings);
  const byReq = Object.fromEntries(after.sowings.map((row) => [row.requestNumber, row]));
  assert.equal(byReq["SR-3Nov"].virtualOut, 13280);
  assert.equal(byReq["SR-3Nov"].virtualRemaining, 35476);
  assert.equal(byReq["SR-Aug"].virtualOut, 0);
  assert.equal(byReq["SR-10Nov"].virtualOut, 0);
  assert.equal(after.totalOut, 13280);
});

test("Physical out shifts virtual out onto that sowing even when a stock-plan sowing would take it", () => {
  const sowings = [
    {
      requestNumber: "SR-Plan",
      sowingDate: "2026-11-03",
      plantReadyDate: "2026-12-13",
      remaining: 48756,
      stockPlan: true,
    },
    {
      requestNumber: "SR-Old",
      sowingDate: "2026-11-24",
      plantReadyDate: "2026-11-24",
      sowingName: "Old/June",
      remaining: 10140,
      dispatchedOrders: [{ orderId: "o2500", plants: 2500 }],
    },
  ];
  const dispatched = [
    { orderId: "o2500", orderNumber: 2500, deliveryDate: "2026-11-27", plants: 2500, covers: [{ requestNumber: "SR-Plan", plants: 2500 }] },
  ];
  const after = applyVirtualOut(dispatched, sowings);
  const byReq = Object.fromEntries(after.sowings.map((row) => [row.requestNumber, row]));
  assert.equal(byReq["SR-Old"].virtualOut, 2500);
  assert.equal(byReq["SR-Old"].virtualRemaining, 7640);
  assert.equal(byReq["SR-Plan"].virtualOut, 0);
});

test("A physical sowing keeps the virtual out even when a Fresh sowing is ready", () => {
  const sowings = [
    {
      requestNumber: "SR-Fresh",
      batchId: "b-fresh",
      sowingDate: "2026-11-01",
      plantReadyDate: "2026-11-20",
      sowingName: "Fresh",
      remaining: 10000,
    },
    {
      requestNumber: "SR-Old",
      batchId: "b-old",
      sowingDate: "2026-11-24",
      plantReadyDate: "2026-11-24",
      sowingName: "Old/June",
      remaining: 10140,
      dispatchedOrders: [{ orderId: "o2500", plants: 2500 }],
    },
  ];
  const dispatched = [
    { orderId: "o2500", orderNumber: 2500, deliveryDate: "2026-11-27", plants: 2500, covers: [] },
  ];
  const after = applyVirtualOut(dispatched, sowings);
  const byReq = Object.fromEntries(after.sowings.map((row) => [row.requestNumber, row]));
  assert.equal(byReq["SR-Old"].virtualOut, 2500);
  assert.equal(byReq["SR-Old"].virtualRemaining, 7640);
  assert.equal(byReq["SR-Fresh"].virtualOut, 0);
  assert.equal(after.totalOut, 2500);
});

test("Physical out does not remove virtual out", () => {
  const sowings = [
    {
      requestNumber: "SR-Old",
      batchId: "b-old",
      sowingDate: "2026-11-24",
      sowingName: "Old/June",
      stockCount: true,
      remaining: 10140,
    },
    { requestNumber: "SR-3Nov", batchId: "b-3", sowingDate: "2026-11-03", plantReadyDate: "2026-12-13", remaining: 48756 },
  ];
  const dispatched = [
    { orderId: "o4940", orderNumber: 4940, deliveryDate: "2026-11-25", plants: 60, covers: [{ batchId: "b-old", requestNumber: "SR-Old", plants: 60 }] },
    { orderId: "o4945", orderNumber: 4945, deliveryDate: "2026-11-27", plants: 2200, covers: [{ batchId: "b-3", requestNumber: "SR-3Nov", plants: 2200 }] },
  ];
  const after = applyVirtualOut(dispatched, sowings);
  const byReq = Object.fromEntries(after.sowings.map((row) => [row.requestNumber, row]));
  assert.equal(byReq["SR-Old"].virtualOut, 60);
  assert.equal(byReq["SR-3Nov"].virtualOut, 2200);
  assert.equal(after.totalOut, 2260);
});

test("Nearest sowing is picked when no sowing is ready on or before delivery date", () => {
  const sowings = [
    { requestNumber: "SR-Dec10", sowingDate: "2026-11-20", plantReadyDate: "2026-12-10", remaining: 10000 },
    { requestNumber: "SR-Dec02", sowingDate: "2026-11-12", plantReadyDate: "2026-12-02", remaining: 10000 },
  ];
  const orders = [
    { orderId: "o1", orderNumber: 1, deliveryDate: "2026-11-28", plants: 4000, covers: [] },
  ];
  const res = allocateVirtualCover(orders, sowings);
  assert.equal(res.orders[0].covers[0].requestNumber, "SR-Dec02");
  assert.equal(res.orders[0].covers[0].plants, 4000);
  assert.equal(res.left, 16000);
});

test("Own linked sowing is protected from earlier unlinked FIFO orders", () => {
  const sowings = [
    { batchId: "b1", requestNumber: "SR-1", sowingDate: "2026-11-01", plantReadyDate: "2026-11-20", remaining: 10000 },
    { batchId: "b2", requestNumber: "SR-2", sowingDate: "2026-11-05", plantReadyDate: "2026-11-24", remaining: 10000 },
  ];
  const orders = [
    { orderId: "o1", orderNumber: 1, deliveryDate: "2026-11-20", plants: 10000, covers: [] },
    { orderId: "o2", orderNumber: 2, deliveryDate: "2026-11-25", plants: 10000, covers: [{ batchId: "b1", requestNumber: "SR-1", plants: 10000 }] },
  ];
  const res = allocateVirtualCover(orders, sowings);
  assert.equal(res.orders.find((o) => o.orderId === "o2").covers[0].requestNumber, "SR-1");
  assert.equal(res.orders.find((o) => o.orderId === "o1").covers[0].requestNumber, "SR-2");
});

test("Cover already on a current sowing is not uncovered after virtual out uses that bed", () => {
  const sowings = [
    { batchId: "b-nov", requestNumber: "SR-19Nov", sowingDate: "2026-11-19", plantReadyDate: "2026-12-07", remaining: 0 },
  ];
  const orders = [
    {
      orderId: "o4789",
      orderNumber: 4789,
      farmerName: "Vaishali",
      deliveryDate: "2026-12-08",
      plants: 18000,
      covers: [{ batchId: "b-nov", requestNumber: "SR-19Nov", plants: 18000 }],
    },
    {
      orderId: "o4207",
      orderNumber: 4207,
      deliveryDate: "2026-12-05",
      plants: 14000,
      covers: [{ batchId: "b-old", requestNumber: "SR-Old", plants: 14000 }],
    },
  ];
  const res = allocateVirtualCover(orders, sowings);
  const covered = res.orders.find((order) => order.orderId === "o4789");
  const oldOnly = res.orders.find((order) => order.orderId === "o4207");
  assert.equal(covered.short, 0);
  assert.equal(oldOnly.short, 14000);
});

test("Unlinked orders with delivery >= today + plantReadyDays are excluded as canSow", () => {
  const sowings = [
    { entryId: "e1", batchId: "b1", requestNumber: "SR-17Nov", sowingDate: "2026-10-30", plantReadyDate: "2026-11-17", remaining: 3360 },
    { entryId: "e3", batchId: "b3", requestNumber: "SR-21Nov", sowingDate: "2026-11-03", plantReadyDate: "2026-11-21", remaining: 36369 },
    { entryId: "e4", batchId: "b4", requestNumber: "SR-25Nov", sowingDate: "2026-11-07", plantReadyDate: "2026-11-25", remaining: 20831 },
  ];
  const orders = [
    { orderId: "o4953", orderNumber: 4953, deliveryDate: "2026-12-25", plants: 50000, covers: [] },
  ];
  const res = allocateVirtualCover(orders, sowings, { today: "2026-11-25", plantReadyDays: 18 });
  assert.equal(res.left, 60560);
  assert.equal(res.orders[0].canSow, true);
  assert.equal(res.orders[0].short, 50000);
  assert.equal(res.orders[0].sowBy, "2026-12-07");
  assert.deepEqual(res.orders[0].covers, []);

  // An unlinked order for 28 Nov (< 13 Dec) is NOT sowable and still deducts from stock
  const near = allocateVirtualCover(
    [{ orderId: "o9999", orderNumber: 9999, deliveryDate: "2026-11-28", plants: 50000, covers: [] }],
    sowings,
    { today: "2026-11-25", plantReadyDays: 18 }
  );
  assert.equal(near.left, 10560);
  assert.equal(near.orders[0].canSow, false);
  assert.equal(near.orders[0].short, 0);
});

test("past and ready share one card, Mini Jumbo is split, later dates stay", () => {
  const cards = remainingCards(
    [
      { requestNumber: "RB", sowingName: "Regular RB", plantReadyDate: "2026-11-24", remaining: 13109 },
      { requestNumber: "PG", sowingName: "Pingat", plantReadyDate: "24-11-2026", remaining: 7280 },
      { requestNumber: "MJ", sowingName: "Mini Jumbo", plantReadyDate: "2026-11-24", remaining: 12480 },
      { requestNumber: "N3", plantReadyDate: "2026-12-13", remaining: 34416 },
      { requestNumber: "N10", plantReadyDate: "2026-12-20", remaining: 18450, gh: true },
    ],
    "2026-12-03"
  );
  assert.equal(cards[0].key, "ready");
  assert.equal(cards[0].remaining, 20389);
  assert.equal(cards[0].miniJumbo, 12480);
  assert.equal(cards[0].sowings.length, 3);
  assert.equal(cards[0].sowings[0].gh, undefined);
  assert.equal(cards.at(-1).sowings[0].gh, true);
  assert.deepEqual(
    cards.slice(1).map((card) => [card.key, card.remaining, card.miniJumbo]),
    [
      ["2026-12-13", 34416, 0],
      ["2026-12-20", 18450, 0],
    ]
  );
});

test("book cards use excess, so cover comes off and an own-bed out does not come off twice", () => {
  const adjust = new Map([
    ["ready-batch", { coveredOutFromCoveredStock: 6000, coveredOutFromOtherStock: 0, otherOrderOutFromThisBed: 0 }],
  ]);
  const cards = excessDisplayCards(
    [
      {
        batchId: "ready-batch",
        requestNumber: "SR202611090002",
        plantsSowed: 166305,
        orderCoveredPlants: 32000,
        sowingBufferPct: 12,
        plantReadyDate: "01-12-2026",
      },
      {
        batchId: "later-batch",
        requestNumber: "SR202611270015",
        plantsSowed: 104013,
        orderCoveredPlants: 0,
        sowingBufferPct: 12,
        plantReadyDate: "17-12-2026",
      },
    ],
    "2026-12-04",
    adjust,
    { daysBefore: 3, daysAfter: 10 }
  );
  assert.equal(cards[0].key, "ready");
  assert.equal(cards[0].remaining, 114348);
  assert.equal(cards[1].key, "2026-12-17");
  assert.equal(cards[1].remaining, 91531);
});

test("virtual-cover cards cap bookable excess by the virtual pool left on each sowing", () => {
  const rows = [
    {
      batchId: "ready",
      requestNumber: "SR-Ready",
      plantReadyDate: "2026-12-20",
      plantsSowed: 10000,
      orderCoveredPlants: 6150,
      sowingBufferPct: 10,
      remaining: 3850,
    },
    {
      batchId: "short",
      requestNumber: "SR-Short",
      plantReadyDate: "2027-01-27",
      plantsSowed: 8000,
      orderCoveredPlants: 9000,
      sowingBufferPct: 10,
      remaining: 500,
    },
    {
      batchId: "later",
      requestNumber: "SR-Later",
      plantReadyDate: "2027-02-16",
      plantsSowed: 20000,
      orderCoveredPlants: 5000,
      sowingBufferPct: 10,
      remaining: 11424,
    },
  ];
  const perSowing = [
    { batchId: "ready", requestNumber: "SR-Ready", virtualExcess: 0 },
    { batchId: "short", requestNumber: "SR-Short", virtualExcess: 0 },
    { batchId: "later", requestNumber: "SR-Later", virtualExcess: 1429 },
  ];
  const raw = excessDisplayCards(rows, "2026-12-26", new Map(), { daysBefore: 5, daysAfter: 15 });
  const capped = excessDisplayCardsAfterVirtual(rows, perSowing, "2026-12-26", new Map(), { daysBefore: 5, daysAfter: 15 });
  assert.ok((raw.find((card) => card.isReady)?.remaining || 0) > 0, "raw ready excess is non-zero");
  assert.equal(capped.reduce((sum, card) => sum + (card.remaining || 0), 0), 1429);
  assert.deepEqual(
    capped.map((card) => [card.key, card.remaining]),
    [["2027-02-16", 1429]]
  );
});
