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

test("LLM schema accepts RECEIVE poNo", () => {
  const v = validateLlmExtract({ intent: "RECEIVE", poNo: "PO-FY2526-000001", invoiceNo: "INV-19" });
  assert.equal(v.ok, true);
  assert.equal(v.value.intent, "RECEIVE");
  assert.equal(v.value.poNo, "PO-FY2526-000001");
});

test("LLM schema accepts purchase invoice fields", () => {
  const v = validateLlmExtract({
    intent: "PURCHASE",
    party: "Patil Traders",
    invoiceNo: "A-100",
    deliveryDate: "28-12-2026",
    lines: [{ name: "DAP", qty: "10", unit: "bag", rate: "2450", expiry: "2027-12-31" }],
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.invoiceNo, "A-100");
  assert.equal(v.value.lines[0].rate, "2450");
  assert.equal(v.value.lines[0].expiry, "2027-12-31");
});