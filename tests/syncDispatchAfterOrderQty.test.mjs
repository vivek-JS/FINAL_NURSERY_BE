import test from "node:test";
import assert from "node:assert/strict";
import { lineNeedsShedWork } from "../services/syncDispatchAfterOrderQty.service.js";

test("a loaded line that matches the new count stays put", () => {
  assert.equal(lineNeedsShedWork(10000, 10000), false);
  assert.equal(lineNeedsShedWork(0, 10000), false);
});

test("a short loaded line needs more plants", () => {
  assert.equal(lineNeedsShedWork(12000, 17000), true);
});

test("a line with plants still on it after the order shrinks needs a remove", () => {
  assert.equal(lineNeedsShedWork(17095, 12095), true);
});
