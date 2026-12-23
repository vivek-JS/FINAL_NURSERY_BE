import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedSource } from "../services/whatsappSowingInbound.service.js";

test("sowing slips are accepted from personal chats and the sowing group", () => {
  const prev = {
    sowing: process.env.WHATSAPP_SOWING_GROUP_JID,
    allowed: process.env.WHATSAPP_ALLOWED_GROUP_JIDS,
    load: process.env.WHATSAPP_LOAD_GROUP_JIDS,
  };
  process.env.WHATSAPP_SOWING_GROUP_JID = "120363020500385104@g.us";
  process.env.WHATSAPP_ALLOWED_GROUP_JIDS = "";
  process.env.WHATSAPP_LOAD_GROUP_JIDS = "";
  try {
    assert.equal(
      isAllowedSource({
        chatJid: "919876543210@s.whatsapp.net",
        from: "919876543210@s.whatsapp.net",
      }),
      true
    );
    assert.equal(
      isAllowedSource({
        chatJid: "120363020500385104@g.us",
        from: "120363020500385104@g.us",
      }),
      true
    );
    assert.equal(
      isAllowedSource({
        chatJid: "120363999999999999@g.us",
        from: "120363999999999999@g.us",
      }),
      false
    );
  } finally {
    process.env.WHATSAPP_SOWING_GROUP_JID = prev.sowing;
    process.env.WHATSAPP_ALLOWED_GROUP_JIDS = prev.allowed;
    process.env.WHATSAPP_LOAD_GROUP_JIDS = prev.load;
  }
});
