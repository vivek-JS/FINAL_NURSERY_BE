import test from "node:test";
import assert from "node:assert/strict";
import {
  formatSowingChangeLine,
  formatSowingChangeList,
  formatVarietyChangeAsk,
  SLIP_SOWING_CHOICE_FOOTER,
} from "../services/whatsappSlipChoiceText.js";

test("sowing change list highlights the date and the quantity", () => {
  const text = formatSowingChangeList("1520", [
    { name: "", date: "19/11", available: 64000 },
    { name: "Old as on 09/12", date: "9/12", available: 21500 },
    { name: "Fresh as on 10/12", date: "10/12", available: 11000 },
  ]);
  assert.equal(
    text,
    [
      "TID 1520",
      "सोइंग बदला",
      "1) *19/11* — बाकी *64,000*",
      "2) *Old as on 09/12* — बाकी *21,500*",
      "3) *Fresh as on 10/12* — बाकी *11,000*",
      "",
      "26/11 1000  06/12 4000",
    ].join("\n")
  );
  assert.equal(formatSowingChangeLine(4, { name: "", date: "1/12", available: 10000 }), "4) *1/12* — बाकी *10,000*");
  assert.doesNotMatch(text, /Watermelon|left/);
});

test("two varieties are asked before the sowing list", () => {
  const text = formatVarietyChangeAsk("INSTANT-5121", [
    { plant: "Papaya", variety: "Taiwan" },
    { plant: "Watermelon", variety: "SImbha" },
  ]);
  assert.match(text, /कोणती variety\?/);
  assert.match(text, /1\) Papaya · Taiwan/);
  assert.match(text, /2\) Watermelon · SImbha/);
  assert.equal(SLIP_SOWING_CHOICE_FOOTER, "1 वरील sowing ने गाडी भरा\n2 sowing बदला");
});
