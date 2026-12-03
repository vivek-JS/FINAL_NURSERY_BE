import test from "node:test";
import assert from "node:assert/strict";
import {
  datesMatchLoose,
  detectHardeningKind,
  extractTransportId,
  looksLikeHardeningLoadMessage,
  parseHardeningWhatsappMessage,
  parseLoadEditReply,
  extractBatchFromBlob,
  parseStockListQuery,
  parseSowingPickReply,
  splitPlantVariety,
} from "../services/hardeningWhatsappLoadParser.service.js";

const LOAD_SAMPLE = `LOAD
TID: TRN-2026-0042
पन्हाळागड मधून 1000 रोपे टरबूज प्रचंड 26/11
पन्हाळागड मधून 500 रोपे टरबूज प्रचंड 20/11
विशालगड मधून 200 रोपे पपई RB15 15/11`;

test("detects LOAD and extracts TID", () => {
  assert.equal(detectHardeningKind(LOAD_SAMPLE), "load");
  assert.equal(extractTransportId(LOAD_SAMPLE), "TRN-2026-0042");
  assert.equal(looksLikeHardeningLoadMessage(LOAD_SAMPLE), true);
});

test("parses LOAD मधून lines with DD/MM sowing dates", () => {
  const res = parseHardeningWhatsappMessage(LOAD_SAMPLE);
  assert.equal(res.kind, "load");
  assert.equal(res.transportId, "TRN-2026-0042");
  assert.equal(res.lines.length, 3);
  assert.equal(res.lines[0].shed, "पन्हाळागड");
  assert.equal(res.lines[0].qty, 1000);
  assert.equal(res.lines[0].plant, "टरबूज");
  assert.equal(res.lines[0].variety, "प्रचंड");
  assert.equal(res.lines[0].dateIso.slice(5), "11-26");
  assert.equal(res.lines[1].dateIso.slice(5), "11-20");
  assert.equal(res.lines[2].plant, "पपई");
  assert.equal(res.lines[2].variety, "RB15");
});

test("चलन synonym maps to transportId for RETURN", () => {
  const text = `RETURN
चलन: 3695
विशालगड मध्ये 120 रोपे पपई RB15 मिनीजम्बो वापस`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.kind, "return");
  assert.equal(res.transportId, "3695");
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].shed, "विशालगड");
  assert.equal(res.lines[0].qty, 120);
  assert.equal(res.lines[0].plant, "पपई");
  assert.match(res.lines[0].variety, /RB15/i);
});

test("pipe form LOAD line", () => {
  const text = `LOAD
TID: 3695
पन्हाळागड | टरबूज | प्रचंड | 1000 | 26/11`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].qty, 1000);
  assert.equal(res.lines[0].dateIso.slice(5), "11-26");
});

test("Devanagari digits in qty and challan", () => {
  const text = `वापस
TID: ३६९५
विशालगड मध्ये १२० रोपे पपई RB15 वापस`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.transportId, "3695");
  assert.equal(res.lines[0].qty, 120);
});

test("sowing pick reply single and multi", () => {
  assert.deepEqual(parseSowingPickReply("2"), { mode: "single", index: 2 });
  const multi = parseSowingPickReply("1 4000 2 3200");
  assert.equal(multi.mode, "multi");
  assert.deepEqual(multi.picks, [
    { index: 1, qty: 4000 },
    { index: 2, qty: 3200 },
  ]);
  assert.deepEqual(parseSowingPickReply("1:4000 2:3200").picks, [
    { index: 1, qty: 4000 },
    { index: 2, qty: 3200 },
  ]);
});

test("load edit reply कमी / वाजा / cancel", () => {
  assert.deepEqual(parseLoadEditReply("100 कमी करा"), {
    action: "reduce",
    qty: 100,
    hint: "",
  });
  assert.equal(parseLoadEditReply("प्रचंड 26/11 100 वाजा करा").action, "increase");
  assert.equal(parseLoadEditReply("प्रचंड 26/11 100 वाजा करा").qty, 100);
  assert.equal(parseLoadEditReply("CANCEL").action, "cancel");
});

test("datesMatchLoose compares month-day", () => {
  assert.equal(datesMatchLoose("2026-11-26", "2025-11-26"), true);
  assert.equal(datesMatchLoose("26/11/2026", "2026-11-26"), true);
  assert.equal(datesMatchLoose("20/11", "2026-11-26"), false);
});

test("splitPlantVariety Fresh hint", () => {
  const r = splitPlantVariety("टरबूज प्रचंड Fresh");
  assert.equal(r.plant, "टरबूज");
  assert.equal(r.variety, "प्रचंड");
  assert.equal(r.hint, "fresh");
});

test("banana line extracts Batch number", () => {
  const text = `LOAD
TID: 3695
पन्हाळागड मधून 5000 रोपे केळी G9 Batch RB_1601`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].plant, "केळी");
  assert.match(res.lines[0].batchNumber, /RB_?1601/i);
  const pulled = extractBatchFromBlob("केळी G9 Batch RB_1601");
  assert.match(pulled.batchNumber, /RB_?1601/i);
});

test("parseStockListQuery list stock प्रचंड", () => {
  assert.deepEqual(parseStockListQuery("list stock प्रचंड"), {
    plant: "",
    variety: "प्रचंड",
  });
  assert.deepEqual(parseStockListQuery("stock टरबूज प्रचंड"), {
    plant: "टरबूज",
    variety: "प्रचंड",
  });
  assert.equal(parseStockListQuery("stock prachand").variety.toLowerCase(), "prachand");
  assert.equal(parseStockListQuery("hello"), null);
});
