import test from "node:test";
import assert from "node:assert/strict";
import {
  dispatchLoadSubtypeIds,
  dispatchVarietyLabel,
  keepDispatchLoadEntry,
  shedLabelWithVariety,
} from "../services/dispatchLoadEntries.js";

const subtypes = [
  { _id: "pan", name: "Pandurang" },
  { _id: "gh", name: "GH15" },
  { _id: "g9", name: "G9" },
];

const ctx = { subtypeId: "pan", subtypes };

test("the load row label names Pandurang and received GH 15", () => {
  assert.equal(dispatchVarietyLabel({ subtypeName: "GH15", readyPlants: true }), "GH ready");
  assert.equal(dispatchVarietyLabel({ subtypeName: "Pandurang" }), "Pandurang");
  assert.equal(
    dispatchVarietyLabel({ subtypeName: "GH Taiwan", readyPlants: true }),
    "GH ready"
  );
  assert.equal(
    shedLabelWithVariety({ shedName: "Vishalgad", subtypeName: "GH15", readyPlants: true }),
    "Vishalgad · GH ready"
  );
});

test("a Pandurang load reads Pandurang and GH 15", () => {
  assert.deepEqual(dispatchLoadSubtypeIds(subtypes, "pan"), ["pan", "gh"]);
  assert.deepEqual(dispatchLoadSubtypeIds(subtypes, "g9"), ["g9"]);
  assert.deepEqual(dispatchLoadSubtypeIds([{ _id: "pan", name: "Pandurang" }], "pan"), ["pan"]);
});

test("a Taiwan load reads Taiwan and GH Taiwan", () => {
  const rows = [
    { _id: "tw", name: "Taiwan" },
    { _id: "ght", name: "GH Taiwan" },
  ];
  assert.deepEqual(dispatchLoadSubtypeIds(rows, "tw"), ["tw", "ght"]);
  assert.deepEqual(dispatchLoadSubtypeIds(rows, "ght"), ["ght", "tw"]);
  assert.equal(
    keepDispatchLoadEntry(
      { subtypeId: "ght", readyPlants: true, readyPlantsReceived: true },
      { subtypeId: "tw", subtypes: rows }
    ),
    true
  );
});

test("a GH 15 load reads GH 15 and Pandurang", () => {
  assert.deepEqual(dispatchLoadSubtypeIds(subtypes, "gh"), ["gh", "pan"]);
  assert.deepEqual(dispatchLoadSubtypeIds([{ _id: "gh", name: "GH15" }], "gh"), ["gh"]);
});

test("a Pandurang load can send Pandurang and GH sowings, pending stays off", () => {
  assert.equal(keepDispatchLoadEntry({ subtypeId: "pan", readyPlants: false }, ctx), true);
  assert.equal(keepDispatchLoadEntry({ subtypeId: "gh", readyPlants: false }, ctx), true);
  assert.equal(
    keepDispatchLoadEntry({ subtypeId: "gh", readyPlants: true, readyPlantsReceived: true }, ctx),
    true
  );
  assert.equal(
    keepDispatchLoadEntry({ subtypeId: "gh", readyPlants: true, readyPlantsReceived: false }, ctx),
    false
  );
  assert.equal(
    keepDispatchLoadEntry({ subtypeId: "pan", readyPlants: true, readyPlantsReceived: false }, ctx),
    false
  );
  assert.equal(keepDispatchLoadEntry({ subtypeId: "g9", readyPlants: false }, ctx), false);
});

test("a GH 15 load keeps its sowings and Pandurang sowings", () => {
  const ghCtx = { subtypeId: "gh", subtypes };
  assert.equal(keepDispatchLoadEntry({ subtypeId: "gh", readyPlants: false }, ghCtx), true);
  assert.equal(keepDispatchLoadEntry({ subtypeId: "pan", readyPlants: false }, ghCtx), true);
  assert.equal(
    keepDispatchLoadEntry({ subtypeId: "pan", readyPlants: true, readyPlantsReceived: true }, ghCtx),
    true
  );
  assert.equal(
    keepDispatchLoadEntry({ subtypeId: "pan", readyPlants: true, readyPlantsReceived: false }, ghCtx),
    false
  );
  assert.equal(keepDispatchLoadEntry({ subtypeId: "g9", readyPlants: false }, ghCtx), false);
});
