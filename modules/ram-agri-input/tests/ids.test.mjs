import test from "node:test";
import assert from "node:assert/strict";
import { currentFinancialYearLabel } from "../shared/ids.js";

test("FY label Apr-Mar", () => {
  const jan = currentFinancialYearLabel(new Date("2026-01-15T00:00:00Z"));
  assert.match(jan, /^FY25/);
  const may = currentFinancialYearLabel(new Date("2026-05-15T00:00:00Z"));
  assert.match(may, /^FY26/);
});