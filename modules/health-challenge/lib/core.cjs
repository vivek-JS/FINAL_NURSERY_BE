const fs = require("fs");
const { dietTipForDay, quoteForDay, DAY1_HARD_QUOTE } = require("./content.cjs");

const TIMEZONE = "Asia/Kolkata";
const TOTAL_DAYS = 90;

const DEFAULT_CONFIG = {
  challengeStartDate: "2026-12-27",
  launchDate: "2026-12-26",
  users: [
    { name: "Vivek", phone: "917588686453" },
    { name: "Wife", phone: "919876543211" },
  ],
};

const WATER_HOURS = [7, 9, 11, 13, 15, 17, 19];
/** Throttle failed launch sends so the 1s scheduler does not spam. */
const LAUNCH_SEND_RETRY_MS = 30_000;

const TASK_TYPES = {
  LAUNCH: "launch",
  WAKE: "wake",
  RUN: "run",
  WATER: "water",
  DIET: "diet",
  EVENING: "evening",
  PRAYER: "prayer",
  DAY_RESULT: "day_result",
};

const SAFETY_EMERGENCY =
  "⚠️ Please stop exercising right away and call 112 if symptoms are severe. Reply SAFE when a doctor says you are okay to continue daily messages.";

const SAFETY_REST =
  "🙏 Rest is okay. I will pause nudges for today. Reply RESUME when you want tasks again tomorrow or later today.";

const SAFETY_MEDICAL =
  "Please check with your doctor before running, breathing practices, or big water changes if you have heart, BP, kidney, joint issues, or pregnancy.";

const SAFETY_EATING =
  "I hear you. Food should not feel like punishment. I will pause diet tips. Please consider speaking with a doctor or counsellor who can support you.";

const SAFETY_CRISIS =
  "I am really glad you told me. You matter. Please reach Tele-MANAS 14416 (24/7) or call 112 if you are in danger. I will pause challenge messages until you reply SAFE.";

function normalizePhone(raw) {
  if (!raw) return "";
  let s = String(raw).replace(/@c\.us$|@lid$/i, "").replace(/\D/g, "");
  if (s.length === 10) s = "91" + s;
  return s;
}

function createClock(now = new Date()) {
  return {
    now: () => now,
    setNow(d) {
      now = d instanceof Date ? d : new Date(d);
    },
    istDateString() {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);
    },
    istParts() {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "numeric",
        minute: "numeric",
        hour12: false,
      }).formatToParts(now);
      const get = (t) => parts.find((p) => p.type === t)?.value;
      return {
        year: get("year"),
        month: get("month"),
        day: get("day"),
        hour: Number(get("hour")),
        minute: Number(get("minute")),
      };
    },
  };
}

function daysBetween(startIso, endIso) {
  const start = new Date(startIso + "T00:00:00+05:30");
  const end = new Date(endIso + "T00:00:00+05:30");
  return Math.floor((end - start) / 86400000);
}

function getChallengeDay(data, clock) {
  const today = clock.istDateString();
  const diff = daysBetween(data.challengeStartDate, today);
  if (diff < 0) return 0;
  if (diff >= TOTAL_DAYS) return TOTAL_DAYS + 1;
  return diff + 1;
}

function defaultDayRecord() {
  return {
    wake: null,
    run: null,
    runProof: false,
    water: [null, null, null, null, null, null, null],
    prayer: null,
    pending: null,
    tasksSent: {},
    dayResultSent: false,
    eveningSent: false,
    streakFinalized: false,
  };
}

function ensureUser(data, phone, name) {
  const key = normalizePhone(phone);
  if (!data.users[key]) {
    data.users[key] = {
      name: name || "Friend",
      enrolled: false,
      paused: false,
      safetyHold: false,
      restDay: false,
      restDayDate: null,
      dietPaused: false,
      streak: 0,
      summarySent: false,
      days: {},
    };
  }
  return data.users[key];
}

function getDayRecord(user, dateStr) {
  if (!user.days[dateStr]) user.days[dateStr] = defaultDayRecord();
  return user.days[dateStr];
}

function taskKey(dateStr, slot) {
  return `${dateStr}:${slot}`;
}

function markTaskSent(dayRec, dateStr, slot) {
  dayRec.tasksSent[taskKey(dateStr, slot)] = true;
}

function wasTaskSent(dayRec, dateStr, slot) {
  return !!dayRec.tasksSent[taskKey(dateStr, slot)];
}

