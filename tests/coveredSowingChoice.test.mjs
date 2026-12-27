import test from "node:test";
import assert from "node:assert/strict";
import {
  batchesOnSowingDateForLine,
  coverChoiceHasCounts,
  coveredSowingDateDecision,
  formatCoverSowingChoiceReply,
  compareSowingList,
  sowingDaysComplete,
  pickSowingsForList,
  sowingReadyForList,
  sowingShownOnList,
  sowingVarietyQtyError,
  sowingExpectedQtyError,
  takeFromBatches,
  varietyQtyMatchesVehicle,
  loadedByRowFromDispatch,
  varietyLooseMatch,
} from "../services/secondaryHardeningDispatch/logic.js";

const covered = [
  { batchId: "b-order", sowingDate: "2026-11-12", availablePlants: 20000 },
];

test("covered sowing date fills without asking", () => {
  const decision = coveredSowingDateDecision({
    pickDateIso: "2026-11-12",
    want: 18000,
    datedBatches: [{ batchId: "b-order", availablePlants: 20000 }],
    covered,
    loadedByBatch: new Map(),
  });
  assert.equal(decision.action, "fill");
});

test("GH15 and Pandurang match as the same variety (name only)", () => {
  assert.equal(varietyLooseMatch("GH15", "Pandurang"), true);
  assert.equal(varietyLooseMatch("Pandurang", "gh15"), true);
  assert.equal(varietyLooseMatch("15no", "पांडुरंग"), true);
  assert.equal(varietyLooseMatch("GH 15", "pandurang"), true);
  assert.equal(varietyLooseMatch("GH15", "Bhujang"), false);
  assert.equal(varietyLooseMatch("15", "Pandurang"), false);
  assert.equal(varietyLooseMatch("15-नंबर", "Pandurang"), true);
  assert.equal(varietyLooseMatch("RB 15 नंबर", "Pandurang"), true);
  assert.equal(varietyLooseMatch("RB15", "Pandurang"), true);
  assert.equal(varietyLooseMatch("15 नंबर", "GH15"), true);
  assert.equal(varietyLooseMatch("GH Taiwan", "Taiwan"), true);
  assert.equal(varietyLooseMatch("Taiwan", "तैवान"), true);
  assert.equal(varietyLooseMatch("Taiwan", "तायवान"), true);
  assert.equal(varietyLooseMatch("Taiwan", "ताईवान"), true);
  assert.equal(varietyLooseMatch("GH Taiwan", "तैवान"), true);
});

test("Pandurang date pick falls back to GH15 ready on that day", () => {
  const pool = [
    { batchId: "gh", sowingDate: "04-12-2026", subtypeName: "GH15", availablePlants: 13000 },
    { batchId: "own", sowingDate: "24-11-2026", subtypeName: "Pandurang", availablePlants: 10000 },
  ];
  const dated = batchesOnSowingDateForLine(pool, "2026-12-04", false);
  assert.equal(dated.length, 1);
  assert.equal(dated[0].batchId, "gh");
  const ghOnly = batchesOnSowingDateForLine(pool, "2026-12-04", true);
  assert.equal(ghOnly[0].batchId, "gh");
  const ownDay = batchesOnSowingDateForLine(pool, "2026-11-24", false);
  assert.equal(ownDay[0].batchId, "own");
});

test("a missing cover count is not treated as zero plants", () => {
  assert.equal(coverChoiceHasCounts({}), false);
  assert.equal(coverChoiceHasCounts({ typedAvailable: 10140, want: 5600 }), false);
  assert.equal(
    coverChoiceHasCounts({ typedAvailable: 0, want: 5600, coveredAvailable: 34800 }),
    true
  );
  assert.equal(
    coverChoiceHasCounts({ typedAvailable: 10140, want: 5600, coveredAvailable: 34800 }),
    true
  );
});

test("a different day with enough plants asks, and option 2 can refill after unload", () => {
  const decision = coveredSowingDateDecision({
    pickDateIso: "2026-11-19",
    want: 18000,
    datedBatches: [{ batchId: "b-typed", availablePlants: 18000 }],
    covered: [{ batchId: "b-order", sowingDate: "12-11-2026", availablePlants: 2000 }],
    loadedByBatch: new Map([["b-order", 16000]]),
  });
  assert.equal(decision.action, "ask");
  assert.equal(decision.coveredAvailable, 18000);
  const text = formatCoverSowingChoiceReply({
    transportId: "1520",
    crop: "simbha",
    decision,
  });
  assert.match(text, /ही ऑर्डरची sowing 12\/11 ची होती/);
  assert.match(text, /वरील sowing \(19\/11\) मधून द्यायची आहे का/);
  assert.match(text, /1 होय — 19\/11 मधून 18,000 भरतो/);
  assert.match(text, /2 नाही — गाडी खाली करून 12\/11 मधून भरतो/);
});

