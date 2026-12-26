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
  processNudges,
  TASK_TYPES,
  handleInboundMessage,
} = require("../lib/core.cjs");

describe("health challenge core", () => {
  it("launch text", () => {
    assert.match(launchMessage(), /90-Day Streak/);
  });

  it("launch sends on launch date even if start date equals today", () => {
    const data = initDataFromConfig({
      challengeStartDate: "2026-12-26",
      launchDate: "2026-12-26",
      users: DEFAULT_CONFIG.users,
    });
    const phone = normalizePhone(DEFAULT_CONFIG.users[0].phone);
    const user = data.users[phone];
    const clock = createClock(new Date("2026-12-26T10:00:00+05:30"));
    const out = tickUserSchedules({ data, user, phone, clock });
    assert.equal(out.length, 1);
    assert.match(out[0].text, /90-Day Streak/);
  });

  it("launch nudge every minute with ready message", () => {
    const data = initDataFromConfig({ ...DEFAULT_CONFIG });
    const phone = normalizePhone(DEFAULT_CONFIG.users[0].phone);
    const user = data.users[phone];
    const today = "2026-12-26";
    const rec = getDayRecord(user, today);
    const sentAt = new Date("2026-12-26T18:00:00+05:30").getTime();
    rec.pending = {
      type: TASK_TYPES.LAUNCH,
      sentAt,
      nudgeCount: 0,
      firstNudgeDelayMs: 0,
    };
    const clock = createClock(new Date("2026-12-26T18:01:01+05:30"));
    const out = processNudges(
      {
        data,
        user,
        phone,
        clock,
        rec,
        launchNudgeIntervalMs: 60_000,
        nudgesEnabled: true,
      },
      []
    );
    assert.equal(out.length, 1);
    assert.match(out[0].text, /Are you ready\? Reply YES or NO/);
  });

  it("does not engage on ONBOARD or punctuation", () => {
    const data = initDataFromConfig({ ...DEFAULT_CONFIG });
    const phone = normalizePhone(DEFAULT_CONFIG.users[0].phone);
    const user = data.users[phone];
    const clock = createClock(new Date("2026-12-26T20:00:00+05:30"));
    const onboard = handleInboundMessage({
      data,
      user,
      clock,
      phone,
      body: "ONBOARD\nRole: buyer\nMobile: 9876543210",
      hasImage: false,
    });
    assert.equal(onboard.engaged, false);
    assert.equal(onboard.replies.length, 0);
    const dots = handleInboundMessage({
      data,
      user,
      clock,
      phone,
      body: "..",
      hasImage: false,
    });
    assert.equal(dots.engaged, false);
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