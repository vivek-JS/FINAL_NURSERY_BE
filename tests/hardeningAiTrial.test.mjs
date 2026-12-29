import test from "node:test";
import assert from "node:assert/strict";
import {
  inventedQuantities,
  maskPhones,
  normalizeAiReading,
  runHardeningAiTrial,
  worthAskingAi,
} from "../services/secondaryHardeningDispatch/aiTrial.js";

test("phone numbers are removed, load numbers stay", () => {
  assert.equal(maskPhones("किरण 7558391080 पुरंदर 1601 2800"), "किरण [phone] पुरंदर 1601 2800");
  assert.equal(maskPhones("+91 75583 91080 ला सांगा"), "[phone] ला सांगा");
  assert.equal(maskPhones("७५५८३९१०८० गाडी"), "[phone] गाडी");
  assert.equal(maskPhones("पुरंदर 1601     2800"), "पुरंदर 1601     2800");
  assert.equal(maskPhones("देवगिरी 1601 10572"), "देवगिरी 1601 10572");
  assert.equal(maskPhones("पुरंदर 1601 2800 312 111"), "पुरंदर 1601 2800 312 111");
  assert.equal(maskPhones("Vinod (7020147651)"), "Vinod ([phone])");
});

test("chatter is not sent to AI", () => {
  assert.equal(worthAskingAi("किरणच्या गाडीत पुरंदरचे 2800 टाका"), true);
  assert.equal(worthAskingAi("गाडी रिकामी करा"), true);
  assert.equal(worthAskingAi("Good morning"), false);
  assert.equal(worthAskingAi("ok"), false);
  assert.equal(worthAskingAi("https://example.com/123"), false);
  assert.equal(worthAskingAi("1".repeat(600)), false);
});

test("a quantity that is not in the message is flagged", () => {
  assert.deepEqual(inventedQuantities("पुरंदर १६०१ २८००", [{ qty: 2800 }]), []);
  assert.deepEqual(inventedQuantities("पुरंदर 10,572", [{ qty: 10572 }]), []);
  assert.deepEqual(inventedQuantities("पुरंदर 2800", [{ qty: 28000 }, { qty: 0 }]), [28000]);
});

test("AI output is cleaned and an unknown intent is refused", () => {
  const reading = normalizeAiReading({ intent: "load", lines: [{ shed: "पुरंदर", qty: "2800" }], confidence: "sure" });
  assert.equal(reading.intent, "LOAD");
  assert.equal(reading.lines[0].qty, 2800);
  assert.equal(reading.lines[0].batch, "");
  assert.equal(reading.confidence, "low");
  assert.throws(() => normalizeAiReading({ intent: "DELETE_ALL", lines: [] }));
});

test("the trial does nothing unless it is switched on", async () => {
  delete process.env.WHATSAPP_HARDENING_AI_TRIAL;
  assert.equal(await runHardeningAiTrial({ id: "x", body: "पुरंदर 2800 टाका", chatJid: "1@g.us" }), null);
});
