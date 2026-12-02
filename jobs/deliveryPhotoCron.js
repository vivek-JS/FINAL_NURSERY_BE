import cron from "node-cron";
import { purgeDeliveryPhotos } from "../services/purgeDeliveryPhotos.service.js";

const TZ = "Asia/Kolkata";
const CRON = "20 3 * * *";

async function run() {
  const result = await purgeDeliveryPhotos();
  console.log("[delivery-photos] purged", JSON.stringify(result));
}

/** Delete shed delivery photos older than 3 days. Daily at 03:20 IST, and once at startup. */
export function initDeliveryPhotoCron() {
  cron.schedule(
    CRON,
    () => {
      run().catch((err) => {
        console.error("[delivery-photos] cron failed:", err?.message || err);
      });
    },
    { scheduled: true, timezone: TZ }
  );
  console.log(`✅ [delivery-photos] purge @ ${CRON} (${TZ}), older than 3 days.`);
  setTimeout(() => {
    run().catch((err) => {
      console.error("[delivery-photos] startup purge failed:", err?.message || err);
    });
  }, 15000);
}
