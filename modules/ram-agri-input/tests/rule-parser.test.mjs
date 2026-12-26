import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDigitsLine,
  detectCommand,
  parseOnboardBlock,
  parseSellBlock,
  parsePurchaseBlock,
  parseLineQtyEdit,
  isUnsupportedMediaType,
} from "../chat/rule-parser.js";

test("C01 Devanagari digits -> ASCII", () => {
  assert.equal(parseDigitsLine("पाच १२३"), "पाच 123");
});

test("C03 bag token normalized via sell line", () => {
  const d = parseSellBlock("SELL\nParty: x\nDAP - 10 बॅग\nPayment: cash");
  assert.equal(d.lines[0].unit, "BAG");
});

test("detectCommand CONFIRM होय", () => {
  assert.equal(detectCommand("होय").cmd, "CONFIRM");
});

test("parseSellBlock party and payment", () => {
  const d = parseSellBlock(`SELL
Party: 9876543210
Urea - 5 bag
Payment: udhari`);
  assert.equal(d.party, "9876543210");
  assert.equal(d.payMode, "udhari");
  assert.equal(d.lines.length, 1);
});

test("parsePurchaseBlock rate optional", () => {
  const d = parsePurchaseBlock(`PURCHASE
Party: Sup
DAP - 10 bag - 2450`);
  assert.equal(d.lines[0].rate, "2450");
});

test("C07 qty edit कर", () => {
  const e = parseLineQtyEdit("DAP 12 कर");
  assert.equal(e.qty, "12");
  assert.match(e.itemHint, /DAP/i);
});

test("C11 unsupported media", () => {
  assert.equal(isUnsupportedMediaType("image"), true);
  assert.equal(isUnsupportedMediaType("text"), false);
});

test("parseOnboardBlock", () => {
  const d = parseOnboardBlock(`ONBOARD
Role: buyer
Name: Ram
Village: Malegaon
Mobile: 9876543210`);
  assert.equal(d.fields.role, "buyer");
  assert.equal(d.fields.name, "Ram");
});