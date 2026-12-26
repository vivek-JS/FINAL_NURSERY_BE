import { createRequire } from "module";
import { isWhatsAppReady, waEvents } from "../../services/whatsapp/connection.js";
import { sendWhatsAppText, toUserJid } from "../../services/whatsapp/transport.js";
import {
  connectOutboundCall,
  isExotelVoiceConfigured,
} from "../../services/voiceFeedback/exotelVoice.service.js";
import {
  getHealthChallengeConfig,
  getHealthChallengeDataPath,
  isHealthChallengeEnabled,
  isPlaceholderChallengeUser,
} from "./config.js";

const require = createRequire(import.meta.url);
const core = require("./lib/core.cjs");

const {
  normalizePhone,
  createClock,
  handleInboundMessage,
  tickUserSchedules,
  loadData,
  saveData,
  initDataFromConfig,
  launchMessage,
  confirmLaunchDelivered,
  migrateStuckLaunchMarks,
  getChallengeDay,
  wasTaskSent,
  TASK_TYPES,
} = core;

const launchTextBody = launchMessage();

/** last10 or full91 -> WhatsApp reply JID from last inbound */
const replyJidByPhone = new Map();

let data = null;
let clock = createClock();
let schedulerStarted = false;
let tickTimer = null;
/** phone91 -> timestamp — avoid back-to-back Exotel dials */
const lastLaunchCallAt = new Map();
const LAUNCH_CALL_COOLDOWN_MS = 30 * 60 * 1000;

function ensureDataLoaded() {
  if (data) return data;
  const cfg = getHealthChallengeConfig();
  const filePath = getHealthChallengeDataPath();
  let existing = null;
  try {
    existing = loadData(filePath);
  } catch {
    existing = null;
  }
  data = initDataFromConfig(cfg, existing);
  migrateStuckLaunchMarks(data, clock);
  saveData(filePath, data);
  return data;
}

function persist() {
  if (!data) return;
  saveData(getHealthChallengeDataPath(), data);
}

function phoneFromInbound(msg) {
  const sender10 = String(msg.senderPhone || "").replace(/\D/g, "");
  if (sender10.length === 10) return normalizePhone(sender10);
  return normalizePhone(msg.from || "");
}

function resolveOutboundTarget(phone) {
  const key = normalizePhone(phone);
  if (replyJidByPhone.has(key)) return replyJidByPhone.get(key);
  return key;
}

async function sendToUser(phone, text) {
  if (!isWhatsAppReady) {
    console.warn("[HealthChallenge] skip send — WhatsApp not ready", phone);
    return { ok: false, reason: "not_ready" };
  }
  const target = resolveOutboundTarget(phone);
  const result = await sendWhatsAppText(target, text);
  if (!result?.ok) {
    console.warn("[HealthChallenge] send failed", phone, result?.reason, "jid=", toUserJid(target));
  } else {
    console.log("[HealthChallenge] sent to", phone, "jid=", result.jid);
  }
  return result;
}

async function maybeLaunchReminderCall(phone, pending, nudgeCount) {
  const cfg = getHealthChallengeConfig();
  if (!cfg.callNudgesEnabled || pending?.type !== TASK_TYPES.LAUNCH) return;
  if (nudgeCount % cfg.callEveryNNudges !== 0) return;

  const key = normalizePhone(phone);
  const now = Date.now();
  const last = lastLaunchCallAt.get(key) || 0;
  if (now - last < LAUNCH_CALL_COOLDOWN_MS) return;

  if (!isExotelVoiceConfigured()) {
    console.warn("[HealthChallenge] Call nudge skipped — Exotel voice not configured on server");
    return;
  }

  lastLaunchCallAt.set(key, now);
  const to = resolveOutboundTarget(phone);
  try {
    await connectOutboundCall({
      to,
      record: false,
      customField: JSON.stringify({ source: "health-challenge-launch", nudge: nudgeCount }),
    });
    console.log("[HealthChallenge] Exotel reminder call placed to", to, "nudge", nudgeCount);
  } catch (err) {
    console.warn("[HealthChallenge] Exotel call failed", to, err?.message || err);
  }
}

function scheduleHooks(cfg) {
  return {
    afterNudge: (phone, pending, nudgeCount) => {
      void maybeLaunchReminderCall(phone, pending, nudgeCount);
    },
  };
}

async function schedulerTick() {
  if (!isHealthChallengeEnabled()) return [];
  if (!isWhatsAppReady) return [];
  ensureDataLoaded();
  const cfg = getHealthChallengeConfig();
  const sends = [];
  const tickCtxBase = {
    launchNudgeIntervalMs: cfg.launchNudgeIntervalMs,
    nudgesEnabled: cfg.nudgesEnabled,
    hooks: cfg.nudgesEnabled ? scheduleHooks(cfg) : undefined,
  };
  for (const u of cfg.users) {
    if (isPlaceholderChallengeUser(u.phone)) continue;
    const phone = normalizePhone(u.phone);
    const user = data.users[phone];
    if (!user) continue;
    tickUserSchedules({
      data,
      user,
      phone,
      clock,
      ...tickCtxBase,
      send: (p, text) => {
        sends.push(
          (async () => {
            const result = await sendToUser(p, text);
            if (result?.ok && text === launchTextBody) {
              const key = normalizePhone(p);
              const u = data.users[key];
              if (u) {
                confirmLaunchDelivered(data, u, clock.istDateString());
                persist();
              }
            }
            return result;
          })()
        );
      },
    });
  }
  persist();
  return Promise.all(sends);
}

