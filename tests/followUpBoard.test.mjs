import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFollowUpBoard,
  followUpBucketKey,
  followUpOriginalYmd,
  lastManualDeliveryYmd,
  viewFollowUpOrder,
} from "../utility/followUpBoard.js";

const today = "2026-12-20";

test("auto-rolled without oldDeliveryDate still keeps booked date from deliveryChanges", () => {
  const ymd = followUpOriginalYmd({
    deliveryDate: "2026-12-31T06:30:00.000Z",
    deliveryChanges: [
      {
        reasonForChange: "Past due slot rollover",
        createdAt: "2026-12-12T00:00:00.000Z",
        previousDeliveryDate: { startDay: "05-12-2026" },
        newDeliveryDate: { startDay: "31-12-2026" },
      },
    ],
  });
  assert.equal(ymd, "2026-12-05");
});

test("booked 5 Dec then auto-rolled to 31 Dec keeps 5 Dec as original", () => {
  const ymd = followUpOriginalYmd({
    deliveryDate: "2026-12-31T06:30:00.000Z",
    oldDeliveryDate: "2026-12-05T06:30:00.000Z",
    deliveryChanges: [
      {
        reasonForChange: "Past due slot rollover",
        createdAt: "2026-12-12T00:00:00.000Z",
        previousDeliveryDate: { startDay: "05-12-2026" },
        newDeliveryDate: { startDay: "31-12-2026" },
      },
    ],
  });
  assert.equal(ymd, "2026-12-05");
});

test("last manual change wins over the booked date and later auto-roll", () => {
  const ymd = followUpOriginalYmd({
    deliveryDate: "2026-12-31T06:30:00.000Z",
    oldDeliveryDate: "2026-12-05T06:30:00.000Z",
    orderEditHistory: [
      {
        field: "deliveryDate",
        previousValue: "2026-12-05T06:30:00.000Z",
        newValue: "2026-12-18T06:30:00.000Z",
        changedBy: "user1",
        notes: "Delivery date changed from 5/12/2026 to 18/12/2026",
        createdAt: "2026-12-10T00:00:00.000Z",
      },
      {
        field: "bookingSlot+deliveryDate",
        previousValue: { deliveryDate: "2026-12-18T06:30:00.000Z" },
        newValue: { deliveryDate: "2026-12-31T06:30:00.000Z" },
        changedBy: null,
        notes: "Past-due slot rollover: 15–21 Dec → 29 Dec–4 Jan",
        createdAt: "2026-12-19T00:00:00.000Z",
      },
    ],
  });
  assert.equal(ymd, "2026-12-18");
});

test("manual date stays original even when a later auto-roll moves delivery", () => {
  const ymd = followUpOriginalYmd({
    deliveryDate: "2026-12-31T06:30:00.000Z",
    oldDeliveryDate: "2026-12-05T06:30:00.000Z",
    deliveryChanges: [
      {
        reasonForChange: "Past due slot rollover",
        createdAt: "2026-12-12T00:00:00.000Z",
        previousDeliveryDate: { startDay: "05-12-2026" },
        newDeliveryDate: { startDay: "31-12-2026" },
      },
    ],
    orderEditHistory: [
      {
        field: "deliveryDate",
        previousValue: "2026-12-05T06:30:00.000Z",
        newValue: "2026-11-25T06:30:00.000Z",
        changedBy: "user1",
        notes: "Delivery date changed",
        createdAt: "2026-12-10T00:00:00.000Z",
      },
    ],
  });
  assert.equal(ymd, "2026-11-25");
});

test("last manual delivery date for dispatch slot display", () => {
  const order = {
    deliveryDate: "2026-12-24T06:30:00.000Z",
    oldDeliveryDate: "2026-10-30T06:30:00.000Z",
    orderEditHistory: [
      {
        field: "deliveryDate",
        previousValue: "2026-12-19T06:30:00.000Z",
        newValue: "2026-12-29T06:30:00.000Z",
        changedBy: "user1",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
  };
  assert.equal(followUpOriginalYmd(order), "2026-12-29");
  assert.equal(lastManualDeliveryYmd(order), "2026-12-29");
});

test("manual change after auto-roll uses the manual date", () => {
  const ymd = followUpOriginalYmd({
    deliveryDate: "2026-12-18T06:30:00.000Z",
    oldDeliveryDate: "2026-12-05T06:30:00.000Z",
    orderEditHistory: [
      {
        field: "bookingSlot+deliveryDate",
        previousValue: { deliveryDate: "2026-12-05T06:30:00.000Z" },
        newValue: { deliveryDate: "2026-12-31T06:30:00.000Z" },
        notes: "Past-due slot rollover",
        createdAt: "2026-12-12T00:00:00.000Z",
      },
      {
        field: "deliveryDate",
        previousValue: "2026-12-31T06:30:00.000Z",
        newValue: "2026-12-18T06:30:00.000Z",
        changedBy: "user1",
        notes: "Delivery date changed",
        createdAt: "2026-12-15T00:00:00.000Z",
      },
    ],
  });
  assert.equal(ymd, "2026-12-18");
});

test("buckets use original date age and skip orders under 10 days", () => {
  assert.equal(followUpBucketKey("2026-09-20", today), "90");
  assert.equal(followUpBucketKey("2026-11-10", today), "30");
  assert.equal(followUpBucketKey("2026-11-28", today), "20");
  assert.equal(followUpBucketKey("2026-12-08", today), "10");
  assert.equal(followUpBucketKey("2026-12-15", today), null);
});

test("bucket uses current delivery when it is more overdue than the original date", () => {
  assert.equal(followUpBucketKey("2026-12-15", today, "2026-11-25"), "20");
  assert.equal(followUpBucketKey("2026-12-20", today, "2026-12-31"), null);
});

test("board counts total, advance, and no-advance for open orders only", () => {
  const paid = {
    payment: [{ paymentTiming: "advance", paymentStatus: "COLLECTED", paidAmount: 2000 }],
  };
  const board = buildFollowUpBoard(
    [
      viewFollowUpOrder({
        _id: "a",
        orderId: 1,
        orderStatus: "ACCEPTED",
        numberOfPlants: 1000,
        deliveryDate: "2026-12-31",
        oldDeliveryDate: "2026-09-01",
        ...paid,
      }),
      viewFollowUpOrder({
        _id: "b",
        orderId: 2,
        orderStatus: "FARM_READY",
        numberOfPlants: 500,
        deliveryDate: "2026-11-10",
      }),
      viewFollowUpOrder({
        _id: "c",
        orderId: 3,
        orderStatus: "DISPATCHED",
        numberOfPlants: 800,
        deliveryDate: "2026-09-01",
      }),
    ],
    today,
  );
  assert.equal(board.buckets.find((row) => row.key === "90").orders, 1);
  assert.equal(board.buckets.find((row) => row.key === "30").orders, 1);
  assert.equal(board.totals.orders, 2);
  assert.equal(board.totals.advanceOrders, 1);
  assert.equal(board.totals.noAdvanceOrders, 1);
  assert.equal(board.totals.plants, 1500);
});
