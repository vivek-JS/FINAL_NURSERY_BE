import test from "node:test";
import assert from "node:assert/strict";
import {
  advanceAmount,
  buildAlerts,
  buildAttendance,
  buildBookings,
  buildCallCenter,
  buildCancelled,
  buildCapacity,
  buildDispatch,
  buildSecondaryOut,
  buildSowing,
  hasAdvance,
  isAlreadyReadySowingName,
  orderIsDispatched,
  readyGapFar,
  sowingBucket,
  viewOrder,
} from "../utility/opsHome.js";

const today = "2026-12-03";

function order(partial) {
  return viewOrder(partial.raw, partial.names, partial.readyDays || 0, partial.batches || new Map(), {
    ...(partial.day || {}),
    sowingAllowed: partial.sowingAllowed === true || partial.day?.sowingAllowed === true,
  });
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
    { orderId: "9", plants: 4000, vehicleNumber: "MH12AB1234", driverName: "Raju", order: { id: "9", orderId: 12, farmerName: "Mane", plantName: "Banana", subtypeName: "G9", status: "ACCEPTED" } },
    { id: "line-2", orderId: "9", plants: 1000, vehicleNumber: "MH12AB1234", order: { id: "9", orderId: 12, farmerName: "Mane", plantName: "Banana", subtypeName: "G9", status: "ACCEPTED" } },
    { id: "loose", plants: 500, shed: "Shed 2" },
  ]);
  assert.equal(out.orders, 2);
  assert.equal(out.plants, 5500);
  assert.equal(out.list[0].farmerName, "Mane");
  assert.equal(out.vehicles.length, 2);
  assert.equal(out.vehicles[0].vehicleNumber, "MH12AB1234");
  assert.equal(out.vehicles[0].plants, 5000);
  assert.equal(out.vehicles[0].instances.length, 2);
  assert.equal(out.vehicles[1].vehicleNumber, "");
  assert.equal(out.vehicles[1].instances[0].shed, "Shed 2");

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

test("sowing splits overdue, today, and future for sowing-allowed varieties only", () => {
  const rows = [
    order({ raw: { _id: "o", orderStatus: "ACCEPTED", numberOfPlants: 100, deliveryDate: "2026-10-17", plantName: "pap", plantSubtype: "pan" }, names: { plantName: "Papaya", subtypeName: "Pandurang" }, readyDays: 0, sowingAllowed: true }),
    order({ raw: { _id: "t", orderStatus: "ACCEPTED", numberOfPlants: 40, deliveryDate: today, plantName: "chi", plantSubtype: "tai" }, names: { plantName: "Chili", subtypeName: "Taiwan" }, sowingAllowed: true }),
    order({ raw: { _id: "f", orderStatus: "ACCEPTED", numberOfPlants: 70, deliveryDate: "2026-12-07", plantName: "mel", plantSubtype: "imp" }, names: { plantName: "Watermelon", subtypeName: "Impact" }, sowingAllowed: true }),
    order({ raw: { _id: "d", orderStatus: "DISPATCHED", numberOfPlants: 9, deliveryDate: "2026-10-01" }, names: { plantName: "Papaya", subtypeName: "X" }, sowingAllowed: true }),
    order({ raw: { _id: "ban", orderStatus: "ACCEPTED", numberOfPlants: 900, deliveryDate: "2026-10-01", plantName: "ban", plantSubtype: "g9" }, names: { plantName: "Banana", subtypeName: "G9" } }),
  ];
  const sowing = buildSowing(rows, today);
  assert.equal(sowing.overdue.plants, 100);
  assert.equal(sowing.today.plants, 40);
  assert.equal(sowing.future.plants, 70);
  assert.equal(sowing.overdue.varieties.length, 1);
  assert.equal(sowing.overdue.varieties[0].subtypeName, "Pandurang");
  assert.equal(sowing.overdue.list.some((row) => row.plantName === "Banana"), false);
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
        sowingAllowed: true,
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
  assert.equal(alerts.some((line) => line.kind === "capacity" || line.kind === "out"), false);
});

