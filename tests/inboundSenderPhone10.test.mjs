import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inboundSenderPhone10 } from "../services/whatsappFarmerVisitInbound.service.js";

describe("inboundSenderPhone10", () => {
  it("uses senderPhone for group messages, not the group JID tail", () => {
    const phone = inboundSenderPhone10({
      chatJid: "917588686452-1482121299@g.us",
      from: "917588686452-1482121299@g.us",
      senderPhone: "7447766452",
      author: "917447766452@s.whatsapp.net",
    });
    assert.equal(phone, "7447766452");
  });

  it("does not return the group id digits when sender is missing", () => {
    const phone = inboundSenderPhone10({
      chatJid: "917588686452-1482121299@g.us",
      from: "917588686452-1482121299@g.us",
      senderPhone: "",
      author: "",
    });
    assert.equal(phone, "");
  });

  it("uses from for DMs", () => {
    const phone = inboundSenderPhone10({
      chatJid: "917447766452@s.whatsapp.net",
      from: "917447766452@s.whatsapp.net",
    });
    assert.equal(phone, "7447766452");
  });
});
