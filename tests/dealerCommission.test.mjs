import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeOrderCommissionMetrics,
  ACTUAL_COMMISSION_STATUSES,
  EXPECTED_COMMISSION_STATUSES,
  orderQualifiesForExpectedCommission,
  COMMISSION_REVENUE_STATUSES,
  splitCommissionAmount,
  getCommissionRateForOrder,
  getBilledNetPlants,
  isDealerUser,
  buildCommissionSheet,
} from "../services/dealerCommission.service.js";

const plantNames = new Map([["plant1", "Banana"]]);
const subtypeNames = new Map([["st1", "G9"]]);
const ratesMap = new Map([["plant1_st1", 1]]);

function baseOrder(overrides = {}) {
  return {
    orderId: 252601799,
    orderStatus: "COMPLETED",
    numberOfPlants: 100,
    additionalPlants: 0,
    remainingPlants: 0,
    returnedPlants: 0,
    damagedPlants: 0,
    rate: 10,
    plantName: "plant1",
    plantSubtype: "st1",
    payment: [{ paymentStatus: "COLLECTED", paidAmount: 1000 }],
    orderPaymentStatus: "COMPLETED",
    paymentCompleted: true,
    dispatchHistory: [],
    orderFor: { name: "Kiran chaudhari", village: "Abit Khind" },
    farmer: null,
    ...overrides,
  };
}

