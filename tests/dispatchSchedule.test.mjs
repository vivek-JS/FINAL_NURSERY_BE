import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDispatchSchedule,
  decadeOf,
  dispatchedPlantsOn,
  listDecades,
  listWindows,
  orderCoverLabel,
  orderDispatchDays,
  parseScheduleSplit,
  parseScheduleWindowDays,
  scheduleCropKey,
  scheduleGhTag,
  scheduleSowingPlants,
  scheduleSubtypeId,
  weekendDispatchDays,
} from "../utility/dispatchSchedule.js";

const ist = (ymd) => new Date(`${ymd}T00:00:00+05:30`);

const crops = [
  {
    plantId: "banana",
    plantName: "Banana",
    subtypes: [
      { subtypeId: "g9", subtypeName: "G9" },
      { subtypeId: "vasai", subtypeName: "Vasai" },
    ],
  },
  {
    plantId: "papaya",
    plantName: "Papaya",
    sowingAllowed: true,
    subtypes: [{ subtypeId: "taiwan", subtypeName: "Taiwan" }],
  },
  {
    plantId: "melon",
    plantName: "Watermelon",
    sowingAllowed: true,
    subtypes: [{ subtypeId: "sugar", subtypeName: "Sugar Baby" }],
  },
];

function cell(schedule, cropKey, periodLabel, varietyKey) {
  const crop = schedule.crops.find((row) => row.key === cropKey);
  const period = crop.periods.find((row) => row.label === periodLabel);
  return period.varieties[varietyKey];
}

test("decade edges are 10, 11, 20, 21, and month end including February", () => {
  assert.equal(scheduleCropKey("केळी"), "banana");
  assert.equal(scheduleCropKey("पपई"), "papaya");
  assert.equal(scheduleCropKey("टरबूज"), "watermelon");
  assert.deepEqual([decadeOf("2026-12-10").from, decadeOf("2026-12-10").to], ["2026-12-01", "2026-12-10"]);
  assert.deepEqual([decadeOf("2026-12-11").from, decadeOf("2026-12-11").to], ["2026-12-11", "2026-12-20"]);
  assert.deepEqual([decadeOf("2026-12-20").from, decadeOf("2026-12-20").to], ["2026-12-11", "2026-12-20"]);
  assert.deepEqual([decadeOf("2026-12-21").from, decadeOf("2026-12-21").to], ["2026-12-21", "2026-12-31"]);
  assert.deepEqual([decadeOf("2026-12-31").from, decadeOf("2026-12-31").to], ["2026-12-21", "2026-12-31"]);
  assert.equal(decadeOf("2026-02-28").to, "2026-02-28");
  assert.equal(decadeOf("2024-02-21").to, "2024-02-29");
});

test("date split uses calendar decades from the block that contains today", () => {
  assert.equal(parseScheduleSplit(undefined), "days");
  assert.equal(parseScheduleSplit("date"), "date");
  assert.equal(parseScheduleSplit("DATE"), "date");
  assert.deepEqual(
    listDecades("2026-12-20", "2027-01-10", 2026).map((row) => [row.from, row.to, row.label]),
    [
      ["2026-12-11", "2026-12-20", "11–20 Dec"],
      ["2026-12-21", "2026-12-31", "21–31 Dec"],
      ["2027-01-01", "2027-01-10", "1–10 Jan 2027"],
    ]
  );
  assert.equal(listDecades("2026-02-22", "2026-02-28", 2026)[0].to, "2026-02-28");
  assert.equal(listDecades("2024-02-22", "2024-02-29", 2024)[0].to, "2024-02-29");

  const schedule = buildDispatchSchedule({
    today: "2026-12-20",
    split: "date",
    crops: [
      {
        plantId: "papaya",
        plantName: "Papaya",
        sowingAllowed: true,
        subtypes: [{ subtypeId: "taiwan", subtypeName: "Taiwan" }],
      },
    ],
    orders: [
      { plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 100, deliveryDate: ist("2026-12-22") },
      { plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 80, deliveryDate: ist("2027-01-04") },
    ],
  });
  assert.equal(schedule.split, "date");
  assert.deepEqual(
    schedule.crops[0].periods.slice(0, 3).map((period) => period.label),
    ["11–20 Dec", "21–31 Dec", "1–10 Jan 2027"]
  );
  assert.equal(schedule.crops[0].periods[0].current, true);

  const rolling = buildDispatchSchedule({
    today: "2026-12-20",
    windowDays: 10,
    crops: [
      {
        plantId: "papaya",
        plantName: "Papaya",
        sowingAllowed: true,
        subtypes: [{ subtypeId: "taiwan", subtypeName: "Taiwan" }],
      },
    ],
    orders: [{ plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 100, deliveryDate: ist("2026-12-22") }],
  });
  assert.equal(rolling.split, "days");
  assert.equal(rolling.crops[0].periods[0].label, "20–29 Dec");
});

