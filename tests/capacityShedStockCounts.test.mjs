import test from "node:test";
import assert from "node:assert/strict";
import { finalizeShedStockPayload } from "../services/capacityShedStock.service.js";

test("shed stock totals are the sum of line current and expected", () => {
  const payload = finalizeShedStockPayload(
    [
      {
        shed: "Poly 1",
        batches: [
          {
            batchNumber: "B-19",
            sowed: 2000,
            returned: 0,
            remaining: 1500,
            waste: 0,
            gone: 500,
            destroyed: 0,
            toOrders: 500,
            otherGone: 0,
            lines: [
              { readyNow: 900, expected: 540, expectedMortality: 60 },
              { readyNow: 0, expected: 0, expectedMortality: 0 },
            ],
          },
        ],
      },
    ],
    "2026-12-24"
  );

  assert.equal(payload.today, "2026-12-24");
  assert.equal(payload.sheds[0].batches[0].current, 900);
  assert.equal(payload.sheds[0].batches[0].expected, 540);
  assert.equal(payload.sheds[0].current, 900);
  assert.equal(payload.totals.current, 900);
  assert.equal(payload.totals.readyRemaining, 900);
  assert.equal(payload.totals.expected, 540);
  assert.equal(payload.totals.remaining, 1500);
  assert.equal(payload.totals.gone, 500);
});

test("finalize clears expected on ready lines and keeps mortality", () => {
  const payload = finalizeShedStockPayload(
    [
      {
        shed: "Purandar",
        batches: [
          {
            batchNumber: "RB_12",
            sowed: 3840,
            remaining: 3840,
            gone: 0,
            toOrders: 0,
            otherGone: 0,
            lines: [
              {
                ready: true,
                readyNow: 3456,
                current: 3456,
                expected: 3840,
                expectedMortality: 384,
                remaining: 3840,
                oldStock: false,
              },
            ],
          },
        ],
      },
    ],
    "2026-12-24"
  );
  const line = payload.sheds[0].batches[0].lines[0];
  assert.equal(line.expected, 0);
  assert.equal(line.current, 3456);
  assert.equal(line.expectedMortality, 384);
});