describe("dealerCommission", () => {
  it("recognizes actual commission only on COMPLETED / PARTIALLY_COMPLETED", () => {
    assert.ok(ACTUAL_COMMISSION_STATUSES.has("COMPLETED"));
    assert.ok(ACTUAL_COMMISSION_STATUSES.has("PARTIALLY_COMPLETED"));
    assert.ok(!ACTUAL_COMMISSION_STATUSES.has("DISPATCHED"));
    assert.ok(!ACTUAL_COMMISSION_STATUSES.has("READY_FOR_DISPATCH"));
    assert.equal(COMMISSION_REVENUE_STATUSES, ACTUAL_COMMISSION_STATUSES);
  });

  it("expected commission from ACCEPTED through dispatch and complete (billed net qty)", () => {
    assert.ok(EXPECTED_COMMISSION_STATUSES.has("ACCEPTED"));
    assert.ok(EXPECTED_COMMISSION_STATUSES.has("READY_FOR_DISPATCH"));
    assert.ok(EXPECTED_COMMISSION_STATUSES.has("DISPATCHED"));
    assert.ok(EXPECTED_COMMISSION_STATUSES.has("COMPLETED"));
    assert.ok(!EXPECTED_COMMISSION_STATUSES.has("PENDING"));
    assert.ok(orderQualifiesForExpectedCommission({ orderStatus: "DISPATCHED" }));
    assert.ok(!orderQualifiesForExpectedCommission({ orderStatus: "PENDING" }));
  });

  it("counts positive actual commission for fully completed, paid order", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder(),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.dispatched, 100);
    assert.equal(metrics.finalPlants, 100);
    assert.equal(metrics.actualCommission, 100);
    assert.equal(metrics.earnedCommission, 100);
    assert.equal(metrics.atRiskCommission, 0);
    assert.equal(metrics.isPaymentComplete, true);
    assert.equal(metrics.recognizedRevenue, 1000);
  });

  it("counts negative actual commission for COMPLETED order with payment pending", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        payment: [],
        orderPaymentStatus: "PENDING",
        paymentCompleted: false,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.actualCommission, -100);
    assert.equal(metrics.earnedCommission, 0);
    assert.equal(metrics.atRiskCommission, 100);
    assert.equal(metrics.unpaidLiability, 100);
  });

  it("keeps expected on READY_FOR_DISPATCH but no actual until complete", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        orderStatus: "READY_FOR_DISPATCH",
        remainingPlants: 100,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.actualCommission, 0);
    assert.equal(metrics.recognizedRevenue, 0);
    assert.equal(metrics.expectedCommission, 100);
  });

  it("expected on DISPATCHED uses billed net (booked − returns − damage)", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        orderStatus: "DISPATCHED",
        remainingPlants: 0,
        returnedPlants: 10,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.billedNetPlants, 90);
    assert.equal(metrics.expectedCommission, 90);
    assert.equal(metrics.actualCommission, 0);
    assert.equal(metrics.recognizedRevenue, 0);
    assert.equal(metrics.earnedCommission, 0);
  });

  it("expected = billed net plants × rate (100 − 30 ret − 20 dmg = 50)", () => {
    const order = baseOrder({
      orderStatus: "ACCEPTED",
      remainingPlants: 100,
      returnedPlants: 30,
      damagedPlants: 20,
      commissionRatePerPlant: 2,
    });
    assert.equal(getBilledNetPlants(order), 50);
    const metrics = computeOrderCommissionMetrics(
      order,
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.billedNetPlants, 50);
    assert.equal(metrics.expectedCommission, 100);
    assert.equal(metrics.actualCommission, 0);
  });

  it("splitCommissionAmount separates earned and at-risk", () => {
    assert.deepEqual(splitCommissionAmount(50), { earnedCommission: 50, atRiskCommission: 0 });
    assert.deepEqual(splitCommissionAmount(-30), { earnedCommission: 0, atRiskCommission: 30 });
    assert.deepEqual(splitCommissionAmount(0), { earnedCommission: 0, atRiskCommission: 0 });
  });

  it("does not count actual commission before dispatch (ACCEPTED)", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        orderStatus: "ACCEPTED",
        remainingPlants: 100,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.actualCommission, 0);
    assert.equal(metrics.expectedCommission, 100);
  });

  it("calculates commission as ratePerPlant × net delivered quantity", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        numberOfPlants: 100,
        remainingPlants: 50,
        dispatchHistory: [{ quantity: 50 }],
        commissionRatePerPlant: 2,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.deliveredQuantity, 50);
    assert.equal(metrics.netDeliveredQuantity, 50);
    assert.equal(metrics.commissionAmount, 100);
    assert.equal(metrics.actualCommission, 100);
  });

  it("reduces commission for returns on delivered plants", () => {
    const metrics = computeOrderCommissionMetrics(
      baseOrder({
        numberOfPlants: 100,
        remainingPlants: 0,
        returnedPlants: 10,
        commissionRatePerPlant: 2,
      }),
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.deliveredQuantity, 100);
    assert.equal(metrics.netDeliveredQuantity, 90);
    assert.equal(metrics.commissionAmount, 180);
    assert.equal(metrics.actualCommission, 180);
  });

  it("uses snapshotted commissionRatePerPlant over live ratesMap", () => {
    const order = baseOrder({ commissionRatePerPlant: 3 });
    assert.equal(getCommissionRateForOrder(order, ratesMap), 3);

    const metrics = computeOrderCommissionMetrics(
      order,
      ratesMap,
      plantNames,
      subtypeNames
    );
    assert.equal(metrics.ratePerPlant, 3);
    assert.equal(metrics.actualCommission, 300);
    assert.equal(metrics.earnedCommission, 300);
  });

  it("falls back to ratesMap when commissionRatePerPlant is not set", () => {
    const order = baseOrder();
    assert.equal(getCommissionRateForOrder(order, ratesMap), 1);
  });

  const sheetLookups = {
    ratesMap: new Map(),
    plantNames: new Map([
      ["plant1", "Banana"],
      ["plant2", "Watermelon"],
      ["plant3", "Papaya"],
    ]),
    subtypeNames: new Map([
      ["st1", "G9"],
      ["st2", "Simbha"],
      ["st3", "15 NOA"],
    ]),
  };
  const dispatchedOn = (date, quantity) => [{ date: new Date(date), quantity }];

  it("sheet uses 0.50 banana and 0.10 watermelon from 1 Oct 2026, even over a locked rate", () => {
    const { rows, totals } = buildCommissionSheet(
      [
        baseOrder({
          numberOfPlants: 2800,
          commissionRatePerPlant: 1,
          officialDeliveryChallanNumber: "DC-2800",
          deliveryChallanPdfUrl: "https://example.com/dc-2800.pdf",
          dispatchHistory: dispatchedOn("2026-12-23T06:00:00Z", 2800),
          payment: [
            { paymentStatus: "COLLECTED", paidAmount: 22000, modeOfPayment: "1341", paymentDate: "2026-12-14" },
            { paymentStatus: "COLLECTED", paidAmount: 6000, modeOfPayment: "1341", paymentDate: "2026-11-13" },
            { paymentStatus: "PENDING", paidAmount: 500, modeOfPayment: "Cash", paymentDate: "2026-12-20" },
          ],
        }),
        baseOrder({
          plantName: "plant2",
          plantSubtype: "st2",
          rate: 2.7,
          numberOfPlants: 10000,
          commissionRatePerPlant: 1,
          dispatchHistory: dispatchedOn("2026-12-22T06:00:00Z", 10000),
          payment: [{ paymentStatus: "COLLECTED", paidAmount: 27000 }],
        }),
        baseOrder({
          plantName: "plant3",
          plantSubtype: "st3",
          commissionRatePerPlant: 2,
          dispatchHistory: dispatchedOn("2026-12-24T06:00:00Z", 100),
        }),
      ],
      { ...sheetLookups, startDate: "2026-10-01", endDate: "2026-12-31" }
    );
    assert.deepEqual(rows.map((r) => [r.variety, r.incentive]), [
      ["Simbha", 1000],
      ["G9", 1400],
      ["15 NOA", 200],
    ]);
    assert.equal(rows[0].invoiceAmount, 27000);
    assert.deepEqual(rows[1].payments.map((p) => p.amount), [6000, 22000]);
    assert.equal(totals.totalIncentive, 2600);
    assert.equal(totals.payableIncentive, 2600);
    assert.equal(rows[1].dcNumber, "DC-2800");
    assert.equal(rows[1].dcPdfUrl, "https://example.com/dc-2800.pdf");
    assert.equal(rows[1].plantName, "Banana");
    assert.equal(rows[1].status, "COMPLETED");
    assert.equal(rows[1].expectedCommission, 1400);
    assert.equal(rows[1].actualCommission, 1400);
    assert.equal(totals.expectedCommission, 2600);
    assert.equal(totals.actualCommission, 2600);
  });

  it("sheet date and rate change at midnight IST on 1 Oct 2026", () => {
    const before = baseOrder({
      commissionRatePerPlant: 1,
      dispatchHistory: dispatchedOn("2026-09-30T18:29:59Z", 100),
    });
    const after = baseOrder({
      commissionRatePerPlant: 1,
      dispatchHistory: dispatchedOn("2026-09-30T18:30:00Z", 100),
    });
    const all = buildCommissionSheet([before, after], sheetLookups);
    assert.deepEqual(all.rows.map((r) => r.incentive), [100, 50]);
    const oct = buildCommissionSheet([before, after], { ...sheetLookups, startDate: "2026-10-01" });
    assert.deepEqual(oct.rows.map((r) => r.incentive), [50]);
  });

  it("sheet holds incentive until the farmer has paid, and counts dispatched orders", () => {
    const { rows, totals } = buildCommissionSheet(
      [
        baseOrder({
          dispatchHistory: dispatchedOn("2026-10-10T06:00:00Z", 100),
          payment: [{ paymentStatus: "COLLECTED", paidAmount: 400 }],
          orderPaymentStatus: "PENDING",
          paymentCompleted: false,
        }),
        baseOrder({
          orderId: 2,
          orderStatus: "DISPATCHED",
          dispatchHistory: dispatchedOn("2026-10-11T06:00:00Z", 100),
          payment: [{ paymentStatus: "COLLECTED", paidAmount: 1000 }],
          orderPaymentStatus: "COMPLETED",
          paymentCompleted: true,
        }),
        baseOrder({
          orderId: 3,
          orderStatus: "ACCEPTED",
        }),
      ],
      sheetLookups
    );
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => [r.status, r.incentive]), [
      ["COMPLETED", 50],
      ["DISPATCHED", 50],
    ]);
    assert.equal(rows[0].balanceAmount, 600);
    assert.equal(rows[0].actualCommission, 0);
    assert.equal(rows[1].invoiceAmount, 1000);
    assert.equal(rows[1].actualCommission, 50);
    assert.equal(totals.totalIncentive, 100);
    assert.equal(totals.actualCommission, 50);
    assert.equal(totals.heldIncentive, 50);
    assert.equal(totals.payableIncentive, 50);
  });

  it("isDealerUser detects dealer by jobTitle or role", () => {
    assert.equal(isDealerUser({ jobTitle: "DEALER" }), true);
    assert.equal(isDealerUser({ role: "DEALER" }), true);
    assert.equal(isDealerUser({ jobTitle: "SALES", role: "SALES" }), false);
    assert.equal(isDealerUser(null), false);
  });
});
