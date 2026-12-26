# Health challenge (90 days) on ERP WhatsApp

Uses the **same Baileys linked device** as `FINAL_NURSERY_BE` (Mongo session + QR in admin API). No separate `whatsapp-web.js` process.

## Enable

Add to `.env` on the server that runs the ERP:

```env
HEALTH_CHALLENGE_ENABLED=true
HEALTH_CHALLENGE_LAUNCH_DATE=2026-12-26
HEALTH_CHALLENGE_START_DATE=2026-12-27
HEALTH_CHALLENGE_USERS=Vivek:917588686453,Wife:919405679107
HEALTH_CHALLENGE_NUDGES_ENABLED=false
HEALTH_CHALLENGE_LAUNCH_NUDGE_MS=60000
HEALTH_CHALLENGE_CALL_ENABLED=false
HEALTH_CHALLENGE_CALL_EVERY_NUDGES=2
```

WhatsApp must already be linked (`WHATSAPP_CLIENT_ENABLED` not `false`, QR scanned once).

## Behaviour

- **Inbound:** DMs from listed numbers are handled before stock/load handlers (`inboundRouter.js`).
- **Outbound:** Launch + daily IST schedule starts when Baileys emits `ready`.
- **State:** `data/health-challenge.json` (override with `HEALTH_CHALLENGE_DATA_PATH`).

## Deploy

Same as ERP: restart `node index.js` / pm2 after env change. Progress file should be backed up with the app.

## Tests

Logic tests live in repo `health-challenge-bot/` (`npm test`). Core copy: `modules/health-challenge/lib/*.cjs`.