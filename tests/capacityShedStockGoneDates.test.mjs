import test from "node:test";
import assert from "node:assert/strict";
import { goneFlowDates, officeDispatchAt } from "../services/capacityShedStock.service.js";

test("office dispatch date ignores shed WhatsApp load history", () => {
  const order = {
    dispatchHistory: [
      { date: "2026-12-10T08:00:00.000Z", dispatchId: "d1", source: "VEHICLE" },
      { date: "2026-12-12T11:30:00.000Z", dispatchId: "d1", source: "SECONDARY_SHED" },
      { date: "2026-12-12T12:00:00.000Z", dispatchId: "d1", source: "SECONDARY_SHED_COMPLETE" },
    ],
  };
  assert.equal(officeDispatchAt(order, "d1"), "2026-12-10T08:00:00.000Z");
});

test("gone flow uses dispatch createdAt and WhatsApp load date", () => {
  const dates = goneFlowDates({
    dispatch: { createdAt: "2026-12-10T08:00:00.000Z" },
    order: {
      vehicleLoadedAt: "2026-12-12T11:30:00.000Z",
      vehicleLoadedDispatchId: "d1",
      dispatchHistory: [{ date: "2026-12-10T08:05:00.000Z", dispatchId: "d1" }],
    },
    dispatchId: "d1",
    loadedAt: "2026-12-12T11:31:00.000Z",
  });
  assert.equal(dates.dispatchedAt, "2026-12-10T08:00:00.000Z");
  assert.equal(dates.loadedAt, "2026-12-12T11:31:00.000Z");
});

test("gone flow falls back to vehicle load when outward date is missing", () => {
  const dates = goneFlowDates({
    dispatch: { createdAt: "2026-12-10T08:00:00.000Z" },
    order: { vehicleLoadedAt: "2026-12-12T11:30:00.000Z", vehicleLoadedDispatchId: "d1" },
    dispatchId: "d1",
    loadedAt: null,
  });
  assert.equal(dates.loadedAt, "2026-12-12T11:30:00.000Z");
});
