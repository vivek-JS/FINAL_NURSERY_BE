import test from "node:test";
import assert from "node:assert/strict";
import { validateLlmExtract } from "../llm/schemas.js";

test("LLM schema rejects bad intent", () => {
  assert.equal(validateLlmExtract({ intent: "HACK" }).ok, false);
});

test("LLM schema accepts sell shape", () => {
  const v = validateLlmExtract({
    intent: "SELL",
    party: "Ram",
    lines: [{ name: "DAP", qty: "10", unit: "bag" }],
    payMode: "cash",
    unclear: [],
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.intent, "SELL");
});