import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikeVillageAttendanceMessage,
  parseVillageAttendanceMessage,
} from "../services/villageAttendanceParser.service.js";
import { parseCrateFollowMessage } from "../services/secondaryHardeningDispatch/parser.js";

const SECONDARY_SAMPLE = `गड  
नशिराबाद -04
सुनसगाव - 17
भुसावळ  – 02
 तरसोद  – 01
शेळगाव -  13
शिंदी     -9

एकूण –  46लेडीस
मुले=3`;

const PRIMARY_SAMPLE = `प्रायमरी 
1/वराडसिम. 3
2/नशिराबाद.  4
3/सुनसगाव.   1
4/शेळगाव.     7
5/वाजोळा.   1
6/तरसोद.    6
ऐकुण लेडीज. 22`;

test("parses a note after the village count and keeps a zero", () => {
  const text = `गड
नशिराबाद -05
सुनसगाव - 14
भुसावळ  – 02
 तरसोद  – 01
शेळगाव -  0
शिंदी     -8 (  2 मुली मशीन वर )

एकूण –  30 लेडीस
मुले=2`;
  assert.equal(looksLikeVillageAttendanceMessage(text), true);
  const res = parseVillageAttendanceMessage(text);
  assert.equal(res.section, "secondary");
  assert.equal(res.villages.length, 6);
  assert.equal(res.villages.find((v) => v.villageName === "शिंदी")?.count, 8);
  assert.equal(res.villages.find((v) => v.villageName === "शेळगाव")?.count, 0);
  assert.equal(res.villageSum, 30);
  assert.equal(res.totalLadies, 30);
  assert.equal(res.totalGents, 2);
});

test("detects both primary and secondary gad attendance messages", () => {
  assert.equal(looksLikeVillageAttendanceMessage(SECONDARY_SAMPLE), true);
  assert.equal(looksLikeVillageAttendanceMessage(PRIMARY_SAMPLE), true);
  assert.equal(looksLikeVillageAttendanceMessage("1) टरबूज - 8820 गणराज (8.5 pkt)"), false);
});

test("parses secondary gad attendance accurately", () => {
  const res = parseVillageAttendanceMessage(SECONDARY_SAMPLE);
  assert.equal(res.section, "secondary");
  assert.equal(res.category, "gad");
  assert.equal(res.gadRequired, false);
  assert.equal(res.villages.length, 6);
  assert.deepEqual(res.villages, [
    { villageName: "नशिराबाद", count: 4 },
    { villageName: "सुनसगाव", count: 17 },
    { villageName: "भुसावळ", count: 2 },
    { villageName: "तरसोद", count: 1 },
    { villageName: "शेळगाव", count: 13 },
    { villageName: "शिंदी", count: 9 },
  ]);
  assert.equal(res.totalLadies, 46);
  assert.equal(res.totalGents, 3);
  assert.equal(res.totalMule, 3);
  assert.equal(res.totalWorkers, 49);
});

const GAD_SAMPLE_44 = `गड  
नशिराबाद -04
सुनसगाव - 13
भुसावळ  – 02
 तरसोद  – 01
शेळगाव -  14
शिंदी     -10

एकूण –  44 लेडीस
मुले=3`;

test("parses गड category with ladies + मुले; Gad/Shed optional", () => {
  assert.equal(looksLikeVillageAttendanceMessage(GAD_SAMPLE_44), true);
  const res = parseVillageAttendanceMessage(GAD_SAMPLE_44);
  assert.equal(res.category, "gad");
  assert.equal(res.gadRequired, false);
  assert.equal(res.section, "secondary");
  assert.equal(res.villages.length, 6);
  assert.equal(res.villageSum, 44);
  assert.equal(res.totalLadies, 44);
  assert.equal(res.totalGents, 3);
  assert.equal(res.totalMule, 3);
  assert.equal(res.totalWorkers, 47);
});

test("parses primary attendance accurately", () => {
  const res = parseVillageAttendanceMessage(PRIMARY_SAMPLE);
  assert.equal(res.section, "primary");
  assert.equal(res.villages.length, 6);
  assert.deepEqual(res.villages, [
    { villageName: "वराडसिम", count: 3 },
    { villageName: "नशिराबाद", count: 4 },
    { villageName: "सुनसगाव", count: 1 },
    { villageName: "शेळगाव", count: 7 },
    { villageName: "वाजोळा", count: 1 },
    { villageName: "तरसोद", count: 6 },
  ]);
  assert.equal(res.totalLadies, 22);
  assert.equal(res.totalGents, 0);
  assert.equal(res.totalWorkers, 22);
});

const MOTHI_SAMPLE = `मोठी मुले व मशीन 
1)वराडसिम-0
2)नशिराबाद- 10
3) भुसावळ -01
4) वांजोळा-01
5) उत्तम माणसे -1
एकूण मुले =13
मशीन लेडीज -0`;

test("parses मोठी मुले व मशीन category without double-counting", () => {
  assert.equal(looksLikeVillageAttendanceMessage(MOTHI_SAMPLE), true);
  const res = parseVillageAttendanceMessage(MOTHI_SAMPLE);
  assert.equal(res.category, "mothi_mule_machine");
  assert.equal(res.section, "machine");
  assert.equal(res.gadRequired, false);
  assert.equal(res.villages.length, 5);
  assert.equal(res.totalMule, 13);
  assert.equal(res.totalGents, 13);
  assert.equal(res.machineLadies, 0);
  assert.equal(res.totalLadies, 0);
  assert.equal(res.totalWorkers, 13);
});

const SHED_STOCK_SAMPLE = `देवगिरी मिक्स   1704
प्रतापगड SB   1680
प्रतापगड मिक्स  624
पुरंदर  मिक्स    492
   टोटल  =4500`;

const SOCIAL_STATS_SAMPLE = `किती शेतकरी आज आले -7
यूट्यूब सब्सक्रिप्शन-6
फेसबुक-2
इंस्टा-0`;

test("shed plant-stock totals are not village attendance", () => {
  assert.equal(looksLikeVillageAttendanceMessage(SHED_STOCK_SAMPLE), false);
  const res = parseVillageAttendanceMessage(SHED_STOCK_SAMPLE);
  assert.equal(res.villages.length, 0);
  assert.equal(res.totalLadies, 0);
  assert.equal(res.totalWorkers, 0);
});

test("youtube facebook instagram and farmer-visit stats are not village attendance", () => {
  assert.equal(looksLikeVillageAttendanceMessage(SOCIAL_STATS_SAMPLE), false);
  const res = parseVillageAttendanceMessage(SOCIAL_STATS_SAMPLE);
  assert.equal(res.villages.length, 0);
  assert.equal(res.totalLadies, 0);
  assert.equal(res.totalWorkers, 0);
});

test("हजेरी primary sheets are not dispatch load lines", () => {
  assert.equal(looksLikeVillageAttendanceMessage(PRIMARY_SAMPLE), true);
  assert.equal(parseCrateFollowMessage(PRIMARY_SAMPLE), null);
});
