import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

let failed = false;
let adminApp = null;

async function loadAdmin() {
  if (adminApp) return adminApp;
  try {
    const appMod = await import("firebase-admin/app");
    const msgMod = await import("firebase-admin/messaging");
    adminApp = { ...appMod, getMessaging: msgMod.getMessaging };
    return adminApp;
  } catch (err) {
    failed = true;
    console.error("[fcm] firebase-admin is not installed:", err?.message || err);
    return null;
  }
}

function accountFile() {
  const fromEnv = process.env.FIREBASE_SERVICE_ACCOUNT;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    fromEnv,
    path.resolve(here, "../../shed-ops-flutter/firebase-admin.json"),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || "";
}

async function messaging() {
  if (failed) return null;
  const admin = await loadAdmin();
  if (!admin) return null;
  if (!admin.getApps().length) {
    const file = accountFile();
    if (!file) {
      failed = true;
      console.error("[fcm] FIREBASE_SERVICE_ACCOUNT file is missing");
      return null;
    }
    const serviceAccount = JSON.parse(fs.readFileSync(file, "utf8"));
    admin.initializeApp({ credential: admin.cert(serviceAccount) });
  }
  return admin.getMessaging();
}

/** Wakes a closed Android app. Data values must be strings. */
export async function sendFcmNotification({ token, title, body, data = {} }) {
  const client = await messaging();
  if (!client || !token || token.startsWith("ExponentPushToken[")) return false;
  const payload = {};
  for (const [key, value] of Object.entries(data)) {
    if (value == null) continue;
    payload[key] = String(value);
  }
  payload.title = title;
  payload.body = body || title;
  await client.send({
    token,
    data: payload,
    android: { priority: "high", ttl: 60 * 60 * 1000 },
  });
  return true;
}
