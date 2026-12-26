import User from "../models/user.model.js";

const DEFAULT_VEHICLE_SLIP_NUMBERS = ["7588686453"];

function parseEnvPhones(envKey, fallback = []) {
  const raw = String(process.env[envKey] || "").trim();
  if (!raw) return [...fallback];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Dedupe by Indian mobile last-10. */
export function dedupePhoneTargets(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const target = String(raw || "").trim();
    if (!target) continue;
    const key = target.replace(/\D/g, "").slice(-10) || target;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

/** गाडी भरा / गाडी भरली / अपडेटेड — Vivek only by default. */
export function vehicleSlipDmTargets() {
  return dedupePhoneTargets(
    parseEnvPhones("WHATSAPP_VEHICLE_SLIP_NUMBERS", DEFAULT_VEHICLE_SLIP_NUMBERS)
  );
}

let dispatchManagerCache = { at: 0, phones: [] };
const DISPATCH_MANAGER_CACHE_MS = 60_000;

/** Partial भरायचे बाकी + primary gap workflow — SECONDARY / DISPATCH_MANAGER from DB. */
export async function dispatchManagerDmTargets() {
  const fromEnv = parseEnvPhones("WHATSAPP_DISPATCH_MANAGER_NUMBERS");
  if (fromEnv.length) return dedupePhoneTargets(fromEnv);
  const now = Date.now();
  if (dispatchManagerCache.phones.length && now - dispatchManagerCache.at < DISPATCH_MANAGER_CACHE_MS) {
    return dispatchManagerCache.phones;
  }
  const users = await User.find({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: ["DISPATCH_MANAGER", "SECONDARY"] } },
      { jobTitle: { $in: ["DISPATCH_MANAGER", "SECONDARY"] } },
    ],
  })
    .select("phoneNumber")
    .lean();
  const phones = dedupePhoneTargets(
    users.map((u) => String(u.phoneNumber || "").trim()).filter(Boolean)
  );
  dispatchManagerCache = { at: now, phones };
  return phones;
}

/** रोप कमी/वाढवा — dispatch managers plus 7588686453. */
export async function plantGapAlertTargets() {
  const managers = await dispatchManagerDmTargets();
  return dedupePhoneTargets([...managers, ...vehicleSlipDmTargets()]);
}