function confirmLaunchDelivered(data, user, dateStr) {
  const rec = getDayRecord(user, dateStr);
  markTaskSent(rec, dateStr, TASK_TYPES.LAUNCH);
  data.launchSent = true;
  rec.launchAttemptAt = null;
  rec.launchDelivered = true;
}

/** Launch used to be marked before WhatsApp send; clear so delivery can retry. */
function migrateStuckLaunchMarks(data, clock) {
  const today = clock.istDateString();
  if (today !== data.launchDate) return;
  let changed = false;
  for (const key of Object.keys(data.users || {})) {
    const user = data.users[key];
    const rec = user?.days?.[today];
    if (!rec?.tasksSent) continue;
    const launchKey = taskKey(today, TASK_TYPES.LAUNCH);
    if (!rec.tasksSent[launchKey] || rec.launchDelivered) continue;
    delete rec.tasksSent[launchKey];
    if (rec.pending?.type === TASK_TYPES.LAUNCH) rec.pending = null;
    rec.launchAttemptAt = null;
    changed = true;
  }
  if (changed) data.launchSent = false;
  return changed;
}

function parseYesNo(text) {
  const t = (text || "").trim().toLowerCase();
  if (["yes", "y", "done", "haan", "ha", "हाँ", "हां"].includes(t)) return "yes";
  if (["no", "n", "nahi", "nah", "नहीं"].includes(t)) return "no";
  if (["later", "busy"].includes(t)) return "later";
  if (t === "status") return "status";
  if (t === "stop") return "stop";
  if (t === "resume") return "resume";
  if (t === "safe") return "safe";
  return "other";
}

/** Ram Agri / other ERP WhatsApp DM flows — health must not claim these. */
function isOtherErpWhatsappCommand(body) {
  const first = String(body || "")
    .trim()
    .split(/\r?\n/)[0]
    .trim();
  if (!first) return false;
  return /^(onboard|sell|purchase|help|stock|balance|cancel|confirm|query|नोंदणी|विक्री|खरेदी|मदत|स्टॉक|बाकी|रद्द)\b/i.test(
    first
  );
}

function healthResult(replies, { mutations = false, engaged = false } = {}) {
  return { replies: replies || [], mutations, engaged: Boolean(engaged) };
}

function waterDoneCount(dayRec) {
  return dayRec.water.filter((w) => w === true).length;
}

function dayCountsAsSuccess(dayRec) {
  const waterOk = waterDoneCount(dayRec) >= 5;
  const runOk = dayRec.run === true || dayRec.runProof === true;
  const prayerOk = dayRec.prayer === true;
  return waterOk && runOk && prayerOk;
}

function anythingDoneToday(dayRec) {
  if (dayRec.wake === true || dayRec.run === true || dayRec.runProof) return true;
  if (dayRec.prayer === true) return true;
  if (dayRec.water.some((w) => w === true)) return true;
  return false;
}

function launchMessage() {
  return (
    "🎯 Tomorrow morning our 90-Day Streak begins! 💪\n" +
    "Wake up 5:30. Keep shoes, clothes and water bottle ready tonight.\n" +
    '🌟 "You don\'t need a perfect start. Just start."\n' +
    "Are you ready? YES/NO"
  );
}

function buildEveningWithScore(dayIndex, rec) {
  const quote = quoteForDay(dayIndex);
  const scoreParts = [
    `Water ${waterDoneCount(rec)}/7`,
    rec.run === true || rec.runProof ? "Run ✅" : "Run —",
    rec.prayer === true ? "Prayer ✅" : "Prayer —",
  ];
  return `🌟 ${quote}\nToday: ${scoreParts.join(" | ")}`;
}

function buildStatus(data, user, clock) {
  const dayIndex = getChallengeDay(data, clock);
  const today = clock.istDateString();
  const rec = getDayRecord(user, today);
  const runLabel =
    rec.runProof || rec.run === true ? "done" : rec.run === false ? "missed" : "pending";
  const prayerLabel =
    rec.prayer === true ? "done" : rec.prayer === false ? "missed" : "pending";
  return (
    `Day ${dayIndex}/90\n` +
    `Water ${waterDoneCount(rec)}/7\n` +
    `Run: ${runLabel}\n` +
    `Prayer: ${prayerLabel}\n` +
    `Streak: ${user.streak} day(s)`
  );
}

