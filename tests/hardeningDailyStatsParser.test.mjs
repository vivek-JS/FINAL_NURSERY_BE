import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikeHardeningDailyStatsMessage,
  parseHardeningDailyStatsMessage,
} from "../services/hardeningDailyStatsParser.service.js";
import { looksLikeVillageAttendanceMessage } from "../services/villageAttendanceParser.service.js";

const TODAY_SAMPLE = `आज आलेले शेतकरी -5
यूट्यूब सब्सक्रिप्शन-3
फेसबुक-
इंस्टा-1`;

const OLDER_SAMPLE = `किती शेतकरी आज आले -7
यूट्यूब सब्सक्रिप्शन-6
फेसबुक-2
इंस्टा-0`;

test("detects today's hardening farmer + social stats message", () => {
  assert.equal(looksLikeHardeningDailyStatsMessage(TODAY_SAMPLE), true);
  const parsed = parseHardeningDailyStatsMessage(TODAY_SAMPLE);
  assert.equal(parsed.farmersArrived, 5);
  assert.equal(parsed.youtube, 3);
  assert.equal(parsed.facebook, null);
  assert.equal(parsed.insta, 1);
  assert.equal(parsed.matched, 4);
});

test("detects older किती शेतकरी wording and keeps a zero", () => {
  assert.equal(looksLikeHardeningDailyStatsMessage(OLDER_SAMPLE), true);
  const parsed = parseHardeningDailyStatsMessage(OLDER_SAMPLE);
  assert.equal(parsed.farmersArrived, 7);
  assert.equal(parsed.youtube, 6);
  assert.equal(parsed.facebook, 2);
  assert.equal(parsed.insta, 0);
});

test("reads Devanagari digits and spaced dashes", () => {
  const text = `आज आलेले शेतकरी – ५
यूट्यूब सब्सक्रिप्शन : ३
फेसबुक - २
इंस्टाग्राम-१`;
  const parsed = parseHardeningDailyStatsMessage(text);
  assert.equal(looksLikeHardeningDailyStatsMessage(text), true);
  assert.equal(parsed.farmersArrived, 5);
  assert.equal(parsed.youtube, 3);
  assert.equal(parsed.facebook, 2);
  assert.equal(parsed.insta, 1);
});

test("does not treat gad attendance as hardening daily stats", () => {
  const attendance = `गड
नशिराबाद -04
सुनसगाव - 17
एकूण – 46 लेडीस`;
  assert.equal(looksLikeHardeningDailyStatsMessage(attendance), false);
  assert.equal(looksLikeVillageAttendanceMessage(TODAY_SAMPLE), false);
});
