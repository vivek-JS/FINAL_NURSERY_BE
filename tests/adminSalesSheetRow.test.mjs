import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSalesSheetRow,
  buildSalesSheetTotalsRow,
  formatSalesSheetDeliveryBatch,
  formatSalesSheetDeliveryShed,
  formatSalesSheetGeneratedDc,
  SALES_SHEET_COLUMNS,
} from "../utility/adminSalesSheetRow.js";

test("sales sheet columns include delivery batch and shed after Batch", () => {
  const keys = SALES_SHEET_COLUMNS.map((c) => c.key);
  assert.ok(keys.includes("deliveryBatch"));
  assert.ok(keys.includes("deliveryShed"));
  assert.equal(keys.indexOf("deliveryBatch"), keys.indexOf("batch") + 1);
  assert.equal(keys.indexOf("deliveryShed"), keys.indexOf("deliveryBatch") + 1);
});

test("delivery batch and shed from deliveryCompleteBatch snapshot", () => {
  const order = {
    deliveryCompleteBatch: {
      batchNumber: "SB-D-PRATAPGA-SB-OLD",
      pollyhouse: "Pratapgad",
    },
    batchNumber: "legacy-lot",
  };
  assert.equal(formatSalesSheetDeliveryBatch(order), "SB-D-PRATAPGA-SB-OLD");
  assert.equal(formatSalesSheetDeliveryShed(order), "Pratapgad");
  const row = buildSalesSheetRow(order, {});
  assert.equal(row.deliveryBatch, "SB-D-PRATAPGA-SB-OLD");
  assert.equal(row.deliveryShed, "Pratapgad");
});

test("sales sheet leads with order id, generated DC, and transport id", () => {
  const keys = SALES_SHEET_COLUMNS.map((c) => c.key);
  assert.equal(keys[1], "orderId");
  assert.equal(keys[2], "systemDc");
  assert.equal(keys[3], "dispatchDate");
  assert.equal(keys[4], "transportId");
  assert.equal(
    SALES_SHEET_COLUMNS.find((c) => c.key === "orderId")?.label,
    "Order ID"
  );
  assert.equal(SALES_SHEET_COLUMNS.find((c) => c.key === "systemDc")?.label, "DC");
  assert.ok(!keys.includes("bookingNo"));
  assert.ok(!keys.includes("delDate"));
  assert.ok(!keys.includes("originalDelDate"));
});

test("booking date, dispatch date, and dispatched qty replace delivery dates", () => {
  const keys = SALES_SHEET_COLUMNS.map((c) => c.key);
  const variety = keys.indexOf("variety");
  assert.equal(keys[variety + 1], "bookingDate");
  assert.equal(keys[variety + 2], "dispatchedQty");
  assert.equal(
    SALES_SHEET_COLUMNS.find((c) => c.key === "dispatchedQty")?.label,
    "Dispatched Qty"
  );
});

test("row uses generated DC, transport id, booking date, and dispatched qty", () => {
  const order = {
    _id: "order-1",
    orderId: 640,
    orderBookingDate: "2026-11-18T18:30:00.000Z",
    officialDeliveryChallanNumber: "DC-120",
    deliveryChallanInvoiceNumber: "MANUAL-9",
    numberOfPlants: 100,
    dispatch: {
      dispatchId: "dispatch-1",
      quantity: 80,
      date: "2026-11-20T04:30:00.000Z",
    },
  };
  assert.equal(formatSalesSheetGeneratedDc(order), "DC-120");
  assert.equal(
    formatSalesSheetGeneratedDc({
      deliveryChallanInvoiceNumber: "R640",
      dispatch: { invoiceNumber: "R641" },
    }),
    "R641"
  );
  assert.equal(
    formatSalesSheetGeneratedDc({ deliveryChallanInvoiceNumber: "R640" }),
    "R640"
  );
  const row = buildSalesSheetRow(order, {
    transportByDispatchId: new Map([["dispatch-1", "T-44"]]),
  });
  assert.equal(row.orderId, 640);
  assert.equal(row.systemDc, "DC-120");
  assert.equal(row.transportId, "T-44");
  assert.equal(row.bookingDate, "19-11-2026");
  assert.equal(row.dispatchDate, "20-11-2026");
  assert.equal(row.dispatchedQty, 80);
  assert.equal(row.manualDc, "MANUAL-9");
  assert.equal(row.delDate, undefined);
  assert.equal(row.originalDelDate, undefined);
});

test("buildSalesSheetTotalsRow sums qty and amount columns", () => {
  const totals = buildSalesSheetTotalsRow([
    { issuePlantQty: 100, dispatchedQty: 90, invAmount: 5000, total: 5200 },
    { issuePlantQty: 50, dispatchedQty: 40, invAmount: 2500, total: 2600 },
  ]);
  assert.equal(totals.customerName, "Total");
  assert.equal(totals.srNo, "");
  assert.equal(totals.issuePlantQty, 150);
  assert.equal(totals.dispatchedQty, 130);
  assert.equal(totals.invAmount, 7500);
  assert.equal(totals.total, 7800);
});