function buildDayResult(user, clock, dayIndex, rec) {
  const success = dayCountsAsSuccess(rec);
  let line;
  if (dayIndex === 1 && !anythingDoneToday(rec)) {
    line = DAY1_HARD_QUOTE;
  } else if (success) {
    line = `🔥 Day ${dayIndex} complete! Streak: ${user.streak}.`;
  } else {
    line = `Day ${dayIndex} logged. Streak: ${user.streak}.`;
  }
  if ([30, 60, 90].includes(dayIndex) && success) {
    line += `\n🎉 Milestone Day ${dayIndex}! Amazing work.`;
  }
  return line + "\n😴 Phone down, sleep by 10.";
}

function detectSafety(text) {
  const t = (text || "").toLowerCase();
  if (
    /suicid|kill myself|hurt myself|self.?harm|want to die|end my life|खुद को|आत्महत्या/.test(
      t
    )
  ) {
    return "crisis";
  }
  if (
    /chest pain|fainting|faint|severe breathlessness|can't breathe|cannot breathe|बेहोश|सीने में दर्द/.test(
      t
    )
  ) {
    return "emergency";
  }
  if (/sick|fever|injured|injury|period pain|cramp|बीमार|चोट|पीरियड/.test(t)) {
    return "rest";
  }
  if (/heart problem|bp |blood pressure|kidney|joint|pregnant|गर्भ|दिल|किडनी/.test(t)) {
    return "medical";
  }
  if (/purge|vomit.*food|skip(ping)? meals|food guilt|guilty.*eat|bulimi/.test(t)) {
    return "eating";
  }
  return null;
}

function clearPending(dayRec) {
  dayRec.pending = null;
}

function setPending(dayRec, pending) {
  dayRec.pending = pending;
}

function applyYesToPending(rec, pending) {
  switch (pending.type) {
    case TASK_TYPES.WAKE:
      rec.wake = true;
      break;
    case TASK_TYPES.RUN:
      rec.run = true;
      break;
    case TASK_TYPES.WATER:
      if (pending.waterIndex != null) rec.water[pending.waterIndex] = true;
      break;
    case TASK_TYPES.PRAYER:
      rec.prayer = true;
      break;
    default:
      break;
  }
}

function applyNoToPending(rec, pending) {
  switch (pending.type) {
    case TASK_TYPES.WAKE:
      rec.wake = false;
      break;
    case TASK_TYPES.RUN:
      rec.run = false;
      break;
    case TASK_TYPES.WATER:
      if (pending.waterIndex != null) rec.water[pending.waterIndex] = false;
      break;
    case TASK_TYPES.PRAYER:
      rec.prayer = false;
      break;
    default:
      break;
  }
}