test("window chips accept 10, 15, 20, and a typed day count", () => {
  assert.equal(parseScheduleWindowDays(undefined), 10);
  assert.equal(parseScheduleWindowDays("15"), 15);
  assert.equal(parseScheduleWindowDays(20), 20);
  assert.equal(parseScheduleWindowDays(0), 10);
  assert.equal(parseScheduleWindowDays(45), 30);
  const windows = listWindows("2026-12-20", "2027-01-08", 10, 2026);
  assert.deepEqual(
    windows.map((row) => [row.from, row.to, row.label]),
    [
      ["2026-12-20", "2026-12-29", "20–29 Dec"],
      ["2026-12-30", "2027-01-08", "30 Dec 2026–8 Jan 2027"],
    ]
  );
});

test("past ready is ready now on the current period only, and future ready stays on its day", () => {
  const schedule = buildDispatchSchedule({
    today: "2026-12-07",
    windowDays: 10,
    crops,
    orders: [
      {
        plantId: "banana",
        subtypeId: "g9",
        orderId: 11,
        farmerName: "Ramesh",
        salespersonName: "Suresh",
        village: "Wadgaon",
        taluka: "Haveli",
        district: "Pune",
        orderStatus: "ACCEPTED",
        numberOfPlants: 300,
        deliveryDate: ist("2026-11-28"),
      },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 40, deliveryDate: ist("2026-12-03") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 50, deliveryDate: ist("2026-12-05") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 90, deliveryDate: ist("2026-12-09") },
      { plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 1000, deliveryDate: ist("2027-01-04") },
      { plantId: "melon", subtypeId: "sugar", orderStatus: "DISPATCHED", numberOfPlants: 800, deliveryDate: ist("2026-12-05") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "DISPATCH_PROCESS", numberOfPlants: 700, deliveryDate: ist("2026-12-09") },
    ],
    lines: [
      { plantId: "banana", subtypeId: "g9", availableQuantity: 1000, expectedReadyDate: ist("2026-11-20"), inwardDate: ist("2026-10-01") },
      { plantId: "banana", subtypeId: "g9", availableQuantity: 200, expectedReadyDate: ist("2026-12-09"), inwardDate: ist("2026-12-01") },
      { plantId: "banana", subtypeId: "g9", availableQuantity: 500, expectedReadyDate: ist("2027-01-08"), inwardDate: ist("2026-12-20") },
      { plantId: "papaya", subtypeId: "taiwan", availableQuantity: 100, expectedReadyDate: ist("2026-12-04"), inwardDate: ist("2026-11-01") },
    ],
    sowings: [
      { plantId: "papaya", subtypeId: "taiwan", plants: 400, expectedReadyDate: "2026-12-04", requestNumber: "SR-1", shedName: "A1" },
      { plantId: "melon", subtypeId: "sugar", plants: 1260, expectedReadyDate: "2026-12-09", requestNumber: "SR-2" },
    ],
    liveCountByPlant: { Banana: "2026-10-04", Papaya: null, Watermelon: null },
  });

  assert.equal(schedule.windowDays, 10);
  const current = cell(schedule, "banana", "7–16 Dec", "banana|g9");
  assert.equal(current.alreadyReady, 1000);
  assert.equal(current.willBeReady, 180);
  assert.equal(current.delivery, 480);
  assert.equal(current.overdue, 390);
  assert.equal(current.position, 1000 + 180 - 480);
  assert.equal(current.days.length, 10);
  assert.deepEqual(
    current.days.filter((day) => day.delivery || day.willBeReady).map((day) => [day.label, day.delivery, day.willBeReady]),
    [
      ["9 Dec", 90, 180],
    ]
  );
  assert.deepEqual(
    current.overdueDays.map((day) => [day.label, day.delivery]),
    [
      ["28 Nov", 300],
      ["3 Dec", 40],
      ["5 Dec", 50],
    ]
  );
  assert.equal(current.overdueDays[0].orders[0].salespersonName, "Suresh");
  assert.equal(current.overdueDays[0].orders[0].village, "Wadgaon");
  assert.equal(current.overdueDays[0].orders[0].taluka, "Haveli");
  assert.equal(current.overdueDays[0].orders[0].district, "Pune");
  assert.equal(current.overdueDays[0].orders[0].cover, "Not covered");
  assert.equal(current.readyStock[0].kind, "lagwad");
  assert.equal(current.readyStock[0].plants, 1000);
  assert.ok(current.days.every((day) => day.alreadyReady === 0));

  const january = cell(schedule, "banana", "6–15 Jan 2027", "banana|g9");
  assert.equal(january.alreadyReady, 0);
  assert.equal(january.willBeReady, 450);
  assert.equal(january.delivery, 0);
  assert.equal(january.position, 450);
  assert.deepEqual(
    january.days.filter((day) => day.willBeReady).map((day) => day.label),
    ["8 Jan"]
  );

  const quiet = schedule.crops.find((crop) => crop.key === "banana").periods.find((period) => period.label === "17–26 Dec");
  assert.equal(quiet, undefined);

  const papaya = cell(schedule, "papaya", "7–16 Dec", "papaya|taiwan");
  assert.equal(papaya.alreadyReady, 400);
  assert.equal(papaya.willBeReady, 0);
  assert.equal(papaya.position, 400);
  assert.equal(papaya.readyStock[0].kind, "sowing");
  assert.equal(papaya.readyStock[0].title, "SR-1");
  assert.equal(papaya.readyStock[0].shed, "A1");

  const melon = cell(schedule, "watermelon", "7–16 Dec", "melon|sugar");
  assert.equal(melon.alreadyReady, 0);
  assert.equal(melon.willBeReady, 1260);
  assert.equal(melon.position, 1260);
  assert.deepEqual(
    melon.days.filter((day) => day.willBeReady).map((day) => [day.label, day.willBeReady]),
    [["9 Dec", 1260]]
  );
  assert.equal(melon.days.find((day) => day.label === "9 Dec").stock[0].kind, "sowing");
  assert.ok(schedule.crops.find((crop) => crop.key === "banana").varieties.every((variety) => variety.subtypeName !== "Vasai"));
});

