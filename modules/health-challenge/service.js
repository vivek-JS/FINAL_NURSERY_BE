import { createRequire } from "module";
import { isWhatsAppReady, waEvents } from "../../services/whatsapp/connection.js";
import { resolveWhatsAppJid, sendWhatsAppText, toUserJid } from "../../services/whatsapp/transport.js";
import {
  getHealthChallengeConfig,
  getHealthChallengeDataPath,
  isHealthChallengeEnabled,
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
} = core;

const launchTextBody = launchMessage();

/** last10 or full91 -> WhatsApp reply JID from last inbound */
const replyJidByPhone = new Map();

let data = null;
let clock = createClock();
let schedulerStarted = false;
let tickTimer = null;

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
  const digits = key.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(-10);
  return digits.length === 10 ? digits : key;
}

async function sendToUser(phone, text) {
  if (!isWhatsAppReady) {
    console.warn("[HealthChallenge] skip send — WhatsApp not ready", phone);
    return { ok: false, reason: "not_ready" };
  }
  const target = resolveOutboundTarget(phone);
  const { jid, exists } = await resolveWhatsAppJid(target);
  if (exists === false) {
    console.warn("[HealthChallenge] skip send — not on WhatsApp", phone, jid);
    return { ok: false, reason: "not_on_whatsapp", jid };
  }
  const result = await sendWhatsAppText(jid || target, text);
  if (!result?.ok) {
    console.warn("[HealthChallenge] send failed", phone, result?.reason, "jid=", jid || toUserJid(target));
  } else {
    console.log("[HealthChallenge] sent to", phone, "jid=", result.jid);
  }
  return result;
}

async function schedulerTick() {
  if (!isHealthChallengeEnabled()) return [];
  if (!isWhatsAppReady) return [];
  ensureDataLoaded();
  const cfg = getHealthChallengeConfig();
  const sends = [];
  for (const u of cfg.users) {
    const phone = normalizePhone(u.phone);
    const user = data.users[phone];
    if (!user) continue;
    tickUserSchedules({
      data,
      user,
      phone,
      clock,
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

export function startHealthChallengeScheduler() {
  if (!isHealthChallengeEnabled()) return;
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
  const results = await schedulerTick();
  const sent = results.filter((r) => r?.ok).length;
  return { ok: sent > 0, sent, reset, results };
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

  const result = handleInboundMessage({
    data,
    user,
    clock,
    phone,
    body: String(msg.body || ""),
    hasImage,
  });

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