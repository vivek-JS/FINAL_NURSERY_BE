import test from "node:test";
import assert from "node:assert/strict";
import {
  batchNumbersMatch,
  formatLagwadSaveReply,
  looksLikeLagwadSlipMessage,
  looksLikeReadyLagwadUnloadMessage,
  parseLagwadSlip,
  parseReadyLagwadUnloadSlip,
  readySbBatchFromInwardDate,
} from "../services/lagwadWhatsappSlipParser.service.js";
import { parseCrateFollowMessage } from "../services/secondaryHardeningDispatch/parser.js";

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

const HARDENING_TRAP = `आजची लागवड-25/12/26
Batch Number- RB_272
1) तोरणागड
         R1- 10880
         R3- 6464
         Total- 17344
2)   देवगिरी batch 1601RB
          R1=5312
          R3=3760
          Total= 9072
Gents-0
Ladies-11
Total =26416`;

test("आजची लागवड is lagwad not hardening dispatch auto-match", () => {
  assert.equal(looksLikeLagwadSlipMessage(HARDENING_TRAP), true);
  assert.equal(parseCrateFollowMessage(HARDENING_TRAP)?.kind, "load");
});

test("formatLagwadSaveReply is short Marathi ack with sheds and total", () => {
  const parsed = parseLagwadSlip(HARDENING_TRAP);
  const body = formatLagwadSaveReply(parsed, [
    { pollyhouse: "तोरणागड", totalPlants: 17344 },
    { pollyhouse: "देवगिरी", totalPlants: 9072 },
  ]);
  assert.match(body, /^✅ लागवड नोंद सेव्ह झाली/);
  assert.match(body, /तोरणागड/);
  assert.match(body, /26,416 रोपे/);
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

const SHADE_SAMPLE = `आजची लागवड- 
Batch Number- 1601 RB 
R1- 36864
R3- 6720
Total- 43584
Gents-0
Ladies-11
Shade name -राजगड`;

test("parses single-shed lagwad when shade name is on its own line", () => {
  assert.equal(looksLikeLagwadSlipMessage(SHADE_SAMPLE), true);
  const res = parseLagwadSlip(SHADE_SAMPLE);
  assert.equal(res.inwardDate, null);
  assert.equal(res.defaultBatch, "1601 RB");
  assert.equal(res.laboursGents, 0);
  assert.equal(res.laboursLadies, 11);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].rawShed, "राजगड");
  assert.equal(res.items[0].batchNumber, "1601 RB");
  assert.deepEqual(res.items[0].sizeSplit, { R1: 36864, R2: 0, R3: 6720 });
  assert.equal(res.items[0].totalPlants, 43584);
  assert.equal(res.reportedTotal, 43584);
  assert.equal(res.calculatedTotal, 43584);
});

test("matches reordered batch formats like RB_1601 and 1601 RB", () => {
  assert.equal(batchNumbersMatch("RB_1601", "1601 RB"), true);
  assert.equal(batchNumbersMatch("1600", "RB 1600"), true);
  assert.equal(batchNumbersMatch("1600", "CB 1600"), false);
  assert.equal(batchNumbersMatch("1600", "SB 1600"), false);
  assert.equal(batchNumbersMatch("RB-1601", "RB_1601"), true);
  assert.equal(batchNumbersMatch("RB_1601", "RB_1602"), false);
});

test("matches jammed batch codes like 12RB and RB12 with RB_12", () => {
  assert.equal(batchNumbersMatch("12RB", "RB_12"), true);
  assert.equal(batchNumbersMatch("RB12", "RB_12"), true);
  assert.equal(batchNumbersMatch("12RB", "RB 12"), true);
  assert.equal(batchNumbersMatch("12RB", "RB_13"), false);
  assert.equal(batchNumbersMatch("12CB", "CB_12"), true);
  assert.equal(batchNumbersMatch("12CB", "RB_12"), false);
});

const READY_SB_UNLOAD = `5
प्रतापगड 
Ready SB गाडी खाली केली 
28/12
Cup  =11760
Ellipot =19440
   Total  =31200`;

test("Ready SB vehicle unload is lagwad slip (Cup / Ellipot)", () => {
  const y = new Date().getFullYear();
  assert.equal(looksLikeReadyLagwadUnloadMessage(READY_SB_UNLOAD), true);
  assert.equal(looksLikeLagwadSlipMessage(READY_SB_UNLOAD), true);
  const res = parseReadyLagwadUnloadSlip(READY_SB_UNLOAD);
  assert.equal(res.slipKind, "ready_sb_unload");
  assert.equal(res.laboursLadies, 5);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].rawShed, "प्रतापगड");
  assert.equal(readySbBatchFromInwardDate(`${y}-12-28`), "SB_2812");
  assert.equal(readySbBatchFromInwardDate(`${y}-12-28`, "cup"), "SB_2812_cup");
  assert.equal(readySbBatchFromInwardDate(`${y}-12-28`, "ellipot"), "SB_2812_ellipot");
  assert.equal(res.items[0].batchNumber, "SB_2812_cup");
  assert.equal(res.items[1].batchNumber, "SB_2812_ellipot");
  assert.deepEqual(res.items[0].sizeSplit, { R1: 11760, R2: 0, R3: 0 });
  assert.deepEqual(res.items[1].sizeSplit, { R1: 19440, R2: 0, R3: 0 });
  assert.match(res.items[0].readyUnloadNote, /Cup.*11,760/);
  assert.match(res.items[1].readyUnloadNote, /Ellipot.*19,440/);
  assert.equal(res.calculatedTotal, 31200);
  assert.equal(res.inwardDate, `${y}-12-28`);
});

test("Ready SB unload without labour line still parses", () => {
  const body = `प्रतापगड 
Ready SB गाडी खाली केली 
28/12
Cup  =11760
Ellipot =19440
Total  =31200`;
  assert.equal(parseReadyLagwadUnloadSlip(body)?.items?.length, 2);
});
