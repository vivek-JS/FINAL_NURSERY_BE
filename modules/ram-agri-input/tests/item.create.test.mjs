import test from "node:test";
import assert from "node:assert/strict";
import { itemCreateMissing, normalizeItemPayload } from "../item/item.service.js";

test("normalizeItemPayload uppercases code and pack", () => {
  const p = normalizeItemPayload({
    code: " dap 001 ",
    name: "DAP",
    category: "fertilizer",
    packs: [{ name: "bag", baseQty: "50" }],
    aliases: "डीएपी, dap",
  });
  assert.equal(p.code, "DAP001");
  assert.equal(p.category, "FERTILIZER");
  assert.equal(p.packs[0].name, "BAG");
  assert.deepEqual(p.aliases, ["डीएपी", "dap"]);
});

test("itemCreateMissing requires code name category pack qty", () => {
  const miss = itemCreateMissing(normalizeItemPayload({}));
  assert.ok(miss.includes("code"));
  assert.ok(miss.includes("name"));
  assert.ok(miss.includes("category"));
  assert.ok(miss.includes("pack"));
});