test("pending sowings count expected ready plants on the schedule", () => {
  assert.equal(
    scheduleSowingPlants({
      readyPlantsReceived: false,
      shedName: "Pending receive",
      remainingPlants: 0,
      plantsSowed: 30000,
      bufferPlants: 0,
    }),
    30000
  );
  assert.equal(
    scheduleSowingPlants({
      readyPlantsReceived: true,
      remainingPlants: 816,
      plantsSowed: 960,
      bufferPlants: 144,
    }),
    816
  );
});

test("GH Taiwan counts as Taiwan on the dispatch schedule", () => {
  const papaya = {
    plantId: "papaya",
    subtypes: [
      { subtypeId: "taiwan", subtypeName: "Taiwan" },
      { subtypeId: "ghtaiwan", subtypeName: "GH Taiwan" },
      { subtypeId: "pandurang", subtypeName: "Pandurang" },
      { subtypeId: "gh15", subtypeName: "GH15" },
    ],
  };
  assert.equal(scheduleSubtypeId(papaya, "ghtaiwan"), "taiwan");
  assert.equal(scheduleSubtypeId(papaya, "taiwan"), "taiwan");
  assert.equal(scheduleSubtypeId(papaya, "gh15"), "gh15");
  assert.equal(scheduleGhTag("GH Taiwan"), "GH");
  assert.equal(scheduleGhTag("GH15"), "GH");
  assert.equal(scheduleGhTag("Taiwan"), "");

  const schedule = buildDispatchSchedule({
    today: "2026-12-20",
    windowDays: 10,
    crops: [
      {
        plantId: "papaya",
        plantName: "Papaya",
        sowingAllowed: true,
        subtypes: papaya.subtypes,
      },
    ],
    orders: [
      { plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 1000, deliveryDate: ist("2026-12-22") },
      { plantId: "papaya", subtypeId: "ghtaiwan", orderStatus: "ACCEPTED", numberOfPlants: 200, deliveryDate: ist("2026-12-22") },
      { plantId: "papaya", subtypeId: "gh15", orderStatus: "ACCEPTED", numberOfPlants: 50, deliveryDate: ist("2026-12-22") },
    ],
    sowings: [
      { plantId: "papaya", subtypeId: "taiwan", plants: 400, expectedReadyDate: "2026-12-20", requestNumber: "SR-T" },
      { plantId: "papaya", subtypeId: "ghtaiwan", plants: 300, expectedReadyDate: "2026-12-20", requestNumber: "SR-GH" },
      { plantId: "papaya", subtypeId: "gh15", plants: 80, expectedReadyDate: "2026-12-20", requestNumber: "SR-15" },
    ],
  });

  const crop = schedule.crops.find((row) => row.key === "papaya");
  assert.deepEqual(
    crop.varieties.map((variety) => variety.subtypeName),
    ["GH15", "Taiwan"]
  );
  const taiwan = cell(schedule, "papaya", "20–29 Dec", "papaya|taiwan");
  assert.equal(taiwan.delivery, 1200);
  assert.equal(taiwan.alreadyReady, 700);
  assert.equal(taiwan.position, 700 - 1200);
  assert.deepEqual(
    taiwan.readyStock.map((row) => [row.title, row.ghTag]).sort(),
    [
      ["SR-GH", "GH"],
      ["SR-T", ""],
    ]
  );
  assert.equal(taiwan.days.find((day) => day.label === "22 Dec").orders.find((order) => order.plants === 200).ghTag, "GH");
  const gh15 = cell(schedule, "papaya", "20–29 Dec", "papaya|gh15");
  assert.equal(gh15.delivery, 50);
  assert.equal(gh15.alreadyReady, 80);
  assert.equal(gh15.readyStock[0].ghTag, "GH");
});

