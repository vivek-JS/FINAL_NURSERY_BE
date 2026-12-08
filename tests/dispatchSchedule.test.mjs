import test from "node:test";
import assert from "node:assert/strict";
import { buildDispatchSchedule, decadeOf, scheduleCropKey } from "../utility/dispatchSchedule.js";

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

test("past ready is ready now on the current period only, and future ready stays on its day", () => {
  const schedule = buildDispatchSchedule({
    today: "2026-12-07",
    crops,
    orders: [
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 300, deliveryDate: ist("2026-11-28") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 40, deliveryDate: ist("2026-12-03") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 50, deliveryDate: ist("2026-12-05") },
      { plantId: "banana", subtypeId: "g9", orderStatus: "ACCEPTED", numberOfPlants: 90, deliveryDate: ist("2026-12-09") },
      { plantId: "papaya", subtypeId: "taiwan", orderStatus: "ACCEPTED", numberOfPlants: 1000, deliveryDate: ist("2027-01-04") },
      { plantId: "melon", subtypeId: "sugar", orderStatus: "DISPATCHED", numberOfPlants: 800, deliveryDate: ist("2026-12-05") },
    ],
    lines: [
      { plantId: "banana", subtypeId: "g9", availableQuantity: 1000, expectedReadyDate: ist("2026-11-20"), inwardDate: ist("2026-10-01") },
      { plantId: "banana", subtypeId: "g9", availableQuantity: 200, expectedReadyDate: ist("2026-12-09"), inwardDate: ist("2026-12-01") },
      { plantId: "banana", subtypeId: "g9", availableQuantity: 500, expectedReadyDate: ist("2027-01-08"), inwardDate: ist("2026-12-20") },
      { plantId: "papaya", subtypeId: "taiwan", availableQuantity: 100, expectedReadyDate: ist("2026-12-04"), inwardDate: ist("2026-11-01") },
    ],
    sowings: [
      { plantId: "papaya", subtypeId: "taiwan", plants: 400, expectedReadyDate: "2026-12-04" },
      { plantId: "melon", subtypeId: "sugar", plants: 1260, expectedReadyDate: "2026-12-09" },
    ],
    liveCountByPlant: { Banana: "2026-10-04", Papaya: null, Watermelon: null },
  });

  const current = cell(schedule, "banana", "1–10 Dec", "banana|g9");
  assert.equal(current.alreadyReady, 1000);
  assert.equal(current.willBeReady, 180);
  assert.equal(current.delivery, 480);
  assert.equal(current.overdue, 390);
  assert.equal(current.position, 1000 + 180 - 480);
  assert.deepEqual(
    current.days.map((day) => [day.label, day.delivery, day.willBeReady]),
    [
      ["3 Dec", 40, 0],
      ["5 Dec", 50, 0],
      ["9 Dec", 90, 180],
    ]
  );
  assert.ok(current.days.every((day) => day.alreadyReady === 0));

  const january = cell(schedule, "banana", "1–10 Jan 2027", "banana|g9");
  assert.equal(january.alreadyReady, 0);
  assert.equal(january.willBeReady, 450);
  assert.equal(january.delivery, 0);
  assert.equal(january.position, 450);
  assert.deepEqual(january.days.map((day) => day.label), ["8 Jan"]);

  const quiet = schedule.crops.find((crop) => crop.key === "banana").periods.find((period) => period.label === "11–20 Dec");
  assert.equal(quiet, undefined);

  const papaya = cell(schedule, "papaya", "1–10 Dec", "papaya|taiwan");
  assert.equal(papaya.alreadyReady, 400);
  assert.equal(papaya.willBeReady, 0);
  assert.equal(papaya.position, 400);
  assert.deepEqual(papaya.days, []);

  const melon = cell(schedule, "watermelon", "1–10 Dec", "melon|sugar");
  assert.equal(melon.alreadyReady, 0);
  assert.equal(melon.willBeReady, 1260);
  assert.equal(melon.position, 1260);
  assert.deepEqual(melon.days.map((day) => [day.label, day.willBeReady]), [["9 Dec", 1260]]);
  assert.ok(schedule.crops.find((crop) => crop.key === "banana").varieties.every((variety) => variety.subtypeName !== "Vasai"));
});
