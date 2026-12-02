import test from "node:test";
import assert from "node:assert/strict";
import { sowingEntriesRelevanceFilter } from "./listSowingEntries.controller.js";

test("current sowing table hides entries marked old", () => {
  assert.deepEqual(sowingEntriesRelevanceFilter({}), { isIrrelevant: { $ne: true } });
});

test("isOld=1 returns only sowings marked old", () => {
  assert.deepEqual(sowingEntriesRelevanceFilter({ isOld: "1" }), { isIrrelevant: true });
});
