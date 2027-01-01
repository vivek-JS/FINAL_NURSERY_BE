import test from "node:test";
import assert from "node:assert/strict";
import { liveSummaryPeriodRange, normalizeLiveSummaryPeriod } from "../services/publicLinkLivePeriod.service.js";

test("period keys normalize safely", () => {
  assert.equal(normalizeLiveSummaryPeriod("Kal"), "today");
  assert.equal(normalizeLiveSummaryPeriod("last5"), "last5");
  assert.equal(normalizeLiveSummaryPeriod("bogus"), "today");
});

test("last5 is five IST days ending today", () => {
  const range = liveSummaryPeriodRange("last5");
  assert.equal(range.period, "last5");
  assert.equal(range.endDate, range.startDate ? range.endDate : null);
  const start = new Date(`${range.startDate}T12:00:00+05:30`);
  const end = new Date(`${range.endDate}T12:00:00+05:30`);
  const days = Math.round((end - start) / 86400000) + 1;
  assert.equal(days, 5);
});

test("all period has open-ended farmer stats", () => {
  const range = liveSummaryPeriodRange("all");
  assert.equal(range.period, "all");
  assert.equal(range.startDate, null);
  assert.equal(range.endDate, null);
});