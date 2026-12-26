import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sessionKeyOf } from "../services/secondaryHardeningDispatch/inbound.js";

describe("sessionKeyOf", () => {
  it("keeps one DM session per chat", () => {
    assert.equal(
      sessionKeyOf({
        chatJid: "917447766452@s.whatsapp.net",
        from: "917447766452@s.whatsapp.net",
        senderPhone: "7447766452",
      }),
      "917447766452@s.whatsapp.net"
    );
  });

  it("gives each group sender their own session", () => {
    const group = "917588686452-1482121299@g.us";
    const a = sessionKeyOf({
      chatJid: group,
      from: group,
      senderPhone: "7447766452",
      author: "917447766452@s.whatsapp.net",
    });
    const b = sessionKeyOf({
      chatJid: group,
      from: group,
      senderPhone: "9595996452",
      author: "919595996452@s.whatsapp.net",
    });
    assert.equal(a, `${group}#7447766452`);
    assert.equal(b, `${group}#9595996452`);
    assert.notEqual(a, b);
  });

  it("matches a later group reply that only has the phone author", () => {
    const group = "917588686452-1482121299@g.us";
    assert.equal(
      sessionKeyOf({
        chatJid: group,
        from: group,
        senderPhone: "",
        author: "917447766452@s.whatsapp.net",
      }),
      `${group}#7447766452`
    );
  });
});
