import test from "node:test";
import assert from "node:assert/strict";
import {
  foldSowingName,
  formatSowingCountQuestion,
  looksLikeSowingStockLead,
  parseSowingCountReply,
  parseSowingStockCommand,
  sowingCountIsLow,
  sowingNamesMatch,
} from "../services/whatsappSowingStock.service.js";

test("sowing names match Marathi and Latin", () => {
  assert.equal(sowingNamesMatch("kadha", "कढा"), true);
  assert.equal(sowingNamesMatch("कढा", "kadha"), true);
  assert.equal(sowingNamesMatch("pingat", "पिंगट"), true);
  assert.equal(sowingNamesMatch("pingat", "Ready pingat"), true);
  assert.equal(sowingNamesMatch("कढा", "पिंगट"), false);
  assert.ok(foldSowingName("कढा"));
});

test("stock commands cover sowing dates and banana batches", () => {
  assert.deepEqual(parseSowingStockCommand("मृत्यू कढा 26/11 500"), {
    action: "mortality",
    kind: "sowing",
    name: "कढा",
    dateIso: "2026-11-26",
    qty: 500,
  });
  assert.deepEqual(parseSowingStockCommand("जास्त kadha 26/11 1200"), {
    action: "excess",
    kind: "sowing",
    name: "kadha",
    dateIso: "2026-11-26",
    qty: 1200,
  });
  assert.equal(parseSowingStockCommand("जुने पिंगट 26/11 400").action, "old");
  assert.equal(parseSowingStockCommand("old pingat 26/11 400").kind, "sowing");
  assert.deepEqual(parseSowingStockCommand("मृत्यू पुरंदर 1601 500"), {
    action: "mortality",
    kind: "batch",
    shed: "पुरंदर",
    batchNumber: "RB 1601",
    qty: 500,
  });
  assert.equal(parseSowingStockCommand("जास्त पुरंदर 1601 1200").action, "excess");
  assert.equal(parseSowingStockCommand("जुने पुरंदर 1601 400").action, "old");
  assert.equal(parseSowingStockCommand("पुरंदर 1601 500"), null);
  assert.equal(parseSowingStockCommand("कढा 26/11 500"), null);
  assert.equal(looksLikeSowingStockLead("मृत्यू कढा"), true);
});

test("a sowing under 10 percent asks how many more or less", () => {
  assert.equal(sowingCountIsLow(99, 1000), true);
  assert.equal(sowingCountIsLow(100, 1000), false);
  assert.equal(sowingCountIsLow(0, 400), true);
  const text = formatSowingCountQuestion({
    label: "कढा 26/11",
    remaining: 80,
    action: "mortality",
    qty: 500,
  });
  assert.match(text, /या sowing मध्ये \*80\* पाहिजे होते/);
  assert.match(text, /जास्त रोपे दिसत आहेत का/);
  assert.match(text, /कमी असल्यास कमी किती/);
  assert.deepEqual(parseSowingCountReply("जास्त 200"), { kind: "excess", qty: 200 });
  assert.deepEqual(parseSowingCountReply("50 कमी"), { kind: "mortality", qty: 50 });
  assert.equal(parseSowingCountReply("बरोबर").kind, "same");
  assert.equal(parseSowingCountReply("मृत्यू कढा 26/11 500"), null);
});
