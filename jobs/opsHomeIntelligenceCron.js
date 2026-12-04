import cron from "node-cron";
import { getIstTodayYmd } from "../utility/istOrderDateStats.js";
import { fetchOpsHome } from "../services/opsHome.service.js";
import { rememberOpsHome } from "../controllers/opsHome.controller.js";

function digest(alerts) {
  const lines = (alerts || []).slice(0, 12).map((row) => `• ${row.text}`);
  return ["Ram Live action priorities", ...lines].join("\n");
}

export async function runOpsHomeIntelligence() {
  const today = getIstTodayYmd();
  const result = await fetchOpsHome({ startDate: today, endDate: today, today, aiTimeoutMs: 45000 });
  if (result.error) {
    console.error("[ops-home] intelligence", result.error);
    return result;
  }
  rememberOpsHome(today, today, result.data);
  console.log("[ops-home] intelligence cached", result.data.alerts?.length || 0, "lines", result.data.alertSource);
  if (process.env.WHATSAPP_ALERTS_ENABLED === "true" && process.env.OPS_HOME_INTEL_WHATSAPP === "true") {
    const { alertAdmins } = await import("../services/whatsappAlertService.js");
    await alertAdmins(digest(result.data.alerts), "ops-home");
  }
  return result;
}

/** Every 3 hours IST. Stays off until OPS_HOME_INTEL_CRON_ENABLED=true. */
export function initOpsHomeIntelligenceCron() {
  if (process.env.OPS_HOME_INTEL_CRON_ENABLED !== "true") {
    console.log("[ops-home] intelligence cron disabled");
    return;
  }
  const expr = process.env.OPS_HOME_INTEL_CRON || "0 */3 * * *";
  cron.schedule(expr, () => {
    runOpsHomeIntelligence().catch((error) => console.error("[ops-home] intelligence", error?.message || error));
  }, { timezone: "Asia/Kolkata" });
  console.log("[ops-home] intelligence cron", expr);
}