test("a short named sowing still asks, and option 1 does not promise the fill", () => {
  const decision = coveredSowingDateDecision({
    pickDateIso: "2026-12-01",
    want: 18000,
    datedBatches: [{ batchId: "b-typed", availablePlants: 10000 }],
    covered: [{ batchId: "b-order", sowingDate: "19-11-2026", availablePlants: 64000 }],
    loadedByBatch: new Map(),
  });
  assert.equal(decision.action, "ask");
  const text = formatCoverSowingChoiceReply({
    transportId: "1520",
    crop: "simbha",
    decision,
  });
  assert.equal(
    text,
    [
      "TID 1520",
      "simbha",
      "ही ऑर्डरची sowing 19/11 ची होती.",
      "तरी वरील sowing (1/12) मधून द्यायची आहे का?",
      "1 होय — 1/12 वर 10,000 रोपे आहेत, 18,000 पुरे नाहीत",
      "2 नाही — गाडी खाली करून 19/11 मधून भरतो",
    ].join("\n")
  );
});

test("option 2 stays closed when the order sowing cannot supply the qty", () => {
  const decision = coveredSowingDateDecision({
    pickDateIso: "2026-11-19",
    want: 18000,
    datedBatches: [{ batchId: "b-typed", availablePlants: 18000 }],
    covered: [{ batchId: "b-order", sowingDate: "2026-11-12", availablePlants: 4000 }],
    loadedByBatch: new Map(),
  });
  assert.equal(decision.action, "ask");
  assert.equal(decision.coveredAvailable, 4000);
  const text = formatCoverSowingChoiceReply({
    transportId: "1520",
    crop: "simbha",
    decision,
  });
  assert.match(text, /4,000 रोपे आहेत, 18,000 पुरे नाहीत/);
  assert.doesNotMatch(text, /गाडी खाली करून/);
});

test("a short sowing still takes the full increase and goes minus", () => {
  const short = takeFromBatches([{ batchId: "b1", availablePlants: 100 }], 1000);
  assert.equal(short.ok, true);
  assert.deepEqual(short.selections, [{ batchId: "b1", plants: 1000 }]);

  const empty = takeFromBatches([{ batchId: "b-minus", availablePlants: -400 }], 250);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.selections, [{ batchId: "b-minus", plants: 250 }]);

  const mixed = takeFromBatches(
    [
      { batchId: "full", availablePlants: 300 },
      { batchId: "tail", availablePlants: 50 },
    ],
    500
  );
  assert.deepEqual(mixed.selections, [
    { batchId: "full", plants: 300 },
    { batchId: "tail", plants: 200 },
  ]);
});

test("W-46 28/11 1270 matches only the vehicle that still needs 1270", () => {
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 1270, need: 1270, want: 1270, dated: true, hasDateSowing: true }),
    true
  );
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 2100, need: 2100, want: 1270, dated: true, hasDateSowing: true }),
    false
  );
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 1270, need: 1270, want: 1270, dated: true, hasDateSowing: false }),
    false
  );
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 2400, need: 2400, want: 2400, dated: false }),
    true
  );
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 2500, need: 2900, want: 2900, dated: false }),
    false,
    "partial load must not match typed full need"
  );
  assert.equal(
    varietyQtyMatchesVehicle({ remaining: 2500, need: 2900, want: 2500, dated: false }),
    true
  );
});

test("multi order lines on one plant row sum shed-loaded for remaining", () => {
  const map = loadedByRowFromDispatch({
    plantsDetails: [{ plantId: "banana" }],
    orderDispatchDetails: [
      { dispatchQuantity: 400, shedLoadedQuantity: 400 },
      { dispatchQuantity: 2500, shedLoadedQuantity: 400 },
    ],
  });
  assert.equal(map.get(0), 800);
});

test("banana order lines stay off the papaya row when plantRowIndex is missing", () => {
  const plantOf = new Map([
    ["b1", { plantId: "banana", subTypeId: "g9" }],
    ["b2", { plantId: "banana", subTypeId: "g9" }],
    ["p1", { plantId: "papaya", subTypeId: "pandurang" }],
  ]);
  const map = loadedByRowFromDispatch(
    {
      plantsDetails: [
        { plantId: "banana", subTypeId: "g9", quantity: 14700 },
        { plantId: "papaya", subTypeId: "pandurang", quantity: 1750 },
      ],
      orderDispatchDetails: [
        { orderId: "b1", shedLoadedQuantity: 2500 },
        { orderId: "b2", shedLoadedQuantity: 1500 },
        { orderId: "p1", shedLoadedQuantity: 0 },
      ],
    },
    plantOf
  );
  assert.equal(map.get(0), 4000);
  assert.equal(map.get(1) || 0, 0);
});

test("a hyphen quantity that misses the variety is a Marathi error", () => {
  const miss = sowingVarietyQtyError(
    [{ index: 4, qty: 5000, explicit: true, crop: "Papaya · W-46" }],
    1270
  );
  assert.match(miss, /W-46 चे प्रमाण जुळत नाही/);
  assert.match(miss, /1,270/);
  assert.match(miss, /4-5000/);

  const split = sowingVarietyQtyError(
    [
      { index: 2, qty: 3000, explicit: true, crop: "Watermelon · Impact" },
      { index: 4, qty: 15000, explicit: true, crop: "Watermelon · Impact" },
    ],
    18000
  );
  assert.equal(split, "");

  const full = sowingVarietyQtyError(
    [{ index: 3, qty: 1270, explicit: false, crop: "Papaya · W-46" }],
    1270
  );
  assert.equal(full, "");

  const partial = sowingVarietyQtyError(
    [{ index: 4, qty: 2400, explicit: true, crop: "Watermelon · Impact" }],
    18142
  );
  assert.equal(partial, "");
});

