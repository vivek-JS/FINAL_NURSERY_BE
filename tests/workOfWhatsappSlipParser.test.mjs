import test from "node:test";
import assert from "node:assert/strict";
import { looksLikeLagwadSlipMessage, parseLagwadSlip } from "../services/lagwadWhatsappSlipParser.service.js";
import { looksLikeSowingSlipMessage, parseSowingSlipRegex } from "../services/sowingWhatsappSlipParser.service.js";
import { looksLikeVillageAttendanceMessage } from "../services/villageAttendanceParser.service.js";
import { looksLikeWorkOfMessage, parseWorkOfSlip } from "../services/workOfWhatsappSlipParser.service.js";

const WORK = `1) केळी लागवड 43,584 बॅच 1601 राजगड
2)केळी मेकअप केला व कॅरेट भरून घेतले
3)टरबुज व पपई मेकअप केला व कॅरेट भरून घेतले
4)8 केव्हिटी ट्रे भरून घेतले बेड वर लावून घेतले
5)खाली कॅरेट च्या गाड्या खाली केल्या
6)टरबुज ची टरफले काढून घेतले
7) केळी रोपे शिपटींग केले
8)टरबुज ची जागा बदल केली
9)केळी टरबूज dispach  21,226 केळी , 9,000 प्रचंड , 10,000 भुजंग, 9,000 simbha , 680 15 नंबर

   ऐकूण लेडीस - 91 मुले 07`;

const LAGWAD = `आजची लागवड-
Batch Number- 1601 RB
R1- 36864
R3- 6720
Total- 43584
Gents-0
Ladies-11
Shade name -राजगड`;

test("daily work list is work-of, not lagwad or sowing", () => {
  assert.equal(looksLikeWorkOfMessage(WORK), true);
  assert.equal(looksLikeLagwadSlipMessage(WORK), false);
  assert.equal(looksLikeSowingSlipMessage(WORK), false);
  assert.equal(looksLikeVillageAttendanceMessage(WORK), false);

  const work = parseWorkOfSlip(WORK);
  assert.equal(work.tasks.length, 9);
  assert.equal(work.tasks[0].text, "केळी लागवड 43,584 बॅच 1601 राजगड");
  assert.match(work.tasks[8].text, /dispach/);
  assert.equal(work.laboursLadies, 91);
  assert.equal(work.laboursGents, 7);

  const sown = parseSowingSlipRegex(WORK);
  assert.equal(sown.items.length, 0);
  assert.equal(parseLagwadSlip(WORK).items.length, 0);
});

test("shade-name lagwad slip stays lagwad and is not sowing or work-of", () => {
  assert.equal(looksLikeLagwadSlipMessage(LAGWAD), true);
  assert.equal(looksLikeWorkOfMessage(LAGWAD), false);
  assert.equal(looksLikeSowingSlipMessage(LAGWAD), false);
  assert.equal(parseSowingSlipRegex(LAGWAD).items.length, 0);
  const lagwad = parseLagwadSlip(LAGWAD);
  assert.equal(lagwad.items.length, 1);
  assert.equal(lagwad.items[0].rawShed, "राजगड");
  assert.equal(lagwad.items[0].totalPlants, 43584);
});
