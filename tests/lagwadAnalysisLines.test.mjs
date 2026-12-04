import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergeLagwadLines } from "../services/lagwadAnalysis.service.js";
import {
  lagwadDateInUtcYear,
  secondaryInwardVisibleInYear,
} from "../services/secondaryShedSlotStock.service.js";

describe("lagwad analysis lines", () => {
  it("keeps a December lagwad that is linked to next year's ready slot", () => {
    const slotLines = [{ secondaryInwardId: "this-year", batchNumber: "A" }];
    const yearLines = [
      { secondaryInwardId: "this-year", batchNumber: "A" },
      { secondaryInwardId: "december-ready-next-year", batchNumber: "B", slotId: "jan-2027" },
      { secondaryInwardId: "unlinked", batchNumber: "C", slotId: "" },
    ];
    const merged = mergeLagwadLines(slotLines, yearLines);
    assert.deepEqual(
      merged.map((l) => l.secondaryInwardId),
      ["this-year", "december-ready-next-year", "unlinked"]
    );
  });

  it("treats a UTC-midnight lagwad day as that calendar year", () => {
    assert.equal(lagwadDateInUtcYear("2026-12-04T00:00:00.000Z", 2026), true);
    assert.equal(lagwadDateInUtcYear("2027-01-03T00:00:00.000Z", 2026), false);
    assert.equal(lagwadDateInUtcYear(null, 2026), false);
  });

  it("shows a December lagwad on 2026 and again on 2027 when it is ready in January", () => {
    const row = {
      secondaryInwardDate: "2026-12-04T00:00:00.000Z",
      expectedReadyDate: "2027-01-03T00:00:00.000Z",
    };
    assert.equal(secondaryInwardVisibleInYear(row, 2026), true);
    assert.equal(secondaryInwardVisibleInYear(row, 2027), true);
    assert.equal(secondaryInwardVisibleInYear(row, 2025), false);
  });
});
