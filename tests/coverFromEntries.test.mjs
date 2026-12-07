import assert from "node:assert/strict";
import test from "node:test";
import { coverSubtypeIds } from "../modules/sowingEntries/complementaryCover.js";
import {
  normalizeEntryPicks,
  picksMatchNeed,
  planEntryTakes,
} from "../modules/sowingEntries/coverFromEntriesMath.js";

test("entry picks merge by sowing and drop empty rows", () => {
  const picks = normalizeEntryPicks([
    { entryId: "a", plants: 200 },
    { entryId: "a", plants: 50 },
    { plants: 10 },
    { entryId: "b", plants: 0 },
  ]);
  assert.deepEqual(picks, [
    { entryId: "a", plants: 250 },
  ]);
});

test("a pick takes free excess and leaves plants already on the order", () => {
  const takes = planEntryTakes(
    [{ entryId: "e1", plants: 800 }],
    [{ entryId: "e1", requestNumber: "SR1", freePlants: 1000, excessPlants: 600 }]
  );
  assert.equal(takes[0].fromExcess, 600);
  assert.equal(takes[0].plants, 800);
  assert.equal(picksMatchNeed(takes, 800), true);
});

test("a Pandurang order can take GH 15 excess on the same plant", () => {
  const subtypes = [
    { _id: "pan", name: "Pandurang" },
    { _id: "gh", name: "GH 15" },
    { _id: "g9", name: "G9" },
  ];
  assert.deepEqual(coverSubtypeIds(subtypes, "pan"), ["pan", "gh"]);
  assert.deepEqual(coverSubtypeIds(subtypes, "gh"), ["pan", "gh"]);
  assert.deepEqual(coverSubtypeIds(subtypes, "g9"), ["g9"]);
  assert.deepEqual(coverSubtypeIds([{ _id: "pan", name: "Pandurang" }], "pan"), ["pan"]);
  assert.deepEqual(coverSubtypeIds([{ _id: "gh", name: "GH15" }], "gh"), ["gh"]);
  const taiwan = [
    { _id: "tw", name: "Taiwan" },
    { _id: "ght", name: "GH Taiwan" },
  ];
  assert.deepEqual(coverSubtypeIds(taiwan, "tw"), ["tw", "ght"]);
  assert.deepEqual(coverSubtypeIds(taiwan, "ght"), ["tw", "ght"]);
});

test("a pick above the free plants is refused", () => {
  assert.throws(
    () =>
      planEntryTakes([{ entryId: "e1", plants: 500 }], [
        { entryId: "e1", requestNumber: "SR1", freePlants: 200, excessPlants: 200 },
      ]),
    (err) => err.code === "INSUFFICIENT_ENTRY_EXCESS"
  );
});