function covered(name, extra = {}) {
  return order({
    raw: {
      _id: extra.id || name,
      orderStatus: extra.status || "ACCEPTED",
      numberOfPlants: extra.plants || 1000,
      deliveryDate: extra.delivery || "2026-12-20",
      plantName: extra.plantId || "p",
      plantSubtype: extra.subtypeId || "s",
      sowingDone: extra.sowingDone === true,
      sowingCoverSources: [
        {
          batchId: "b1",
          plants: extra.plants || 1000,
          plantReadyDate: extra.ready || "2026-12-18",
          sowingName: name,
          readyPlants: extra.readyPlants === true,
        },
      ],
    },
    names: { farmerName: "Patil", plantName: extra.plant || "Papaya", subtypeName: "Taiwan" },
    sowingAllowed: true,
  });
}

test("ready fresh and ready pingat warn when not dispatched, plain fresh does not", () => {
  assert.equal(isAlreadyReadySowingName("Ready Fresh"), true);
  assert.equal(isAlreadyReadySowingName("Ready - 01/12"), true);
  assert.equal(isAlreadyReadySowingName("Ready pingat"), true);
  assert.equal(isAlreadyReadySowingName("Fresh"), false);
  const alerts = buildAlerts({
    sowing: buildSowing([], today),
    dispatch: buildDispatch([]),
    attendance: buildAttendance([{ section: "secondary", totalWorkers: 1 }, { section: "primary", totalWorkers: 1 }, { section: "machine", totalWorkers: 1 }]),
    covered: [covered("Ready Fresh"), covered("Ready pingat", { id: "ping" }), covered("Fresh", { id: "fresh" })],
    today,
  });
  const booked = alerts.filter((line) => line.kind === "ready_sowing_booked");
  assert.equal(booked.length, 1);
  assert.match(booked[0].text, /Rope mothi/i);
  assert.equal(alerts.some((line) => line.text.includes("Fresh") && line.kind === "ready_sowing_booked"), false);
});

test("ready date far from delivery warns, and a date inside the window does not", () => {
  assert.equal(readyGapFar(-49, "Papaya"), true);
  assert.equal(readyGapFar(-19, "Watermelon"), true);
  assert.equal(readyGapFar(-2, "Papaya"), false);
  const far = covered("07 Nov", { ready: "2026-11-01", delivery: "2026-12-20", plant: "Watermelon" });
  const near = covered("07 Nov", { id: "near", ready: "2026-12-18", delivery: "2026-12-20" });
  const alerts = buildAlerts({
    sowing: buildSowing([], today),
    dispatch: buildDispatch([]),
    attendance: buildAttendance([{ section: "secondary", totalWorkers: 1 }, { section: "primary", totalWorkers: 1 }, { section: "machine", totalWorkers: 1 }]),
    covered: [far, near],
    today,
  });
  const gaps = alerts.filter((line) => line.kind === "ready_gap_far");
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].text, /Watermelon/);
});

test("dispatched with no sowing and no excess warns, excess cover does not", () => {
  const bare = order({
    raw: {
      _id: "bare",
      orderStatus: "DISPATCHED",
      numberOfPlants: 800,
      plantName: "chi",
      plantSubtype: "tai",
      statusChanges: [{ newStatus: "DISPATCHED", createdAt: new Date("2026-12-03T10:00:00+05:30") }],
    },
    names: { farmerName: "Sawant", plantName: "Chili", subtypeName: "Taiwan" },
    sowingAllowed: true,
    day: { start: today, end: today },
  });
  const excess = covered("07 Nov", { id: "ex", status: "DISPATCHED", plants: 500 });
  const alerts = buildAlerts({
    sowing: buildSowing([], today),
    dispatch: buildDispatch([]),
    attendance: buildAttendance([{ section: "secondary", totalWorkers: 1 }, { section: "primary", totalWorkers: 1 }, { section: "machine", totalWorkers: 1 }]),
    dispatchedUnsown: [bare, excess],
    today,
  });
  const lines = alerts.filter((line) => line.kind === "dispatched_unsown");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].plants, 800);
  assert.match(lines[0].text, /may be short/);
});