function onWhatsAppReadyForHealth() {
  if (!isHealthChallengeEnabled()) return;
  console.log("[HealthChallenge] WhatsApp ready — running schedule tick");
  void schedulerTick();
}

export function getHealthChallengeDebugStatus() {
  if (!isHealthChallengeEnabled()) {
    return {
      enabled: false,
      envEnabled: process.env.HEALTH_CHALLENGE_ENABLED ?? null,
    };
  }
  ensureDataLoaded();
  const today = clock.istDateString();
  const cfg = getHealthChallengeConfig();
  const dayIndex = getChallengeDay(data, clock);
  const users = cfg.users.map((u) => {
    const phone = normalizePhone(u.phone);
    const user = data.users[phone];
    const rec = user?.days?.[today];
    return {
      name: u.name,
      phone,
      skippedPlaceholder: isPlaceholderChallengeUser(u.phone),
      hasUserRow: Boolean(user),
      launchMarked: rec ? wasTaskSent(rec, today, TASK_TYPES.LAUNCH) : false,
      launchDelivered: Boolean(rec?.launchDelivered),
      launchAttemptAt: rec?.launchAttemptAt ?? null,
      safetyHold: Boolean(user?.safetyHold),
      paused: Boolean(user?.paused),
    };
  });
  return {
    enabled: true,
    schedulerStarted,
    whatsappReady: isWhatsAppReady,
    today,
    launchDate: data.launchDate,
    challengeStartDate: data.challengeStartDate,
    dayIndex,
    isLaunchDay: today === data.launchDate,
    nudgesEnabled: cfg.nudgesEnabled,
    users,
  };
}

export function startHealthChallengeScheduler() {
  if (!isHealthChallengeEnabled()) {
    console.log("[HealthChallenge] Not started — HEALTH_CHALLENGE_ENABLED is not true");
    return;
  }
  if (schedulerStarted) return;
  schedulerStarted = true;
  ensureDataLoaded();
  console.log(
    "[HealthChallenge] Scheduler started (IST). Users:",
    getHealthChallengeConfig().users.map((u) => u.phone).join(", ")
  );
  waEvents.on("ready", onWhatsAppReadyForHealth);
  if (isWhatsAppReady) onWhatsAppReadyForHealth();
  tickTimer = setInterval(() => {
    void schedulerTick();
  }, 1000);
  if (tickTimer.unref) tickTimer.unref();
}

function clearLaunchMarksForRetry() {
  ensureDataLoaded();
  const cfg = getHealthChallengeConfig();
  const today = clock.istDateString();
  if (today !== data.launchDate) return { cleared: false, reason: "not_launch_day", today };
  let clearedUsers = 0;
  for (const u of cfg.users) {
    const phone = normalizePhone(u.phone);
    const user = data.users[phone];
    if (!user?.days?.[today]?.tasksSent) continue;
    const key = `${today}:launch`;
    if (user.days[today].tasksSent[key]) {
      delete user.days[today].tasksSent[key];
      delete user.days[today].launchDelivered;
      user.days[today].launchAttemptAt = null;
      if (user.days[today].pending?.type === "launch") {
        user.days[today].pending = null;
      }
      clearedUsers += 1;
    }
  }
  if (clearedUsers > 0) data.launchSent = false;
  persist();
  return { cleared: clearedUsers > 0, clearedUsers, today };
}

/** Deploy hook / SUPER_ADMIN — re-run launch send when WhatsApp is up */
export async function sendHealthChallengeLaunchNow({ force = false } = {}) {
  if (!isHealthChallengeEnabled()) {
    return { ok: false, reason: "disabled" };
  }
  if (!isWhatsAppReady) {
    return { ok: false, reason: "whatsapp_not_ready" };
  }
  const reset = force ? clearLaunchMarksForRetry() : { cleared: false };
  const debug = getHealthChallengeDebugStatus();
  const results = await schedulerTick();
  const sent = results.filter((r) => r?.ok).length;
  return { ok: sent > 0, sent, reset, debug, results };
}

export function stopHealthChallengeScheduler() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  schedulerStarted = false;
}

export async function handleHealthChallengeInbound(msg) {
  if (!isHealthChallengeEnabled()) return { handled: false, reason: "disabled" };
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  if (String(msg.chatJid || "").endsWith("@g.us")) return { handled: false, reason: "group" };

  const phone = phoneFromInbound(msg);
  if (!phone) return { handled: false, reason: "no_phone" };

  const cfg = getHealthChallengeConfig();
  const allowed = new Set(cfg.users.map((u) => normalizePhone(u.phone)));
  if (!allowed.has(phone)) return { handled: false, reason: "not_allowed" };

  const replyJid = String(msg.chatJid || msg.from || "").trim();
  if (replyJid) replyJidByPhone.set(phone, replyJid);

  ensureDataLoaded();
  const user = data.users[phone];
  if (!user) return { handled: false, reason: "no_user" };

  const hasImage = msg.type === "image" || (msg.hasMedia && msg.type === "image");

  const body = String(msg.body || "");
  const result = handleInboundMessage({
    data,
    user,
    clock,
    phone,
    body,
    hasImage,
  });

  if (!result.engaged) {
    return { handled: false, reason: "not_health_intent" };
  }

  if (result.mutations) persist();

  for (const text of result.replies) {
    await sendToUser(phone, text);
  }

  return { handled: true, reason: "processed" };
}

/** Test hook — fake clock for manual QA */
export function __testSetClock(iso) {
  clock = createClock(new Date(iso));
}

export { core as healthChallengeCore };