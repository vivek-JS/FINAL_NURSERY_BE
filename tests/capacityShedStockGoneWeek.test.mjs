import test from "node:test";
import assert from "node:assert/strict";
import {
  finalizeShedStockPayload,
  goneLoadIsCurrentWeek,
  goneToOrdersFromLoads,
  gonePlantsFromLoads,
} from "../services/capacityShedStock.service.js";

test("gone loads before this IST Sunday are old", () => {
  const weekStart = new Date("2026-12-20T00:00:00+05:30");
  assert.equal(goneLoadIsCurrentWeek("2026-12-19T06:30:00.000Z", weekStart), false);
  assert.equal(goneLoadIsCurrentWeek("2026-12-23T06:41:57.041Z", weekStart), true);
});

test("shed sowed and gone sum only batches that still have stock", () => {
  const payload = finalizeShedStockPayload(
    [
      {
        shed: "Rajgad",
        batches: [
          {
            batchNumber: "RB_1601",
            sowed: 1000,
            returned: 0,
            remaining: 800,
            waste: 0,
            gone: 200,
            destroyed: 0,
            toOrders: 200,
            otherGone: 0,
            lines: [],
          },
          {
            batchNumber: "RB 510",
            sowed: 5000,
            returned: 0,
            remaining: 0,
            waste: 0,
            gone: 5000,
            destroyed: 0,
            toOrders: 3000,
            otherGone: 2000,
            lines: [],
          },
        ],
      },
    ],
    "2026-12-24"
  );

  assert.equal(payload.sheds[0].sowed, 1000);
  assert.equal(payload.sheds[0].gone, 200);
  assert.equal(payload.sheds[0].toOrders, 200);
  assert.equal(payload.sheds[0].activeBatchCount, 1);
  assert.equal(payload.totals.sowed, 1000);
});

test("board gone is current-week to orders plus destroyed, not physical sowed minus remaining", () => {
  const weekStart = new Date("2026-12-20T00:00:00+05:30");
  const loads = [
    { inwardId: "a", plants: 3600, isOldGone: true },
    { inwardId: "a", plants: 1800, isOldGone: false },
  ];
  assert.equal(goneToOrdersFromLoads(loads, "a", weekStart), 1800);
  assert.equal(gonePlantsFromLoads(loads, "a"), 5400);
  const payload = finalizeShedStockPayload(
    [
      {
        shed: "Sinhgad",
        batches: [
          {
            batchNumber: "RB_1811",
            sowed: 47200,
            returned: 0,
            remaining: 9550,
            waste: 0,
            gone: 1800,
            gonePhysical: 37650,
            destroyed: 0,
            toOrders: 1800,
            otherGone: 35850,
            lines: [{ inwardId: "a", sowed: 47200, remaining: 0, gone: 1800, toOrders: 1800, destroyed: 0 }],
          },
        ],
      },
    ],
    "2026-12-24"
  );
  assert.equal(payload.sheds[0].gone, 1800);
  assert.equal(payload.sheds[0].toOrders, 1800);
});