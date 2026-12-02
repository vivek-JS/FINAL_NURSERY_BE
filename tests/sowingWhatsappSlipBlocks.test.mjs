import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  splitSowingSlipBlocks,
  parseSowingSlipBlocksRegex,
} from "../services/sowingWhatsappSlipBlocks.service.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MULTI = fs.readFileSync(path.join(here, "fixtures", "sowingSlipMultiDate.txt"), "utf8");

test("splitSowingSlipBlocks splits on each दिनांक header", () => {
  const blocks = splitSowingSlipBlocks(MULTI);
  assert.equal(blocks.length, 4);
  assert.match(blocks[0], /23\/11\/26/);
  assert.match(blocks[3], /11\/11\/26/);
});

test("parseSowingSlipBlocksRegex returns one slip per date with its own totals and times", () => {
  const slips = parseSowingSlipBlocksRegex(MULTI);
  assert.deepEqual(slips.map((s) => s.sowDate), ["2026-11-23", "2026-11-20", "2026-11-19", "2026-11-11"]);
  assert.deepEqual(slips.map((s) => s.items.length), [3, 1, 2, 4]);
  assert.deepEqual(slips.map((s) => s.calculatedTotal), [53802, 9198, 88578, 107100]);
  assert.deepEqual(slips.map((s) => s.laboursLadies), [8, 7, 10, 11]);
  assert.equal(slips[1].machineStartTime, "15:29");
  assert.equal(slips[3].machineStartTime, "11:50");
  assert.equal(slips[3].machineEndTime, "14:50");
});

test("packets are summed across 'N pkt' tokens and half-packet phrases resolve", () => {
  const slips = parseSowingSlipBlocksRegex(MULTI);
  assert.equal(slips[2].items[1].packetsUsed, 4.5);
  assert.equal(slips[3].items[2].packetsUsed, 0.5);
  assert.equal(slips[3].items[3].packetsUsed, 60);
});

test("reported total mismatch is preserved for the admin note", () => {
  const slips = parseSowingSlipBlocksRegex(MULTI);
  assert.equal(slips[0].reportedTotal, 19530);
  assert.notEqual(slips[0].reportedTotal, slips[0].calculatedTotal);
});