function handleInboundMessage(ctx) {
  const { data, user, clock, body, hasImage } = ctx;

  if (isOtherErpWhatsappCommand(body)) {
    return healthResult([], { engaged: false });
  }

  if (user.paused && !user.safetyHold) {
    const kindEarly = parseYesNo(body);
    if (kindEarly === "resume") {
      user.paused = false;
      user.restDay = false;
      user.restDayDate = null;
      return healthResult(["▶️ Resumed from today."], { mutations: true, engaged: true });
    }
    if (kindEarly === "status") {
      return healthResult([buildStatus(data, user, clock)], { engaged: true });
    }
    if (kindEarly === "stop") {
      return healthResult(["⏸ Already paused. Reply RESUME when ready."], { engaged: true });
    }
    return healthResult([], { engaged: false });
  }

  if (user.safetyHold) {
    const kindEarly = parseYesNo(body);
    if (kindEarly === "safe") {
      user.safetyHold = false;
      user.paused = false;
      return healthResult(["Welcome back. Reply STATUS anytime."], { mutations: true, engaged: true });
    }
    if (kindEarly === "status") {
      return healthResult([buildStatus(data, user, clock)], { engaged: true });
    }
    return healthResult(["Reply SAFE when you are ready, or STATUS for progress."], { engaged: true });
  }

  const safety = detectSafety(body);
  if (safety === "crisis") {
    user.safetyHold = true;
    user.paused = true;
    clearPending(getDayRecord(user, clock.istDateString()));
    return healthResult([SAFETY_CRISIS], { mutations: true, engaged: true });
  }
  if (safety === "emergency") {
    user.safetyHold = true;
    clearPending(getDayRecord(user, clock.istDateString()));
    return healthResult([SAFETY_EMERGENCY], { mutations: true, engaged: true });
  }
  if (safety === "rest") {
    user.restDay = true;
    user.restDayDate = clock.istDateString();
    clearPending(getDayRecord(user, clock.istDateString()));
    return healthResult([SAFETY_REST], { mutations: true, engaged: true });
  }
  if (safety === "medical") {
    return healthResult([SAFETY_MEDICAL], { engaged: true });
  }
  if (safety === "eating") {
    user.dietPaused = true;
    return healthResult([SAFETY_EATING], { mutations: true, engaged: true });
  }

  const today = clock.istDateString();
  const rec = getDayRecord(user, today);
  const pending = rec.pending;

  if (hasImage) {
    if (pending?.type === TASK_TYPES.RUN || pending?.awaitingScreenshot) {
      rec.runProof = true;
      rec.run = true;
      clearPending(rec);
      return healthResult(["🏅 Great run!"], { mutations: true, engaged: true });
    }
    return healthResult([], { engaged: false });
  }

  const kind = parseYesNo(body);

  if (kind === "stop") {
    user.paused = true;
    clearPending(rec);
    return healthResult(["⏸ Paused. Reply RESUME when ready."], { mutations: true, engaged: true });
  }

  if (kind === "resume") {
    user.paused = false;
    user.restDay = false;
    user.restDayDate = null;
    return healthResult(["▶️ Resumed from today."], { mutations: true, engaged: true });
  }

  if (kind === "status") {
    return healthResult([buildStatus(data, user, clock)], { engaged: true });
  }

  const dayIndex = getChallengeDay(data, clock);

  if (pending?.type === TASK_TYPES.LAUNCH) {
    if (kind === "yes") {
      user.enrolled = true;
      clearPending(rec);
      return healthResult(["🔥 Great! Sleep early. See you at 5:30."], { mutations: true, engaged: true });
    }
    if (kind === "no") {
      clearPending(rec);
      return healthResult(["No worries. Reply YES when ready."], { mutations: true, engaged: true });
    }
    return healthResult([], { engaged: false });
  }

  if (!pending) {
    if (dayIndex === 0 && !user.enrolled && kind === "yes") {
      user.enrolled = true;
      return healthResult(["🔥 Great! Sleep early. See you at 5:30."], { mutations: true, engaged: true });
    }
    if (kind === "no" && dayIndex === 0 && !user.enrolled) {
      return healthResult(["No worries. Reply YES when ready."], { engaged: true });
    }
    return healthResult([], { engaged: false });
  }

  if (kind === "later") {
    pending.laterRemindAt = clock.now().getTime() + 30 * 60 * 1000;
    return healthResult(["👍 I will remind you in 30 minutes."], { mutations: true, engaged: true });
  }

  if (kind === "yes") {
    if (pending.type === TASK_TYPES.RUN && !rec.runProof) {
      pending.awaitingScreenshot = true;
      return healthResult(["Please send the screenshot 📸"], { mutations: true, engaged: true });
    }
    applyYesToPending(rec, pending);
    clearPending(rec);
    return healthResult(["✅ Well done!"], { mutations: true, engaged: true });
  }

  if (kind === "no") {
    applyNoToPending(rec, pending);
    clearPending(rec);
    return healthResult(["👍 Noted. Next one is a fresh chance."], { mutations: true, engaged: true });
  }

  return healthResult([], { engaged: false });
}

function finalizeDayStreak(data, user, dateStr) {
  const rec = user.days[dateStr];
  if (!rec || rec.streakFinalized) return;
  const success = dayCountsAsSuccess(rec);
  if (success) {
    user.streak += 1;
  } else {
    const dayIndex = daysBetween(data.challengeStartDate, dateStr) + 1;
    if (dayIndex >= 1 && dayIndex <= TOTAL_DAYS) {
      user.streak = 0;
    }
  }
  rec.streakFinalized = true;
}

function scheduleSlotsForMinute(dayIndex) {
  const slots = [];
  if (dayIndex >= 1 && dayIndex <= TOTAL_DAYS) {
    slots.push({ hour: 5, minute: 30, type: TASK_TYPES.WAKE });
    slots.push({ hour: 5, minute: 45, type: TASK_TYPES.RUN });
    WATER_HOURS.forEach((h, i) => {
      slots.push({ hour: h, minute: 0, type: TASK_TYPES.WATER, waterIndex: i });
    });
    slots.push({ hour: 10, minute: 0, type: TASK_TYPES.DIET });
    slots.push({ hour: 21, minute: 0, type: TASK_TYPES.EVENING });
    slots.push({ hour: 21, minute: 30, type: TASK_TYPES.PRAYER });
    slots.push({ hour: 21, minute: 45, type: TASK_TYPES.DAY_RESULT });
  }
  return slots;
}

