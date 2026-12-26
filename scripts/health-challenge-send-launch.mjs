/**
 * One-shot: connect ERP WhatsApp (Baileys) and run launch scheduler until messages queue.
 * Usage: node scripts/health-challenge-send-launch.mjs
 */
import "dotenv/config";
import mongoose from "mongoose";
import { startWhatsAppClient, waitUntilWhatsAppReady } from "../services/whatsapp/index.js";
import { startHealthChallengeScheduler } from "../modules/health-challenge/inbound.js";
import { isHealthChallengeEnabled } from "../modules/health-challenge/config.js";

const isProd = process.env.NODE_ENV === "production";
const mongoUrl = isProd
  ? process.env.PROD_MONGO_URL || process.env.MONGO_URL || process.env.MONGODB_URI || ""
  : process.env.MONGO_URL || process.env.STAGE_MONGO_URL || process.env.MONGODB_URI || "";

if (!isHealthChallengeEnabled()) {
  console.error("Set HEALTH_CHALLENGE_ENABLED=true in .env first.");
  process.exit(1);
}
if (!mongoUrl) {
  console.error("Missing MONGO_URL for WhatsApp session in Mongo.");
  process.exit(1);
}

await mongoose.connect(mongoUrl, { serverSelectionTimeoutMS: 15000 });
console.log("Mongo connected for WhatsApp session.");

await startWhatsAppClient();
console.log("Waiting for WhatsApp ready (scan QR in admin if needed)…");

const ready = await waitUntilWhatsAppReady(120000);
if (!ready) {
  console.error("WhatsApp not ready within 120s.");
  process.exit(1);
}

startHealthChallengeScheduler();
console.log("Scheduler started — launch should send within a few seconds.");
await new Promise((r) => setTimeout(r, 8000));
console.log("Done waiting. Check phones. Exiting.");
process.exit(0);