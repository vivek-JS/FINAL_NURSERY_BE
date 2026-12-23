/**
 * 9:30 AM IST pending-sowing follow-up to the sowing WhatsApp group.
 */
import cron from "node-cron";
import { sendPendingSowingFollowup } from "../services/pendingSowingFollowupSend.service.js";

const TZ = "Asia/Kolkata";

export function initPendingSowingFollowupCron() {
  if (process.env.WHATSAPP_ALERTS_ENABLED !== "true") {
    console.log("[PendingSowingFollowup] WhatsApp alerts disabled — skipping cron.");
    return;
  }
  if (process.env.PENDING_SOWING_FOLLOWUP_ENABLED === "false") {
    console.log("[PendingSowingFollowup] Disabled via PENDING_SOWING_FOLLOWUP_ENABLED=false.");
    return;
  }

  const cronExpr = process.env.PENDING_SOWING_FOLLOWUP_CRON || "30 9 * * *";
  cron.schedule(
    cronExpr,
    async () => {
      console.log("[PendingSowingFollowup] Running 9:30 AM pending sowing follow-up...");
      try {
        const result = await sendPendingSowingFollowup();
        console.log("[PendingSowingFollowup] Done:", {
          sent: result.sent,
          reason: result.reason,
          pendingCount: result.pendingCount,
          skippedCount: result.skippedCount,
        });
      } catch (err) {
        console.error("[PendingSowingFollowup] Job failed:", err?.message || err);
      }
    },
    { scheduled: true, timezone: TZ }
  );

  console.log(`[PendingSowingFollowup] Cron scheduled: "${cronExpr}" (${TZ}).`);
}
