import assert from "node:assert/strict";
import test from "node:test";
import { rbMixUsesKondhanaBucket } from "../services/whatsappHardeningLoadApply.service.js";

test("a named shed is not rewritten onto Kondhana", () => {
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "पुरंदर"), false);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "Purandar"), false);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "देवगिरी"), false);
});

test("Kondhana, or no shed, still uses the RB Mix Kondhana bucket", () => {
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", ""), true);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "कोंढाणा"), true);
  assert.equal(rbMixUsesKondhanaBucket("RB Mix", "Kondhana"), true);
  assert.equal(rbMixUsesKondhanaBucket("RB 1811", "कोंढाणा"), false);
});
