import test from "node:test";
import assert from "node:assert/strict";
import { canonicalNamedBucket } from "../modules/sowingEntries/leftoverSowing.service.js";
import {
  foldSowingName,
  formatSowingCountQuestion,
  looksLikeSowingRemainingUpdate,
  looksLikeSowingStockLead,
  parseSowingCountReply,
  parseSowingMoveCommand,
  parseSowingRemainingPick,
  parseSowingRemainingUpdate,
  parseSowingStockCommand,
  sowingCountIsLow,
  sowingNamesMatch,
} from "../services/secondaryHardeningDispatch/sowingStock.js";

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

test("update sets remaining; bare date qty stays null", () => {
  assert.deepEqual(parseSowingRemainingUpdate("update taiwan 26/11 400"), {
    action: "update",
    kind: "sowing",
    name: "taiwan",
    hint: "",
    dateIso: "2026-11-26",
    qty: 400,
  });
  assert.equal(parseSowingRemainingUpdate("अपडेट taiwan 26/11 0").qty, 0);
  assert.equal(parseSowingRemainingUpdate("set pandurang/15no 16/11 400").hint, "15no");
  assert.equal(parseSowingRemainingUpdate("set pandurang/15no 16/11 400").name, "pandurang");
  assert.deepEqual(parseSowingRemainingUpdate("u impact fresh 56000"), {
    action: "update",
    kind: "sowing",
    name: "impact",
    hint: "fresh",
    dateIso: "",
    qty: 56000,
  });
  assert.deepEqual(parseSowingRemainingUpdate("update impact fresh 56000"), {
    action: "update",
    kind: "sowing",
    name: "impact",
    hint: "fresh",
    dateIso: "",
    qty: 56000,
  });
  assert.deepEqual(parseSowingRemainingUpdate("update fresh impact 56000"), {
    action: "update",
    kind: "sowing",
    name: "impact",
    hint: "fresh",
    dateIso: "",
    qty: 56000,
  });
  assert.deepEqual(parseSowingRemainingUpdate("fresh impact 56000"), {
    action: "update",
    kind: "sowing",
    name: "impact",
    hint: "fresh",
    dateIso: "",
    qty: 56000,
  });
  assert.deepEqual(parseSowingRemainingUpdate("26/11 impact 56000"), {
    action: "update",
    kind: "sowing",
    name: "impact",
    hint: "",
    dateIso: "2026-11-26",
    qty: 56000,
  });
  // variety first + date = vehicle load, not update
  assert.equal(parseSowingRemainingUpdate("impact 26/11 56000"), null);
  assert.equal(
    looksLikeSowingRemainingUpdate(`Gh 15 नंबर 16/12 6800
RB तैवान 30/10 1600`),
    false
  );
  assert.equal(parseSowingRemainingUpdate("taiwan 26/11 400"), null);
  assert.equal(parseSowingRemainingUpdate("pandurang/15no 16/11 400"), null);
  assert.equal(parseSowingStockCommand("update taiwan 26/11 400"), null);
});

test("move jumbo requires lead and optional qty", () => {
  assert.deepEqual(parseSowingMoveCommand("move taiwan 26/11 mini-jumbo"), {
    action: "move",
    kind: "sowing",
    name: "taiwan",
    hint: "",
    dateIso: "2026-11-26",
    targetName: "Mini Jumbo",
    qty: null,
  });
  assert.equal(parseSowingMoveCommand("move taiwan 26/11 jumbo 5000").qty, 5000);
  assert.equal(parseSowingMoveCommand("move taiwan 26/11 jumbo 5000").targetName, "Jumbo");
  assert.equal(parseSowingMoveCommand("मूव्ह taiwan 26/11 mini jumbo").targetName, "Mini Jumbo");
  assert.equal(parseSowingMoveCommand("taiwan 26/11 mini-jumbo"), null);
  assert.equal(canonicalNamedBucket("मिनि जम्बो"), "Mini Jumbo");
  assert.equal(canonicalNamedBucket("jumbo"), "Jumbo");
});

test("sowing list pick 1-400 sets remaining target", () => {
  assert.deepEqual(parseSowingRemainingPick("1-400", 5), {
    picks: [{ index: 1, qty: 400 }],
  });
  assert.deepEqual(parseSowingRemainingPick("1 400", 5), {
    picks: [{ index: 1, qty: 400 }],
  });
  assert.deepEqual(parseSowingRemainingPick("1-400 2-200", 5), {
    picks: [
      { index: 1, qty: 400 },
      { index: 2, qty: 200 },
    ],
  });
  assert.match(parseSowingRemainingPick("1", 5).error, /1-400/);
  assert.match(parseSowingRemainingPick("9-100", 5).error, /9/);
});
