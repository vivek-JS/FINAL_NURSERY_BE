import test from "node:test";
import assert from "node:assert/strict";
import { contentHash } from "../chat/inbound.js";

test("C09 C10 content hash stable", () => {
  const h1 = contentHash("9876543210", "SELL\nParty: a");
  const h2 = contentHash("9876543210", "SELL\nParty: a");
  assert.equal(h1, h2);
  const h3 = contentHash("9876543210", "different");
  assert.notEqual(h1, h3);
});