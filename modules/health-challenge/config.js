/**
 * 90-day health challenge — env config (IST schedule via lib/core).
 *
 * HEALTH_CHALLENGE_ENABLED=true
 * HEALTH_CHALLENGE_LAUNCH_DATE=2026-12-26
 * HEALTH_CHALLENGE_START_DATE=2026-12-27
 * HEALTH_CHALLENGE_USERS=Vivek:917588686453,Wife:919876543211
 * HEALTH_CHALLENGE_DATA_PATH=  (optional; default data/health-challenge.json under repo root)
 */

import path from "path";
import { fileURLToPath } from "url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

const PLACEHOLDER_WIFE_PHONE = "919876543211";

export function isHealthChallengeEnabled() {
  return String(process.env.HEALTH_CHALLENGE_ENABLED || "").toLowerCase() === "true";
}

/** Repeat "waiting / are you ready" reminders — off by default. */
export function isHealthChallengeNudgesEnabled() {
  return String(process.env.HEALTH_CHALLENGE_NUDGES_ENABLED || "").toLowerCase() === "true";
}

export function isPlaceholderChallengeUser(phone) {
  return String(phone || "").replace(/\D/g, "") === PLACEHOLDER_WIFE_PHONE;
}

function parseUsers(raw) {
  const s = String(raw || "").trim();
  if (!s) {
    return [{ name: "Vivek", phone: "917588686453" }];
  }
  return s
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const idx = part.indexOf(":");
      if (idx === -1) return { name: "Friend", phone: part.replace(/\D/g, "") };
      const name = part.slice(0, idx).trim();
      const phone = part.slice(idx + 1).replace(/\D/g, "");
      return { name: name || "Friend", phone };
    })
    .filter((u) => u.phone && !isPlaceholderChallengeUser(u.phone));
}

export function getHealthChallengeConfig() {
  return {
    launchDate: process.env.HEALTH_CHALLENGE_LAUNCH_DATE || "2026-12-26",
    challengeStartDate: process.env.HEALTH_CHALLENGE_START_DATE || "2026-12-27",
    users: parseUsers(process.env.HEALTH_CHALLENGE_USERS),
    launchNudgeIntervalMs: Number(process.env.HEALTH_CHALLENGE_LAUNCH_NUDGE_MS || 60_000),
    callNudgesEnabled: String(process.env.HEALTH_CHALLENGE_CALL_ENABLED || "").toLowerCase() === "true",
    callEveryNNudges: Math.max(1, Number(process.env.HEALTH_CHALLENGE_CALL_EVERY_NUDGES || 2)),
    nudgesEnabled: isHealthChallengeNudgesEnabled(),
  };
}

export function getHealthChallengeDataPath() {
  if (process.env.HEALTH_CHALLENGE_DATA_PATH) {
    return process.env.HEALTH_CHALLENGE_DATA_PATH;
  }
  return path.join(moduleDir, "../../data/health-challenge.json");
}