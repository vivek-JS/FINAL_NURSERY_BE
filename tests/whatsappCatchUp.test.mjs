import test from "node:test";
import assert from "node:assert/strict";
import { selectCatchUpMessages } from "../services/whatsapp/catchUpMessages.js";

const msg = (id, seconds) => ({ key: { id }, messageTimestamp: seconds });

test("after a disconnect, only unread messages are read, oldest first", () => {
  const leftAt = Date.parse("2026-12-11T04:20:00.000Z");
  const picked = selectCatchUpMessages({
    type: "append",
    cursorTs: leftAt,
    seenIds: new Set(["already"]),
    messages: [
      msg("old", leftAt / 1000 - 60),
      msg("already", leftAt / 1000 + 5),
      msg("second", leftAt / 1000 + 20),
      msg("first", leftAt / 1000 + 10),
    ],
  });
  assert.deepEqual(
    picked.map((row) => row.key.id),
    ["first", "second"]
  );
});

test("a live message is read even when it is older than the cursor", () => {
  const picked = selectCatchUpMessages({
    type: "notify",
    cursorTs: Date.parse("2026-12-11T04:20:00.000Z"),
    messages: [msg("live", 1)],
  });
  assert.deepEqual(
    picked.map((row) => row.key.id),
    ["live"]
  );
});

test("history sync is not treated as new chat", () => {
  const picked = selectCatchUpMessages({
    type: "history",
    cursorTs: 1,
    messages: [msg("old", 2)],
  });
  assert.equal(picked.length, 0);
});
