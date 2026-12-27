import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDigitsLine,
  detectCommand,
  parseOnboardBlock,
  parseSellBlock,
  parsePurchaseBlock,
  parseReceiveBlock,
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

test("parsePurchaseBlock invoice delivery rate expiry", () => {
  const d = parsePurchaseBlock(`PURCHASE
Merchant: Sup
Invoice: INV-19
Delivery: 28-12-2026
DAP - 10 bag - 2450 - 31-12-2027`);
  assert.equal(d.party, "Sup");
  assert.equal(d.invoiceNo, "INV-19");
  assert.equal(d.deliveryDate, "28-12-2026");
  assert.equal(d.lines[0].rate, "2450");
  assert.equal(d.lines[0].expiry, "31-12-2027");
  assert.equal(d.lines[0].batchNo, "");
});

test("parsePurchaseBlock optional batch number", () => {
  const d = parsePurchaseBlock(`PURCHASE
Merchant: Sup
Invoice: INV-19
Delivery: 28-12-2026
DAP - 10 bag - 2450 - 31-12-2027 - LOT-77`);
  assert.equal(d.lines[0].batchNo, "LOT-77");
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

test("detectCommand RECEIVE माल आला", () => {
  assert.equal(detectCommand("RECEIVE").cmd, "RECEIVE");
  assert.equal(detectCommand("माल आला PO-FY2526-000001").cmd, "RECEIVE");
});

test("parseReceiveBlock po and invoice", () => {
  const a = parseReceiveBlock("RECEIVE\nPO: PO-FY2526-000001");
  assert.equal(a.poNo, "PO-FY2526-000001");
  const b = parseReceiveBlock("माल आला invoice INV-19");
  assert.equal(b.invoiceNo, "INV-19");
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