import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractEditedText } from "../services/whatsapp/messageAdapter.js";

describe("extractEditedText", () => {
  it("reads conversation string", () => {
    assert.equal(extractEditedText({ conversation: "शरद पटेल" }), "शरद पटेल");
  });

  it("reads extended text", () => {
    assert.equal(
      extractEditedText({ extendedTextMessage: { text: "Laximan · anturli" } }),
      "Laximan · anturli"
    );
  });

  it("reads image caption edit", () => {
    assert.equal(
      extractEditedText({ imageMessage: { caption: "गुरुदास चौधरी" } }),
      "गुरुदास चौधरी"
    );
  });

  it("returns empty for blank", () => {
    assert.equal(extractEditedText(null), "");
    assert.equal(extractEditedText({}), "");
  });
});
