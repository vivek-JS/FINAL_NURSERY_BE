import test from "node:test";
import assert from "node:assert/strict";
import { orderSowBy } from "../utility/orderSowBy.js";

const today = Date.UTC(2026, 10, 27);

test("sow-by follows each order delivery, not the shared slot", () => {
  const slot = "16-11-2026";
  const nov = orderSowBy({
    deliveryDate: "2026-11-25T18:30:00.000Z",
    slotStartDay: slot,
    readyDays: 5,
    todayMs: today,
  });
  const dec = orderSowBy({
    deliveryDate: "2026-12-24T18:30:00.000Z",
    slotStartDay: slot,
    readyDays: 5,
    todayMs: today,
  });

  assert.equal(nov.deliveryDay, "26-11-2026");
  assert.equal(nov.sowByDate, "21-11-2026");
  assert.equal(nov.daysUntilSow, -6);
  assert.equal(dec.deliveryDay, "25-12-2026");
  assert.equal(dec.sowByDate, "20-12-2026");
  assert.equal(dec.daysUntilSow, 23);
  assert.notEqual(nov.sowByDate, dec.sowByDate);
});

test("missing delivery falls back to the slot start", () => {
  const row = orderSowBy({
    deliveryDate: null,
    slotStartDay: "06-12-2026",
    readyDays: 18,
    todayMs: today,
  });
  assert.equal(row.deliveryDay, "06-12-2026");
  assert.equal(row.sowByDate, "18-11-2026");
  assert.equal(row.daysUntilSow, -9);
});
