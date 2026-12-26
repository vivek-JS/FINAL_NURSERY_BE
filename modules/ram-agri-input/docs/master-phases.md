# Master development phases (source of truth)

Top section of the master prompt wins over older embedded “Phase 1 = sell/PO only”.

| Phase | Scope | UI (phase 7 rule) |
|-------|--------|-------------------|
| **1** | Shared services, roles, party, items/price list, opening stock import | Merchants, items (counter) |
| **2** | Central money + stock ledger, opening balances | Accounts tools |
| **3** | Purchase order, goods received | PO + GRN |
| **4** | Sell order, dispatch, invoice | Sell + dispatch |
| **5** | Payments, approval, allocation, bank match | Receive pay, waiting list |
| **6** | Returns, order cancel | Return flows |
| **7** | Web screens **with each feature** | Incremental |
| **8** | WhatsApp text, screenshot, voice | — |
| **9** | Android | — |
| **10** | Alerts, reports, Ram Biotech supply | — |

**Preview code (hold):** sell/PO/chat in this module exist for demo; freeze new sell/PO work until phases 3–4.

## Spec conflicts (resolved)

| ID | Resolution |
|----|------------|
| C1 | Master phase 1 ≠ embedded sell/PO-first slice |
| C2 | Web ships per master phase, not full `10-web-ui` at once |
| C3 | Ram Agri bank match → `MATCHED` only; no `qualifiesForAutoVerify` post |
| C4 | Module money uses Decimal128 strings; global `MoneyLedgerEntry` still Number until phase 2 |
| C5 | Only `ledger/posting.service.js` may write Ram Agri ledger rows (phase 2+) |
| C6 | OCR under `llm/`, not `ai/` |
| C7 | Allocation needs invoices (phase 4); interim collect → advance only |
| C8 | Legacy `AgriSalesOrder` UI separate; no migration without approval |

## Legacy vs counter

| Surface | Path | Notes |
|---------|------|--------|
| Legacy hub | nursery-mgmt `/u/ram-agri-input`, crop/variety orders | Models partly removed |
| **Counter (new)** | `/u/ram-agri-input/counter/*` | `/api/v1/ram-agri-input` |