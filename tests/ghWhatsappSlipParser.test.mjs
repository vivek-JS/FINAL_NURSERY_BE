import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalShedName,
  ghCommandAllowed,
  parseGhWhatsappMessage,
} from "../services/ghWhatsappSlipParser.service.js";

test("gh ready reads mortality after the hyphen and a second sowing", () => {
  const parsed = parseGhWhatsappMessage(`gh ready
gh15 13000-123
 ghtaiwan 3000.`);
  assert.equal(parsed.kind, "ready");
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].shedName, "");
  assert.equal(parsed.lines[0].varietyKey, "gh15");
  assert.equal(parsed.lines[0].plants, 13000);
  assert.equal(parsed.lines[0].mortality, 123);
  assert.equal(parsed.lines[0].sellable, 12877);
  assert.equal(parsed.lines[0].readyInDays, 0);
  assert.equal(parsed.lines[1].varietyKey, "ghtaiwan");
  assert.equal(parsed.lines[1].plants, 3000);
  assert.equal(parsed.lines[1].mortality, 0);
  assert.equal(parsed.lines[1].sellable, 3000);
  assert.equal(parsed.lines[1].readyInDays, 0);
});

test("a trailing number is days until ready, and a shed can still lead the line", () => {
  const parsed = parseGhWhatsappMessage(`gh ready
gh15 13000-123 3
ghtaiwan 3000 3`);
  assert.equal(parsed.lines[0].readyInDays, 3);
  assert.equal(parsed.lines[0].sellable, 12877);
  assert.equal(parsed.lines[1].varietyKey, "ghtaiwan");
  assert.equal(parsed.lines[1].readyInDays, 3);
  const withShed = parseGhWhatsappMessage("gh ready\nविशालगड gh15 13000-123 3");
  assert.equal(withShed.lines[0].shedName, "Vishalgad");
  assert.equal(withShed.lines[0].readyInDays, 3);
});

test("gh pending uses the same line and gh alone is the list", () => {
  const pending = parseGhWhatsappMessage("gh pending\nghtaiwan 3000");
  assert.equal(pending.kind, "pending");
  assert.equal(pending.lines[0].varietyKey, "ghtaiwan");
  assert.equal(parseGhWhatsappMessage("gh").kind, "list");
  assert.equal(parseGhWhatsappMessage("GH Ready").kind, "ready");
});

test("a number reply is a pick and other slips are left alone", () => {
  assert.deepEqual(parseGhWhatsappMessage("1 3").numbers, [1, 3]);
  assert.deepEqual(parseGhWhatsappMessage("1,2").numbers, [1, 2]);
  assert.equal(parseGhWhatsappMessage("return 1479 प्रचंड 2000"), null);
});

test("gh is allowed in the sowing group and in an admin direct chat", () => {
  const groupJids = ["120363020500385104@g.us"];
  const adminPhones = ["7588686452"];
  assert.equal(
    ghCommandAllowed({
      chatJid: "120363020500385104@g.us",
      from: "120363020500385104@g.us",
      groupJids,
      adminPhones,
    }),
    true
  );
  assert.equal(
    ghCommandAllowed({
      chatJid: "917588686452@s.whatsapp.net",
      from: "917588686452@s.whatsapp.net",
      groupJids,
      adminPhones,
    }),
    true
  );
  assert.equal(
    ghCommandAllowed({
      chatJid: "919999999999@s.whatsapp.net",
      from: "919999999999@s.whatsapp.net",
      groupJids,
      adminPhones,
    }),
    false
  );
});

test("shed aliases and a mortality larger than the plants", () => {
  assert.equal(canonicalShedName("विशाळगड"), "Vishalgad");
  assert.equal(canonicalShedName("पन्हाळगड"), "Panhalgad");
  const parsed = parseGhWhatsappMessage("gh ready\nविशालगड gh15 10-10");
  assert.equal(parsed.lines[0].error, "qty");
});
