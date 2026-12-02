import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSeriesRows,
  ledgerBounds,
  selectIssuedBetween,
  selectIssuedSince,
  startOfIstDay,
  startOfLedgerWindow,
} from "../services/sequenceLedger.service.js";

function row(label, numeric, kind) {
  return {
    label,
    numeric,
    kind,
    search: label.toLowerCase(),
    plants: [],
    totalQty: 0,
    pdfUrl: "",
  };
}

test("inserts only the small hole between issued numbers", () => {
  const entries = [row("R3580", 3580, "mixed"), row("R3579", 3579, "nonBillable"), row("R3577", 3577, "billable")];
  const { rows, gapCount } = buildSeriesRows(entries, { prefix: "R" });
  assert.equal(gapCount, 1);
  assert.deepEqual(
    rows.map((item) => item.label),
    ["R3580", "R3579", "R3578", "R3577"]
  );
  assert.equal(rows[2].gap, true);
  assert.equal(rows[2].kind, "gap");
});

test("gap filter returns holes and search does not invent them", () => {
  const entries = [row("R3580", 3580, "mixed"), row("R3577", 3577, "billable")];
  const gaps = buildSeriesRows(entries, { prefix: "R", filter: "gap" });
  assert.deepEqual(
    gaps.rows.map((item) => item.label),
    ["R3579", "R3578"]
  );
  const searched = buildSeriesRows(entries, { prefix: "R", q: "3577" });
  assert.deepEqual(
    searched.rows.map((item) => item.label),
    ["R3577"]
  );
});

test("counts the unused number between next and last issued", () => {
  const entries = [row("R3580", 3580, "mixed"), row("R3579", 3579, "nonBillable"), row("R3577", 3577, "billable")];
  const { rows, gapCount } = buildSeriesRows(entries, { prefix: "R", nextNumber: 3582 });
  assert.equal(gapCount, 2);
  assert.deepEqual(
    rows.map((item) => item.label),
    ["R3581", "R3580", "R3579", "R3578", "R3577"]
  );
  assert.equal(rows[0].gap, true);
});

test("ledger starts at the beginning of yesterday", () => {
  const now = new Date("2026-11-22T06:00:00.000Z");
  assert.equal(startOfLedgerWindow(now).toISOString(), "2026-11-20T18:30:00.000Z");
  const from = startOfLedgerWindow(now).getTime();
  const entries = [
    { ...row("R3602", 3602, "billable"), issuedAt: "2026-11-22T02:00:00.000Z" },
    { ...row("R3600", 3600, "billable"), issuedAt: "2026-11-21T04:00:00.000Z" },
    { ...row("R3500", 3500, "billable"), issuedAt: "2026-11-20T10:00:00.000Z" },
  ];
  assert.deepEqual(
    selectIssuedSince(entries, from).map((item) => item.label),
    ["R3602", "R3600"]
  );
});

test("date range keeps numbers issued on the selected days", () => {
  const bounds = ledgerBounds({ from: "2026-11-21", to: "2026-11-22" });
  assert.equal(bounds.from.toISOString(), "2026-11-20T18:30:00.000Z");
  assert.equal(bounds.to.toISOString(), "2026-11-22T18:29:59.999Z");
  const entries = [
    { ...row("R3602", 3602, "billable"), issuedAt: "2026-11-22T02:00:00.000Z" },
    { ...row("R3500", 3500, "billable"), issuedAt: "2026-11-20T10:00:00.000Z" },
  ];
  assert.deepEqual(
    selectIssuedBetween(entries, bounds.from.getTime(), bounds.to.getTime()).map((item) => item.label),
    ["R3602"]
  );
});

test("today cutoff drops numbers issued before the day starts", () => {
  const from = startOfIstDay(new Date("2026-11-21T02:00:00Z"));
  assert.equal(from.toISOString(), "2026-11-20T18:30:00.000Z");
  const entries = [
    { ...row("R3600", 3600, "billable"), issuedAt: "2026-11-21T04:00:00.000Z" },
    { ...row("R3500", 3500, "billable"), issuedAt: "2026-11-20T10:00:00.000Z" },
    { ...row("R3490", 3490, "billable"), issuedAt: null },
  ];
  const kept = selectIssuedSince(entries, from.getTime());
  assert.deepEqual(
    kept.map((item) => item.label),
    ["R3600"]
  );
});

test("kind filter keeps matching issued rows", () => {
  const entries = [row("R3580", 3580, "mixed"), row("R3579", 3579, "nonBillable")];
  const { rows } = buildSeriesRows(entries, { prefix: "R", filter: "mixed" });
  assert.deepEqual(
    rows.map((item) => item.label),
    ["R3580"]
  );
});