test("order row keeps taluka, village, and booking date", () => {
  const row = viewOrder(
    { _id: "1", orderId: 2267, numberOfPlants: 3600, orderBookingDate: "2026-12-04", plantName: "ban", plantSubtype: "g9" },
    { farmerName: "Pravin", plantName: "Banana", subtypeName: "G9", village: "Kale", taluka: "Shahuwadi" },
    0,
    null,
    {}
  );
  assert.equal(row.village, "Kale");
  assert.equal(row.taluka, "Shahuwadi");
  assert.equal(row.bookingYmd, "2026-12-04");
});

test("call center counts calls done, farmers talked with, and messages sent", () => {
  const stats = buildCallCenter({
    outcomes: [
      { outcome: "NOT_YET", calls: 2, farmers: ["f1", "f1"] },
      { outcome: "CALL_LATER", calls: 1, farmers: ["f2"] },
      { outcome: "NO_ANSWER", calls: 3, farmers: ["f3", "f4"] },
    ],
    messages: [
      { channel: "WHATSAPP", count: 4, status: "SENT" },
      { channel: "SMS", count: 1, status: "SENT" },
      { channel: "WHATSAPP", count: 9, status: "FAILED" },
    ],
  });
  assert.equal(stats.callsDone, 6);
  assert.equal(stats.talkedWith, 2);
  assert.equal(stats.noAnswer, 3);
  assert.equal(stats.messagesSent, 5);
  assert.equal(stats.whatsapp, 4);
  assert.equal(stats.sms, 1);
});

test("cancelled groups by variety and keeps the reason, rejected is not a cancel", () => {
  const day = { start: today, end: today };
  const cancelled = order({
    raw: {
      _id: "c1",
      numberOfPlants: 400,
      plantName: "p",
      plantSubtype: "a",
      statusChanges: [{ newStatus: "CANCELLED", reason: "", notes: "farmer refused", createdAt: new Date("2026-12-03T09:00:00+05:30") }],
    },
    names: { farmerName: "More", plantName: "Papaya", subtypeName: "Taiwan" },
    day,
  });
  const temp = order({
    raw: {
      _id: "c2",
      numberOfPlants: 100,
      plantName: "p",
      plantSubtype: "a",
      statusChanges: [{ newStatus: "TEMPORARY_CANCELLED", reason: "date change", createdAt: new Date("2026-12-03T11:00:00+05:30") }],
    },
    names: { farmerName: "Jadhav", plantName: "Papaya", subtypeName: "Taiwan" },
    day,
  });
  const rejected = order({
    raw: {
      _id: "r1",
      numberOfPlants: 50,
      statusChanges: [{ newStatus: "REJECTED", reason: "no", createdAt: new Date("2026-12-03T09:00:00+05:30") }],
    },
    names: { plantName: "Papaya", subtypeName: "Taiwan" },
    day,
  });
  assert.equal(cancelled.cancelReason, "farmer refused");
  assert.equal(cancelled.cancelTag, "Cancel");
  assert.equal(temp.cancelTag, "Temp");
  assert.equal(rejected.cancelTag, "");
  const pack = buildCancelled([cancelled, temp].filter((row) => row.cancelTag));
  assert.equal(pack.orders, 2);
  assert.equal(pack.plants, 500);
  assert.equal(pack.varieties.length, 1);
  assert.match(pack.varieties[0].reasonNote, /farmer refused/);
  assert.match(pack.varieties[0].reasonNote, /date change/);
  const alerts = buildAlerts({
    sowing: buildSowing([], today),
    dispatch: buildDispatch([]),
    attendance: buildAttendance([{ section: "secondary", totalWorkers: 1 }, { section: "primary", totalWorkers: 1 }, { section: "machine", totalWorkers: 1 }]),
    cancelled: pack,
    today,
  });
  const line = alerts.find((row) => row.kind === "cancelled");
  assert.match(line.text, /farmer refused/);
  assert.equal(line.plants, 500);
});