function buildFinalSummary(user) {
  return (
    `🏁 90-Day Journey Complete!\n` +
    `${user.name}, final streak: ${user.streak}.\n` +
    "Thank you for showing up. Keep the habits alive. 💪"
  );
}

function reminderText(pending) {
  if (pending.type === TASK_TYPES.RUN) {
    return "🏃 Gentle reminder: 3 km walk/run + screenshot when you can.";
  }
  if (pending.type === TASK_TYPES.LAUNCH) {
    return "📣 Are you ready? Reply YES or NO.";
  }
  return "⏰ Friendly reminder—reply YES or NO when you can.";
}

function nudgeIntervalMs(pending, ctx) {
  if (pending.type === TASK_TYPES.LAUNCH) {
    return Number(ctx.launchNudgeIntervalMs) > 0 ? Number(ctx.launchNudgeIntervalMs) : 60_000;
  }
  return 60_000;
}

function nudgeMessage(pending, nudgeCount) {
  if (pending.type === TASK_TYPES.LAUNCH) {
    return `📣 Are you ready? Reply YES or NO. (${nudgeCount}/10)`;
  }
  return `❓❓❓ Waiting for your reply (${nudgeCount}/10)`;
}

function processNudges(ctx, outbox) {
  const { user, clock, phone, send } = ctx;
  if (ctx.nudgesEnabled === false) return outbox;
  const rec = ctx.rec || getDayRecord(user, clock.istDateString());
  const pending = rec.pending;
  if (!pending || user.paused || user.safetyHold || user.restDay) return outbox;

  const now = clock.now().getTime();
  const elapsed = now - pending.sentAt;
  const firstNudgeAt = pending.firstNudgeDelayMs || 0;
  const interval = nudgeIntervalMs(pending, ctx);

  if (pending.laterRemindAt && now >= pending.laterRemindAt) {
    pending.laterRemindAt = null;
    pending.sentAt = now;
    pending.nudgeCount = 0;
    pending.lastNudgeAt = null;
    const text = reminderText(pending);
    outbox.push({ phone, text });
    if (send) send(phone, text);
    return outbox;
  }

  if (elapsed < firstNudgeAt) return outbox;

  const sinceFirstNudge = elapsed - firstNudgeAt;
  const shouldSendAnother =
    pending.nudgeCount === 0 ||
    (pending.lastNudgeAt != null && now - pending.lastNudgeAt >= interval);

  if (pending.nudgeCount < 10 && shouldSendAnother) {
    if (pending.nudgeCount === 0 && sinceFirstNudge < interval) {
      return outbox;
    }
    pending.nudgeCount += 1;
    pending.lastNudgeAt = now;
    const text = nudgeMessage(pending, pending.nudgeCount);
    outbox.push({ phone, text });
    if (send) send(phone, text);
    if (ctx.hooks?.afterNudge) {
      try {
        ctx.hooks.afterNudge(phone, pending, pending.nudgeCount);
      } catch {
        /* non-fatal */
      }
    }
  }

  if (pending.nudgeCount >= 10 && rec.pending === pending) {
    applyNoToPending(rec, pending);
    clearPending(rec);
  }

  return outbox;
}