test("Friday and Saturday are the latest weekend, and cover follows sowing", () => {
  assert.deepEqual(weekendDispatchDays("2026-12-20"), { friday: "2026-12-18", saturday: "2026-12-19" });
  assert.deepEqual(weekendDispatchDays("2026-12-18"), { friday: "2026-12-18", saturday: "2026-12-19" });
  assert.deepEqual(weekendDispatchDays("2026-12-19"), { friday: "2026-12-18", saturday: "2026-12-19" });
  assert.deepEqual(weekendDispatchDays("2026-12-17"), { friday: "2026-12-11", saturday: "2026-12-12" });

  assert.equal(orderCoverLabel({ sowingDone: true, numberOfPlants: 100 }), "Covered");
  assert.equal(orderCoverLabel({ numberOfPlants: 100, sowingCoverSources: [{ plants: 100 }] }), "Covered");
  assert.equal(orderCoverLabel({ numberOfPlants: 100, sowingPartialCover: [{ plants: 40 }] }), "Not covered");
  assert.equal(orderCoverLabel({ numberOfPlants: 100 }), "Not covered");
  assert.equal(
    orderCoverLabel({ numberOfPlants: 100, sowingCoverSources: [{ plants: 100 }], sowingCoverReversedAt: new Date() }),
    "Not covered"
  );

  const friday = {
    numberOfPlants: 500,
    dispatchHistory: [
      { date: ist("2026-12-18"), quantity: 300, source: "VEHICLE" },
      { date: ist("2026-12-19"), quantity: 200, source: "VEHICLE" },
      { date: ist("2026-12-19"), quantity: 50, source: "SECONDARY_SHED_UNLOAD" },
    ],
  };
  assert.deepEqual(orderDispatchDays(friday).sort(), ["2026-12-18", "2026-12-19"]);
  assert.equal(dispatchedPlantsOn(friday, "2026-12-18"), 300);
  assert.equal(dispatchedPlantsOn(friday, "2026-12-19"), 150);

  const fallback = {
    numberOfPlants: 80,
    additionalPlants: 20,
    statusChanges: [{ newStatus: "DISPATCHED", createdAt: ist("2026-12-18") }],
  };
  assert.deepEqual(orderDispatchDays(fallback), ["2026-12-18"]);
  assert.equal(dispatchedPlantsOn(fallback, "2026-12-18"), 100);
});
