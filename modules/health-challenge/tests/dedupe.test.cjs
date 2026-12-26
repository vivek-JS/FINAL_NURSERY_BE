const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createClock,
  initDataFromConfig,
  DEFAULT_CONFIG,
  tickUserSchedules,
  normalizePhone,
  markTaskSent,
  getDayRecord,
  launchMessage,
} = require("../lib/core.cjs");

describe("health challenge core", () => {
  it("launch text", () => {
    assert.match(launchMessage(), /90-Day Streak/);
  });

  it("launch dedupe per user", () => {
    const data = initDataFromConfig({ ...DEFAULT_CONFIG });
    const phone = normalizePhone(DEFAULT_CONFIG.users[0].phone);
    const user = data.users[phone];
    const today = "2026-12-26";
    markTaskSent(getDayRecord(user, today), today, "launch");
    const clock = createClock(new Date("2026-12-26T20:00:00+05:30"));
    const out = tickUserSchedules({ data, user, phone, clock });
    assert.equal(out.length, 0);
  });
});