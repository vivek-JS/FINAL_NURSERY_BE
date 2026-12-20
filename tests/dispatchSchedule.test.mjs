import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDispatchSchedule,
  decadeOf,
  dispatchedPlantsOn,
  listWindows,
  orderCoverLabel,
  orderDispatchDays,
  parseScheduleWindowDays,
  scheduleCropKey,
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
