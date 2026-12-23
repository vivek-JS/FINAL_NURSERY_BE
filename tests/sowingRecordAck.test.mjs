import test from "node:test";
import assert from "node:assert/strict";
import { ackTargetJid, buildSowingRecordAckMessage } from "../services/sowingRecordAck.service.js";

test("ack says sowing record is done and lists the entered lines", () => {
  const text = buildSowingRecordAckMessage({
    sowDate: "2026-12-22",
    items: [{ plantName: "Papaya", subtypeName: "Pandurang", plantsSowed: 60720 }],
  });
  assert.equal(
    text,
    ["Sowing record झाली आहे", "दिनांक 22/12/2026", "• Papaya Pandurang — 60,720"].join("\n")
  );
});

test("ack falls back to the sowing group when the slip has no WhatsApp jid", () => {
  const prev = process.env.WHATSAPP_SOWING_GROUP_JID;
  process.env.WHATSAPP_SOWING_GROUP_JID = "120363020500385104@g.us";
  assert.equal(ackTargetJid("erp-manual"), "120363020500385104@g.us");
  assert.equal(ackTargetJid("120363020500385104@g.us"), "120363020500385104@g.us");
  process.env.WHATSAPP_SOWING_GROUP_JID = prev;
});
