import test from "node:test";
import assert from "node:assert/strict";
import {
  advanceAmount,
  buildAlerts,
  buildAttendance,
  buildBookings,
  buildCapacity,
  buildDispatch,
  buildSecondaryOut,
  buildSowing,
  hasAdvance,
  orderIsDispatched,
  sowingBucket,
  viewOrder,
} from "../utility/opsHome.js";

const today = "2026-12-03";

function order(partial) {
  return viewOrder(partial.raw, partial.names, partial.readyDays || 0, partial.batches || new Map(), partial.day || {});
}

test("dispatched is the status change and out is secondary outward", () => {
  const day = { start: today, end: today };
  const patil = order({
    raw: {
      _id: "1",
      orderId: 411,
      numberOfPlants: 16000,
      statusChanges: [{ newStatus: "DISPATCHED", createdAt: new Date("2026-12-03T10:00:00+05:30") }],
    },
    names: { farmerName: "Patil", plantName: "Watermelon", subtypeName: "Impact" },
    day,
  });
  const loadedOnly = order({
    raw: {
      _id: "2",
      numberOfPlants: 10200,
      orderStatus: "DISPATCHED",
      dispatchHistory: [{ date: new Date("2026-12-03T08:00:00+05:30"), quantity: 10200 }],
    },
    names: { farmerName: "Sawant", plantName: "Papaya", subtypeName: "Pandurang" },
    day,
  });
  assert.equal(patil.dispatched, true);
  assert.equal(patil.dispatchedPlants, 16000);
  assert.equal(loadedOnly.dispatched, false);
  assert.equal(orderIsDispatched({ orderStatus: "DISPATCHED" }, today, today), false);

  const out = buildSecondaryOut([
    { orderId: "9", plants: 4000, order: { id: "9", orderId: 12, farmerName: "Mane", plantName: "Banana", subtypeName: "G9", status: "ACCEPTED" } },
    { orderId: "9", plants: 1000, order: { id: "9", orderId: 12, farmerName: "Mane", plantName: "Banana", subtypeName: "G9", status: "ACCEPTED" } },
    { id: "loose", plants: 500, shed: "Shed 2" },
  ]);
  assert.equal(out.orders, 2);
  assert.equal(out.plants, 5500);
  assert.equal(out.list[0].farmerName, "Mane");

  const dispatch = buildDispatch([patil, loadedOnly], out.list);
  assert.equal(dispatch.dispatched.orders, 1);
  assert.equal(dispatch.dispatched.plants, 16000);
  assert.equal(dispatch.out.plants, 5500);
});

test("advance is a collected advance payment", () => {
  const paid = { payment: [{ paymentTiming: "advance", paymentStatus: "COLLECTED", paidAmount: 5000 }] };
  const balance = { payment: [{ paymentTiming: "balance", paymentStatus: "COLLECTED", paidAmount: 5000 }] };
  assert.equal(hasAdvance(paid), true);
  assert.equal(advanceAmount(paid), 5000);
  assert.equal(hasAdvance(balance), false);
});

test("bookings keep only the passed range rows and split advance", () => {
  const rows = [
    order({
      raw: { _id: "a", orderStatus: "ACCEPTED", numberOfPlants: 1000, payment: [{ paymentTiming: "advance", paymentStatus: "BANK_VERIFIED", paidAmount: 200 }] },
      names: { farmerName: "A", plantName: "Papaya", subtypeName: "Impact" },
    }),
    order({
      raw: { _id: "b", orderStatus: "ACCEPTED", numberOfPlants: 500 },
      names: { farmerName: "B", plantName: "Papaya", subtypeName: "Impact" },
    }),
  ];
  const bookings = buildBookings(rows);
  assert.equal(bookings.orders, 2);
  assert.equal(bookings.plants, 1500);
  assert.equal(bookings.advanceOrders, 1);
  assert.equal(bookings.varieties[0].advanceOrders, 1);
  assert.equal(bookings.varieties[0].orders, 2);
});

test("attendance is workforce by section with no expected total", () => {
  const sections = buildAttendance([
    { section: "secondary", status: "approved", totalWorkers: 26, villages: [{ villageName: "Vishalgad", count: 12 }, { villageName: "Kale", count: 8 }] },
    { section: "primary", status: "approved", totalWorkers: 18, villages: [] },
    { section: "machine", status: "approved", totalWorkers: 14, villages: [] },
  ]);
  assert.deepEqual(
    sections.map((row) => [row.key, row.workers]),
    [
      ["gad", 26],
      ["primary", 18],
      ["machine", 14],
    ]
  );
  assert.equal(sections[0].villages[0].villageName, "Vishalgad");
});

test("sowing splits overdue, today, and future", () => {
  const rows = [
    order({ raw: { _id: "o", orderStatus: "ACCEPTED", numberOfPlants: 100, deliveryDate: "2026-10-17" }, names: { plantName: "Papaya", subtypeName: "Pandurang" }, readyDays: 0 }),
    order({ raw: { _id: "t", orderStatus: "ACCEPTED", numberOfPlants: 40, deliveryDate: today }, names: { plantName: "Chili", subtypeName: "Taiwan" } }),
    order({ raw: { _id: "f", orderStatus: "ACCEPTED", numberOfPlants: 70, deliveryDate: "2026-12-07" }, names: { plantName: "Watermelon", subtypeName: "Impact" } }),
    order({ raw: { _id: "d", orderStatus: "DISPATCHED", numberOfPlants: 9, deliveryDate: "2026-10-01" }, names: { plantName: "Papaya", subtypeName: "X" } }),
  ];
  const sowing = buildSowing(rows, today);
  assert.equal(sowing.overdue.plants, 100);
  assert.equal(sowing.today.plants, 40);
  assert.equal(sowing.future.plants, 70);
  assert.equal(sowingBucket("2026-12-04", today), "future");
});

test("capacity is variety rows and alerts grow past four", () => {
  const capacity = buildCapacity([
    { plantId: "p", subtypeId: "a", plantName: "Watermelon", subtypeName: "Impact", now: { net: 58300 }, cells: [{ net: 91500, startDay: "17-12-2026" }] },
    { plantId: "p", subtypeId: "b", plantName: "Papaya", subtypeName: "Prachand", now: { net: 0 }, cells: [{ net: 0 }] },
    { plantId: "p", subtypeId: "c", plantName: "Chili", subtypeName: "Bhujang", now: { net: 1000 }, cells: [] },
  ]);
  assert.equal(capacity.length, 2);
  assert.equal(capacity[0].nowReady, 58300);
  assert.equal(capacity[0].upcoming, 91500);

  const sowing = buildSowing(
    ["Pandurang", "Taiwan", "Red", "White", "Black"].map((name, index) =>
      order({
        raw: { _id: String(index), orderStatus: "ACCEPTED", numberOfPlants: 1000, deliveryDate: "2026-11-01", plantName: "p", plantSubtype: name },
        names: { plantName: "Papaya", subtypeName: name },
      })
    ),
    today
  );
  const alerts = buildAlerts({
    sowing,
    dispatch: buildDispatch([]),
    attendance: buildAttendance([]),
    capacity: [],
    bookings: buildBookings([]),
    today,
  });
  assert.ok(alerts.length > 4);
  assert.ok(alerts.every((line) => line.text.includes("Sowing overdue") || line.text.includes("none reported")));
});
