import { createRequire } from "module";
import { isWhatsAppReady } from "../../services/whatsapp/connection.js";
import { sendWhatsAppText } from "../../services/whatsapp/transport.js";
import {
  getHealthChallengeConfig,
  getHealthChallengeDataPath,
  isHealthChallengeEnabled,
} from "./config.js";

const require = createRequire(import.meta.url);
const core = require("./lib/core.cjs");

const { normalizePhone, createClock, handleInboundMessage, tickUserSchedules, loadData, saveData, initDataFromConfig } =
  core;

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

function resolveOutboundJid(phone) {
  const key = normalizePhone(phone);
  if (replyJidByPhone.has(key)) return replyJidByPhone.get(key);
  return key;
}

async function sendToUser(phone, text) {
  if (!isWhatsAppReady) return;
  const target = resolveOutboundJid(phone);
  const result = await sendWhatsAppText(target, text);
  if (!result?.ok) {
    console.warn("[HealthChallenge] send failed", phone, result?.reason);
  }
}

function schedulerTick() {
  if (!isHealthChallengeEnabled() || !isWhatsAppReady) return;
  ensureDataLoaded();
  const cfg = getHealthChallengeConfig();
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
        void sendToUser(p, text);
      },
    });
  }
  persist();
}

export function startHealthChallengeScheduler() {
  if (!isHealthChallengeEnabled()) return;
  if (schedulerStarted) return;
  schedulerStarted = true;
  ensureDataLoaded();
  console.log("[HealthChallenge] Scheduler started (IST). Users:", getHealthChallengeConfig().users.map((u) => u.phone).join(", "));
  schedulerTick();
  tickTimer = setInterval(schedulerTick, 1000);
  if (tickTimer.unref) tickTimer.unref();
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