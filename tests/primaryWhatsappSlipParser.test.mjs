import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikePrimarySlip,
  parsePrimarySlip,
} from "../services/primaryWhatsappSlipParser.service.js";

const LAGWAD = `माय अचीवमेंट
प्रायमरी 7 मध्ये
ऐकुण रोप. 22,152
आर 1. 4160
आर 2. 7280
आर 3. 10712
बॉटल ट्रे. 93/2790
बॅच नंबर. 272
लेडीज. 17
पुरुष. 0
अजित पाटील`;

const ENGLISH = `Lagwad
Primary 7
Total plants. 22152
R1. 4160
R2. 7280
R3. 10712
Bottle tray. 93/2790
Batch number. 272
Ladies. 17
Gents. 0
Ajit Patil`;

test("reads the Marathi lagwad sample", () => {
  assert.equal(looksLikePrimarySlip(LAGWAD), true);
  const slip = parsePrimarySlip(LAGWAD);
  assert.equal(slip.ok, true);
  assert.equal(slip.kind, "lagwad");
  assert.equal(slip.shed, "Primary 7");
  assert.equal(slip.batchNumber, "272");
  assert.equal(slip.totalPlants, 22152);
  assert.equal(slip.totalBottles, 2790);
  assert.equal(slip.laboursLadies, 17);
  assert.equal(slip.laboursGents, 0);
  assert.equal(slip.supervisorName, "अजित पाटील");
  assert.deepEqual(
    slip.lines.map((line) => [line.size, line.plants, line.bottles]),
    [
      ["R1", 4160, 524],
      ["R2", 7280, 917],
      ["R3", 10712, 1349],
    ]
  );
  assert.equal(
    slip.lines.reduce((sum, line) => sum + line.bottles, 0),
    2790
  );
});

test("English lagwad matches the Marathi numbers", () => {
  const slip = parsePrimarySlip(ENGLISH);
  assert.equal(slip.ok, true);
  assert.equal(slip.totalPlants, 22152);
  assert.equal(slip.totalBottles, 2790);
  assert.equal(slip.supervisorName, "Ajit Patil");
  assert.deepEqual(
    slip.lines.map((line) => line.bottles),
    [524, 917, 1349]
  );
});

test("ignores extra spaces, missing spaces, and mixed separators", () => {
  const slip = parsePrimarySlip(`माय   अचीवमेंट
प्रायमरी7 मध्ये
ऐकुण रोप:22152
आर1:4160
R 2-7280
R3=10712
बोटल टै.93/2790
बॅचनंबर.272
लेडीज.17
अजित पाटील`);
  assert.equal(slip.ok, true);
  assert.equal(slip.batchNumber, "272");
  assert.equal(slip.shed, "Primary 7");
  assert.equal(slip.lines[0].plants, 4160);
  assert.equal(slip.totalBottles, 2790);
});

test("accepts trays and bottles written the other way", () => {
  const slip = parsePrimarySlip(LAGWAD.replace("93/2790", "2790/93"));
  assert.equal(slip.ok, true);
  assert.equal(slip.totalBottles, 2790);
});

test("rejects a bottle pair that is not 30 apart", () => {
  const slip = parsePrimarySlip(LAGWAD.replace("93/2790", "93/100"));
  assert.equal(slip.ok, false);
  assert.match(slip.error, /30 apart/);
});

test("rejects a total that does not match the sizes", () => {
  const slip = parsePrimarySlip(LAGWAD.replace("22,152", "22000"));
  assert.equal(slip.ok, false);
  assert.match(slip.error, /do not add up/);
});

test("calculates per person from plants and labour, not from the slip", () => {
  const ok = parsePrimarySlip(`${LAGWAD}\nप्रति व्यक्ती. 1303 रोप`);
  assert.equal(ok.ok, true);
  assert.equal(ok.plantsPerPerson, Math.round(22152 / 17));
  const ignored = parsePrimarySlip(`${LAGWAD}\nper person. 1000`);
  assert.equal(ignored.ok, true);
  assert.equal(ignored.plantsPerPerson, Math.round(22152 / 17));
  assert.equal(ignored.supervisorName, "अजित पाटील");
});

test("Lagad Primary 9 slip is primary lagwad and checks ladies per person", () => {
  const text = `Lagad
Primary 9
Total plants 34020
R1 10,710
R2. 10,080
R3.  13,230
Bottle tray. 113/3390
Batch number. 233
Ladies. 21
Gents  0

Prati vyakti rope. 1620`;
  assert.equal(looksLikePrimarySlip(text), true);
  const slip = parsePrimarySlip(text);
  assert.equal(slip.ok, true);
  assert.equal(slip.kind, "lagwad");
  assert.equal(slip.shed, "Primary 9");
  assert.equal(slip.batchNumber, "233");
  assert.equal(slip.totalPlants, 34020);
  assert.equal(slip.totalBottles, 3390);
  assert.equal(slip.trays, 113);
  assert.equal(slip.laboursLadies, 21);
  assert.equal(slip.laboursGents, 0);
  assert.equal(slip.plantsPerPerson, 1620);
  assert.equal(slip.supervisorName, "");
  assert.deepEqual(
    slip.lines.map((line) => [line.size, line.plants]),
    [
      ["R1", 10710],
      ["R2", 10080],
      ["R3", 13230],
    ]
  );
  const ignored = parsePrimarySlip(text.replace("1620", "1500"));
  assert.equal(ignored.ok, true);
  assert.equal(ignored.plantsPerPerson, 1620);
});

test("parses receive pairs", () => {
  const slip = parsePrimarySlip(`प्राथमिक रिसीव
प्रायमरी 7 मध्ये
बॅच नंबर. 272
आर 1
बॉटल ट्रे. 40/1200
आर 2
बॉटल ट्रे. 53/1590
अजित पाटील`);
  assert.equal(slip.ok, true);
  assert.equal(slip.kind, "receive");
  assert.deepEqual(
    slip.lines.map((line) => [line.size, line.bottles]),
    [
      ["R1", 1200],
      ["R2", 1590],
    ]
  );
  assert.equal(slip.totalBottles, 2790);
});

test("parses dispatch plants without bottles", () => {
  const slip = parsePrimarySlip(`Primary dispatch
In primary 7
Total plants. 22152
R1. 4160
R2. 7280
R3. 10712
Batch no. 272
Ajit Patil`);
  assert.equal(slip.ok, true);
  assert.equal(slip.kind, "dispatch");
  assert.equal(slip.totalPlants, 22152);
  assert.equal(slip.totalBottles, 0);
  assert.equal(slip.shed, "Primary 7");
});

test("does not treat a secondary lagwad slip as primary", () => {
  assert.equal(looksLikePrimarySlip("आजची लागवड\nR1- 100\nBatch- 272"), false);
});

test("keeps a written slip date and leaves date empty when none is given", () => {
  const dated = parsePrimarySlip(LAGWAD.replace("प्रायमरी 7 मध्ये", "दिनांक. 16/12/26\nप्रायमरी 7 मध्ये"));
  assert.equal(dated.ok, true);
  assert.equal(dated.date, "2026-12-16");
  assert.equal(parsePrimarySlip(LAGWAD).date, "");
});
