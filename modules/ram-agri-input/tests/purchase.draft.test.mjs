import test from "node:test";
import assert from "node:assert/strict";
import {
  assignPurchaseBatchNos,
  normalizePurchaseDraft,
  parseAgriDate,
  purchaseMissingFields,
  resolvePurchaseBatchNo,
  formatReceiveSummary,
} from "../purchase/purchase.service.js";

test("purchase draft requires merchant invoice delivery item rate expiry", () => {
  const miss = purchaseMissingFields({ type: "purchase", lines: [] });
  assert.ok(miss.includes("merchant name"));
  assert.ok(miss.includes("invoice number"));
  assert.ok(miss.includes("delivery date"));
  assert.ok(miss.includes("item list"));
});

test("normalizePurchaseDraft maps web payload", () => {
  const d = normalizePurchaseDraft({
    supplierId: "abc",
    party: "Patil",
    invoiceNo: "INV-1",
    deliveryDate: "2026-12-28",
    lines: [{ itemId: "i1", name: "DAP", qty: 10, pack: "BAG", rate: 2450, expiry: "2027-12-31", batchNo: "LOT-9" }],
  });
  assert.equal(d.invoiceNo, "INV-1");
  assert.equal(d.lines[0].unit, "BAG");
  assert.equal(d.lines[0].rate, "2450");
  assert.equal(d.lines[0].batchNo, "LOT-9");
});

test("blank batch becomes AUTO date invoice line", () => {
  assert.equal(resolvePurchaseBatchNo("LOT-A", { date: "2026-12-28", invoiceNo: "INV-1", lineIndex: 0 }), "LOT-A");
  assert.equal(
    resolvePurchaseBatchNo("", { date: "2026-12-28", poNo: "PO-FY2526-000001", lineIndex: 1 }),
    "AUTO-20261228-PO-FY2526-000001-L2"
  );
  const lines = assignPurchaseBatchNos([{ batchNo: "" }, { batchNo: "B2" }], {
    date: "2026-12-28",
    invoiceNo: "INV-1",
  });
  assert.equal(lines[0].batchNo, "AUTO-20261228-INV-1-L1");
  assert.equal(lines[1].batchNo, "B2");
});

test("formatReceiveSummary includes batch and receive prompt", () => {
  const text = formatReceiveSummary({
    no: "PO-1",
    supplierName: "Patil",
    invoiceNo: "INV-1",
    total: 24500,
    lines: [{ itemName: "DAP", qty: 10, pack: "BAG", batchNo: "LOT-9", expiry: "2027-12-31" }],
  });
  assert.match(text, /PO-1/);
  assert.match(text, /LOT-9/);
  assert.match(text, /माल आला/);
});

test("parseAgriDate accepts iso and dmy", () => {
  assert.equal(parseAgriDate("2026-12-28").getDate(), 28);
  assert.equal(parseAgriDate("28-12-2026").getMonth(), 11);
});
