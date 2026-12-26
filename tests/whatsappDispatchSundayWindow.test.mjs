import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startOfIstSunday, whatsappDispatchMatchSince } from "../services/secondaryHardeningDispatch/logic.js";

function istMidnight(isoDate) {
  return new Date(`${isoDate}T00:00:00+05:30`).getTime();
}

describe("whatsapp dispatch Sunday window", () => {
  it("on Wednesday looks from that week's Sunday", () => {
    const now = new Date("2026-12-23T20:36:00+05:30");
    assert.equal(startOfIstSunday(now).getTime(), istMidnight("2026-12-20"));
    assert.equal(whatsappDispatchMatchSince(now).getTime(), istMidnight("2026-12-20"));
  });

  it("on Sunday looks from that same Sunday", () => {
    const now = new Date("2026-12-20T08:00:00+05:30");
    assert.equal(startOfIstSunday(now).getTime(), istMidnight("2026-12-20"));
  });

  it("on Saturday still looks from the Sunday that started the week", () => {
    const now = new Date("2026-12-26T23:10:00+05:30");
    assert.equal(startOfIstSunday(now).getTime(), istMidnight("2026-12-20"));
  });

  it("on the next Sunday rolls the window forward", () => {
    const now = new Date("2026-12-27T00:05:00+05:30");
    assert.equal(startOfIstSunday(now).getTime(), istMidnight("2026-12-27"));
  });
});
