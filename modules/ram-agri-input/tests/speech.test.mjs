import test from "node:test";
import assert from "node:assert/strict";
import { VOICE_TYPED_FIELDS } from "../llm/speech.js";

test("V03 voice cannot satisfy typed fields", () => {
  assert.equal(VOICE_TYPED_FIELDS.has("mobile"), true);
  assert.equal(VOICE_TYPED_FIELDS.has("ifsc"), true);
});