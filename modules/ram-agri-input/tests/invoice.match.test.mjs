import test from "node:test";
import assert from "node:assert/strict";
import {
  foldInvoiceText,
  invoiceNameScore,
  isoDateFromInvoice,
  labelsForItem,
  pickCloseMatch,
  rankRowsByTexts,
} from "../purchase/invoiceMatch.js";
import { normalizeInvoiceExtract } from "../llm/invoiceVision.js";

const catalog = [
  { _id: "1", code: "DAP001", name: "DAP", aliases: ["डीएपी", "DAP 50KG"] },
  { _id: "2", code: "UREA001", name: "Urea", aliases: ["युरिया", " यूरिया"] },
  { _id: "3", code: "NPK102626", name: "10:26:26", aliases: ["NPK"] },
  { _id: "4", code: "WHEATSEED", name: "Wheat seed", aliases: ["गहू बियाणे"] },
];

test("foldInvoiceText converts Devanagari digits and punctuation", () => {
  assert.equal(foldInvoiceText("DAP-50 / १०"), "dap 50 10");
});

test("invoiceNameScore exact alias and close typo", () => {
  assert.equal(invoiceNameScore("DAP", "DAP"), 1);
  assert.ok(invoiceNameScore("डीएपी", "डीएपी") === 1);
  assert.ok(invoiceNameScore("Ureaa", "Urea") >= 0.68);
  assert.ok(invoiceNameScore("DAP 50 KG BAG", "DAP") >= 0.86);
});

test("close match picks catalog item from bill wording", () => {
  const ranked = rankRowsByTexts("DAP 50KG", catalog, labelsForItem);
  const pick = pickCloseMatch(ranked);
  assert.equal(pick.match.row.code, "DAP001");
  assert.ok(["exact", "close"].includes(pick.kind));
});

test("unmatched bill line stays unmatched with suggestions", () => {
  const ranked = rankRowsByTexts("Unknown tonic", catalog, labelsForItem);
  const pick = pickCloseMatch(ranked);
  assert.equal(pick.match, null);
  assert.equal(pick.kind, "none");
});

test("isoDateFromInvoice accepts dmy and iso", () => {
  assert.equal(isoDateFromInvoice("28-12-2026"), "2026-12-28");
  assert.equal(isoDateFromInvoice("2026-12-28"), "2026-12-28");
});

test("normalizeInvoiceExtract fills rate from amount and skips blank rows", () => {
  const out = normalizeInvoiceExtract({
    invoiceNumber: "INV-9",
    supplierName: "Sharma",
    lines: [
      { name: "DAP", quantity: 10, amount: 2500, rate: 0 },
      { name: "", quantity: 1, rate: 10 },
    ],
  });
  assert.equal(out.invoiceNumber, "INV-9");
  assert.equal(out.lines.length, 1);
  assert.equal(out.lines[0].rate, 250);
});
