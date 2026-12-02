import test from "node:test";
import assert from "node:assert/strict";
import {
  batchNumbersMatch,
  looksLikeLagwadSlipMessage,
  parseLagwadSlip,
} from "../services/lagwadWhatsappSlipParser.service.js";

const SAMPLE = `आजची लागवड-29/11/26
Batch Number- RB_1601 
1) पुरंदर
         R1- 46144
         R3- 18368
         Total- 64512
2) तोरणागड Batch 1601 RB
         R1- 30080
         R3- 15040
         Total- 45120
Gents-0
Ladies-28
 Total =109632`;

test("detects आजची लागवड slip", () => {
  assert.equal(looksLikeLagwadSlipMessage(SAMPLE), true);
  assert.equal(looksLikeLagwadSlipMessage("hello good morning"), false);
});

test("parses multi-shed lagwad slip with R1/R3, batch override, and labours", () => {
  const res = parseLagwadSlip(SAMPLE);
  assert.equal(res.inwardDate, "2026-11-29");
  assert.equal(res.defaultBatch, "RB_1601");
  assert.equal(res.laboursGents, 0);
  assert.equal(res.laboursLadies, 28);
  assert.equal(res.reportedTotal, 109632);
  assert.equal(res.calculatedTotal, 109632);
  assert.equal(res.items.length, 2);

  assert.equal(res.items[0].rawShed, "पुरंदर");
  assert.equal(res.items[0].batchNumber, "RB_1601");
  assert.deepEqual(res.items[0].sizeSplit, { R1: 46144, R2: 0, R3: 18368 });
  assert.equal(res.items[0].totalPlants, 64512);

  assert.equal(res.items[1].rawShed, "तोरणागड");
  assert.equal(res.items[1].batchNumber, "1601 RB");
  assert.deepEqual(res.items[1].sizeSplit, { R1: 30080, R2: 0, R3: 15040 });
  assert.equal(res.items[1].totalPlants, 45120);
});

const BOLD_SAMPLE = `आजची लागवड-30/11/26
*Batch Number- RB_1601* 
1) पुरंदर
         R1- 4992
         R3- 3392
         Total- 8384
2) *पुरंदर Batch 312 RB*
         R1- 13760
         R3- 2176
         Total- 15936
Gents-0
Ladies-8`;

test("reads batches wrapped in WhatsApp bold and maps 312 RB to RB 312", () => {
  const res = parseLagwadSlip(BOLD_SAMPLE);
  assert.equal(res.inwardDate, "2026-11-30");
  assert.equal(res.defaultBatch, "RB_1601");
  assert.equal(res.laboursLadies, 8);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].rawShed, "पुरंदर");
  assert.equal(res.items[0].batchNumber, "RB_1601");
  assert.equal(res.items[0].totalPlants, 8384);
  assert.equal(res.items[1].rawShed, "पुरंदर");
  assert.equal(res.items[1].batchNumber, "312 RB");
  assert.equal(res.items[1].totalPlants, 15936);
  assert.equal(batchNumbersMatch("312 RB", "RB 312"), true);
  assert.equal(batchNumbersMatch("RB_1601", "RB_1601"), true);
});

test("matches reordered batch formats like RB_1601 and 1601 RB", () => {
  assert.equal(batchNumbersMatch("RB_1601", "1601 RB"), true);
  assert.equal(batchNumbersMatch("RB-1601", "RB_1601"), true);
  assert.equal(batchNumbersMatch("RB_1601", "RB_1602"), false);
});