test("after variety+qty ask, hyphen picks must match the expected qty", () => {
  const short = sowingExpectedQtyError(
    [{ index: 1, qty: 2000, explicit: true, crop: "Papaya · Pandurang" }],
    4300,
    4300
  );
  assert.match(short, /हवे \*4,300\*/);
  assert.match(short, /1-2000/);

  const splitOk = sowingExpectedQtyError(
    [
      { index: 1, qty: 200, explicit: true, crop: "Papaya · Pandurang" },
      { index: 3, qty: 4100, explicit: true, crop: "Papaya · Pandurang" },
    ],
    4300,
    4300
  );
  assert.equal(splitOk, "");

  const bareAll = sowingExpectedQtyError(
    [{ index: 1, qty: 4300, explicit: false, crop: "Papaya · Pandurang" }],
    4300,
    4300
  );
  assert.equal(bareAll, "");

  const capped = sowingExpectedQtyError(
    [{ index: 1, qty: 4000, explicit: true, crop: "Papaya · Pandurang" }],
    4300,
    4000
  );
  assert.equal(capped, "");
});

test("sowing list waits 30 days for papaya, 15 for watermelon, 10 for muskmelon", () => {
  const now = new Date("2026-12-11T04:00:00.000Z");
  assert.equal(sowingDaysComplete("04-12-2026", now), 7);
  assert.equal(sowingDaysComplete("2026-12-04", now), 7);
  assert.equal(sowingReadyForList("Papaya", "04-12-2026", now), false);
  assert.equal(sowingReadyForList("Papaya", "11-11-2026", now), true);
  assert.equal(sowingReadyForList("Papaya", "12-11-2026", now), false);
  assert.equal(sowingReadyForList("Watermelon", "26-11-2026", now), true);
  assert.equal(sowingReadyForList("Watermelon", "27-11-2026", now), false);
  assert.equal(sowingReadyForList("Muskmelon", "01-12-2026", now), true);
  assert.equal(sowingReadyForList("खरबूज", "02-12-2026", now), false);
  assert.equal(sowingReadyForList("Banana", "04-12-2026", now), true);
  const justAfterMidnightIst = new Date("2026-12-10T20:00:00.000Z");
  assert.equal(sowingDaysComplete("04-12-2026", justAfterMidnightIst), 7);
});

test("named sowings stay on the list and old is first, then dates ascend", () => {
  const now = new Date("2026-12-11T04:00:00.000Z");
  const mini = { sowingName: "Mini Jumbo", sowingDate: "24-11-2026" };
  const regular = { sowingName: "Regular RB", sowingDate: "24-11-2026" };
  const young = { sowingName: "", sowingDate: "04-12-2026" };
  const older = { sowingName: "", sowingDate: "03-11-2026" };
  const old = { sowingName: "Old/June", sowingDate: "09-12-2026", oldBatch: true };
  const blank = { sowingName: "", sowingDate: "" };
  assert.equal(sowingShownOnList("Papaya", mini, now), true);
  assert.equal(sowingShownOnList("Papaya", regular, now), true);
  assert.equal(sowingShownOnList("Papaya", young, now), false);
  assert.equal(sowingShownOnList("Papaya", older, now), true);
  assert.equal(sowingShownOnList("Watermelon", blank, now), true);
  assert.equal(
    sowingShownOnList("Papaya", { subtypeName: "GH15", sowingName: "Fresh", sowingDate: "04-12-2026" }, now),
    true
  );
  assert.equal(
    sowingShownOnList("Papaya", { subtypeName: "Pandurang", sowingName: "", sowingDate: "04-12-2026" }, now),
    false
  );
  const onlyYoung = [
    { sowingName: "", sowingDate: "28-11-2026", availablePlants: 6960 },
    { sowingName: "", sowingDate: "28-11-2026", availablePlants: 9180 },
  ];
  assert.deepEqual(
    pickSowingsForList("Papaya", onlyYoung, now).map((row) => row.availablePlants),
    [6960, 9180]
  );
  const withOlder = [
    ...onlyYoung,
    { sowingName: "", sowingDate: "03-11-2026", availablePlants: 4000 },
  ];
  assert.deepEqual(
    pickSowingsForList("Papaya", withOlder, now).map((row) => row.sowingDate),
    ["03-11-2026"]
  );

  const ordered = [regular, young, older, mini, old, blank].sort(compareSowingList);
  assert.deepEqual(
    ordered.map((row) => row.sowingName || row.sowingDate),
    ["Old/June", "03-11-2026", "Regular RB", "Mini Jumbo", "04-12-2026", ""]
  );
});
