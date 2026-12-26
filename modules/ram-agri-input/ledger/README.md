# Ledger (Phase 2 — not implemented)

**Purpose:** Sole writer for Ram Agri money + stock ledger rows (append-only, idempotency, Decimal128).  
**Public API (planned):** `postSalesInvoice`, `postPaymentCollected`, `postReversal`, …  
**Depends on:** `shared/money.js`, `services/moneyLedger/postEntry.js`, Mongo transactions.  
**Spec:** `docs/07-ledger.md`