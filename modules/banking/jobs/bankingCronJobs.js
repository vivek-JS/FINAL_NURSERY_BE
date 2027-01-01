import cron from "node-cron";
import { getIciciCorporateConfig } from "../config/iciciCorporate.config.js";
import { fetchAndStoreCorporateStatement } from "../services/iciciCorporateStatement.service.js";
import { runEnhancedReconciliation } from "../services/reconciliationEngine.service.js";
import { autoVerifyOpenStatementFromLatest } from "../services/bankStatement.service.js";
import { pollOpenPayouts } from "../services/iciciPayout.service.js";
import { trackNeftPayouts } from "../services/iciciNeftStatus.service.js";
import { fetchStatementIfDue } from "../services/bankAutoCheck.service.js";
import {
  statementArchiveMissing,
  syncDueStatementDays,
  syncTwoMonthStatement,
} from "../services/statementDaySync.service.js";
import { getBankingLogger } from "../utils/logger.js";

const log = () => getBankingLogger();

/**
 * Daily: fetch statement (lookback N days) → run reconciliation engine.
 * Enable with ICICI_BANKING_CRON_ENABLED=true
 *
 * Every 15 min: ask ICICI about payouts that are with the bank, then follow
 * paid NEFTs (NEFT Incremental Status) until credited or returned.
 * Enable with ICICI_PAYOUT_POLL_ENABLED=true
 *
 * Hourly: fetch the last 2 days of statement (live bank only, at most every
 * BANKING_AUTO_FETCH_GAP_MINUTES; off with BANKING_SUSPENSE_SWEEP_FETCH=false),
 * then reconcile, so a payment or credit unmatched for 24 h goes to suspense.
 * Off with BANKING_SUSPENSE_SWEEP_ENABLED=false
 */
export function initBankingCronJobs() {
  const cfg = getIciciCorporateConfig();

  if (cfg.payout.pollEnabled) {
    let running = false;
    cron.schedule(
      cfg.payout.pollSchedule,
      async () => {
        if (running) return;
        running = true;
        try {
          const result = await pollOpenPayouts();
          if (result.checked || result.recoveredStuck) {
            log().info("Payout poll complete", result);
          }
          const neft = await trackNeftPayouts();
          if (neft.checked) log().info("NEFT tracking complete", neft);
        } catch (e) {
          log().error("Payout poll failed", { error: e.message });
        } finally {
          running = false;
        }
      },
      { timezone: cfg.cron.timezone }
    );
    log().info("Payout status poller initialized", { schedule: cfg.payout.pollSchedule });
  }

  if (cfg.suspenseSweep.enabled) {
    let sweeping = false;
    cron.schedule(
      cfg.suspenseSweep.schedule,
      async () => {
        if (sweeping) return;
        sweeping = true;
        try {
          const to = new Date();
          const from = new Date(to.getTime() - cfg.suspenseSweep.lookbackDays * 24 * 60 * 60 * 1000);
          if (cfg.suspenseSweep.fetchStatement) {
            await fetchStatementIfDue(new Date(to.getTime() - 2 * 24 * 60 * 60 * 1000), to);
          }
          const result = await runEnhancedReconciliation(from, to, { source: "all" });
          if (result.updatedCount || result.suspense?.length) {
            log().info("Suspense sweep complete", {
              runId: result.runId,
              matched: result.updatedCount,
              suspense: result.suspense?.length,
              waiting: result.waiting,
            });
          }
        } catch (e) {
          log().error("Suspense sweep failed", { error: e.message });
        } finally {
          sweeping = false;
        }
      },
      { timezone: cfg.cron.timezone }
    );
    log().info("Suspense sweep initialized", { schedule: cfg.suspenseSweep.schedule });
  }

  let statementSyncing = false;
  cron.schedule(
    "5 12 * * *",
    async () => {
      if (statementSyncing) return;
      statementSyncing = true;
      try {
        const due = await syncDueStatementDays(null);
        log().info("Noon statement sync", { from: due.from, to: due.to, inserted: due.stored?.inserted });
      } catch (e) {
        log().error("Noon statement sync failed", { error: e.message });
      } finally {
        statementSyncing = false;
      }
    },
    { timezone: cfg.cron.timezone || "Asia/Kolkata" }
  );
  setTimeout(() => {
    statementArchiveMissing()
      .then((missing) => (missing ? syncTwoMonthStatement(null) : null))
      .then((result) => {
        if (result) log().info("Two-month statement archive", result);
      })
      .catch((e) => log().error("Two-month statement archive failed", { error: e.message }));
  }, 20000);
  log().info("Statement day sync initialized", { noon: "5 12 * * *", archive: "last 62 days on startup" });

  let liveStatementSyncing = false;
  cron.schedule(
    "*/15 * * * *",
    async () => {
      if (liveStatementSyncing) return;
      liveStatementSyncing = true;
      try {
        const to = new Date();
        const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
        const ymd = (d) => new Date(d.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
        const stored = await fetchAndStoreCorporateStatement(ymd(from), ymd(to), null);
        const recon = await runEnhancedReconciliation(from, to, { source: "all" });
        const auto = await autoVerifyOpenStatementFromLatest();
        log().info("15-minute statement sync", {
          inserted: stored?.inserted,
          matched: recon?.updatedCount,
          autoVerified: auto?.verified,
        });
      } catch (e) {
        log().error("15-minute statement sync failed", { error: e.message });
      } finally {
        liveStatementSyncing = false;
      }
    },
    { timezone: cfg.cron.timezone || "Asia/Kolkata" }
  );
  log().info("15-minute statement sync initialized", { schedule: "*/15 * * * *" });

  if (!cfg.cron.enabled) {
    log().info("Banking cron disabled (ICICI_BANKING_CRON_ENABLED != true)");
    return;
  }

  cron.schedule(
    cfg.cron.schedule,
    async () => {
      try {
        const to = new Date();
        const from = new Date();
        from.setDate(from.getDate() - cfg.cron.lookbackDays);

        log().info("Banking cron: fetching statement", {
          from: from.toISOString().slice(0, 10),
          to: to.toISOString().slice(0, 10),
        });

        await fetchAndStoreCorporateStatement(from, to, null);

        const result = await runEnhancedReconciliation(from, to, { source: "all" });
        log().info("Banking cron: reconciliation complete", {
          runId: result.runId,
          matched: result.matched?.length,
          suspense: result.suspense?.length,
        });
      } catch (e) {
        log().error("Banking cron failed", { error: e.message });
      }
    },
    { timezone: cfg.cron.timezone }
  );

  log().info("Banking cron initialized", { schedule: cfg.cron.schedule });
}
