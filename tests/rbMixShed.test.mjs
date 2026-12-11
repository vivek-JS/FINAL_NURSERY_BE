import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateShedInwardQty,
  rbMixUsesKondhanaBucket,
} from "../services/whatsappHardeningLoadApply.service.js";

test("a named shed is not rewritten onto Kondhana", () => {
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "पुरंदर"), false);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "Purandar"), false);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "देवगिरी"), false);
});

test("Devgiri mix uses its 5000 and then goes negative", () => {
  const line = {
    secondaryInwardId: "devgiri-mix",
    batchId: "rb-mix",
    plants: 5000,
    allowNegativeStock: true,
  };
  const within = allocateShedInwardQty([line], 1500);
  assert.equal(within.short, 0);
  assert.equal(within.selections[0].plants, 1500);
  assert.equal(within.selections[0].allowNegativeStock, undefined);

  const over = allocateShedInwardQty([line], 6200);
  assert.equal(over.short, 0);
  assert.equal(over.selections.length, 1);
  assert.equal(over.selections[0].plants, 6200);
  assert.equal(over.selections[0].allowNegativeStock, true);

  const empty = allocateShedInwardQty([{ ...line, plants: -200 }], 800);
  assert.equal(empty.short, 0);
  assert.equal(empty.selections[0].plants, 800);
  assert.equal(empty.selections[0].allowNegativeStock, true);
});

test("Kondhana, or no shed, still uses the RB Mix Kondhana bucket", () => {
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", ""), true);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "कोंढाणा"), true);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "Kondhana"), true);
  assert.equal(rbMixUsesKondhanaBucket("RB 1811", "कोंढाणा"), false);
});
