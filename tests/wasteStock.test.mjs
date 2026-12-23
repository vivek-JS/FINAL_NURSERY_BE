import test from "node:test";
import assert from "node:assert/strict";
import { isWasteStock } from "../utility/wasteStock.js";

test("waste label and फेकण्यासारखे remarks are not counted stock", () => {
  assert.equal(isWasteStock({ label: "waste" }), true);
  assert.equal(isWasteStock({ remarks: "Devgiri mix · फैकण्यासारखे · waste" }), true);
  assert.equal(isWasteStock({ remarks: "Rajgad mix · फेकण्यासारखे" }), true);
  assert.equal(isWasteStock({ label: "जुने Fresh", remarks: "Shivneri stock count" }), false);
  assert.equal(isWasteStock({ label: "10 cav gattu" }), false);
});