function tickUserSchedules(ctx) {
  const { data, user, phone, clock, send } = ctx;
  const today = clock.istDateString();
  const { hour, minute } = clock.istParts();
  const dayIndex = getChallengeDay(data, clock);
  const rec = getDayRecord(user, today);
  const outbox = [];

  if (user.restDayDate && user.restDayDate !== today) {
    user.restDay = false;
    user.restDayDate = null;
  }

  const pushSend = (text) => {
    outbox.push({ phone, text });
    if (send) send(phone, text);
  };

  if (user.safetyHold || user.paused) {
    return processNudges(ctx, outbox);
  }

  if (today === data.launchDate && !wasTaskSent(rec, today, TASK_TYPES.LAUNCH)) {
    const now = clock.now().getTime();
    const throttled = rec.launchAttemptAt && now - rec.launchAttemptAt < LAUNCH_SEND_RETRY_MS;
    if (!throttled) {
      rec.launchAttemptAt = now;
      if (!rec.pending || rec.pending.type !== TASK_TYPES.LAUNCH) {
        setPending(rec, {
          type: TASK_TYPES.LAUNCH,
          sentAt: now,
          nudgeCount: 0,
          firstNudgeDelayMs: 0,
        });
      }
      pushSend(launchMessage());
    }
  }

  if (
    dayIndex >= 1 &&
    dayIndex <= TOTAL_DAYS &&
    user.enrolled &&
    !user.restDay &&
    !user.summarySent
  ) {
    const slots = scheduleSlotsForMinute(dayIndex);
    for (const slot of slots) {
      if (slot.hour !== hour || slot.minute !== minute) continue;
      const slotId = `${slot.type}-${slot.waterIndex ?? ""}`;
      if (wasTaskSent(rec, today, slotId)) continue;

      if (slot.type === TASK_TYPES.DIET && user.dietPaused) {
        markTaskSent(rec, today, slotId);
        continue;
      }

      markTaskSent(rec, today, slotId);

      if (slot.type === TASK_TYPES.DAY_RESULT) {
        finalizeDayStreak(data, user, today);
        rec.dayResultSent = true;
        clearPending(rec);
        pushSend(buildDayResult(user, clock, dayIndex, rec));
        continue;
      }

      if (slot.type === TASK_TYPES.EVENING) {
        rec.eveningSent = true;
        pushSend(buildEveningWithScore(dayIndex, rec));
        continue;
      }

      let text = "";
      if (slot.type === TASK_TYPES.WAKE) {
        text = `⏰ Day ${dayIndex}/90. Wake up, drink water. 🌟 "Win the morning, one step at a time."`;
      } else if (slot.type === TASK_TYPES.RUN) {
        text = "🏃 3 km walk or run, warm up 5 min. Send Strava screenshot.";
      } else if (slot.type === TASK_TYPES.WATER) {
        text = `💧 Water ${slot.waterIndex + 1}/7: had 1 glass?`;
      } else if (slot.type === TASK_TYPES.DIET) {
        text = dietTipForDay(dayIndex);
      } else if (slot.type === TASK_TYPES.PRAYER) {
        text =
          "🧘 Anulom-Vilom 5 min, Bhramari 5 rounds, slow breathing 2 min, prayer";
      }

      const needsReply = [
        TASK_TYPES.WAKE,
        TASK_TYPES.RUN,
        TASK_TYPES.WATER,
        TASK_TYPES.PRAYER,
      ].includes(slot.type);

      if (needsReply) {
        const firstDelay = slot.type === TASK_TYPES.RUN ? 30 * 60 * 1000 : 0;
        setPending(rec, {
          type: slot.type,
          waterIndex: slot.waterIndex,
          sentAt: clock.now().getTime(),
          nudgeCount: 0,
          firstNudgeDelayMs: firstDelay,
          awaitingScreenshot: false,
        });
      }

      pushSend(text);
    }
  }

  if (dayIndex > TOTAL_DAYS && !user.summarySent) {
    user.summarySent = true;
    data.challengeComplete = true;
    pushSend(buildFinalSummary(user));
  }

  processNudges({ ...ctx, rec }, outbox);
  return outbox;
}

function loadData(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

function saveData(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function initDataFromConfig(config, existing) {
  const data = existing || {
    challengeStartDate: config.challengeStartDate,
    launchDate: config.launchDate,
    launchSent: false,
    challengeComplete: false,
    users: {},
  };
  data.challengeStartDate = config.challengeStartDate;
  data.launchDate = config.launchDate;
  for (const u of config.users) {
    ensureUser(data, u.phone, u.name);
    data.users[normalizePhone(u.phone)].name = u.name;
  }
  return data;
}

module.exports = {
  TIMEZONE,
  TOTAL_DAYS,
  DEFAULT_CONFIG,
  TASK_TYPES,
  WATER_HOURS,
  normalizePhone,
  createClock,
  getChallengeDay,
  ensureUser,
  getDayRecord,
  parseYesNo,
  waterDoneCount,
  dayCountsAsSuccess,
  handleInboundMessage,
  tickUserSchedules,
  processNudges,
  nudgeMessage,
  finalizeDayStreak,
  launchMessage,
  detectSafety,
  loadData,
  saveData,
  initDataFromConfig,
  buildStatus,
  buildDayResult,
  daysBetween,
  wasTaskSent,
  markTaskSent,
  confirmLaunchDelivered,
  migrateStuckLaunchMarks,
  SAFETY_CRISIS,
};
