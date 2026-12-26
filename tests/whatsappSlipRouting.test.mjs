import test from "node:test";
import assert from "node:assert/strict";

import {
  dedupePhoneTargets,
  vehicleSlipDmTargets,
} from "../utility/whatsappSlipRouting.js";
import { buildLoadSlipMessage } from "../utility/adminLoadWhatsApp.js";

test("vehicleSlipDmTargets defaults to Vivek only", () => {
  const prev = process.env.WHATSAPP_VEHICLE_SLIP_NUMBERS;
  delete process.env.WHATSAPP_VEHICLE_SLIP_NUMBERS;
  assert.deepEqual(vehicleSlipDmTargets(), ["7588686453"]);
  if (prev != null) process.env.WHATSAPP_VEHICLE_SLIP_NUMBERS = prev;
});

test("dedupePhoneTargets by last 10 digits", () => {
  assert.deepEqual(
    dedupePhoneTargets(["7588686453", "917588686453", "7588686453"]),
    ["7588686453"]
  );
});

test("partial load slip heading is भरायचे बाकी not गाडी भरली", () => {
  const body = buildLoadSlipMessage(
    { transportId: "1650", vehicleNumber: "MH01" },
    { remaining: "टरबुज maxx — 2k left" }
  );
  assert.match(body, /^या गाडीत भरायचे बाकी/);
  assert.doesNotMatch(body, /^गाडी भरली/);
});

test("filled load slip heading is गाडी भरली", () => {
  const body = buildLoadSlipMessage(
    { transportId: "1650", vehicleNumber: "MH01" },
    { plants: 6000, detail: "पन्हाळगड मधून 6000 रोपे" }
  );
  assert.match(body, /^गाडी भरली/);
});