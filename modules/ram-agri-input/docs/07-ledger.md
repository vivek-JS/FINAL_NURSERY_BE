# Ledger (Phase 2 — start after Phase 1 works)

## Rules
- One **posting service** is the only code that writes money ledger rows.
- Reuse **`MoneyLedgerEntry`** (`book: RAM_AGRI`) when present. Farmers post here too.
- If legacy **`RamAgriCustomerLedgerEntry`** data exists: propose migration + balance comparison; **do not run** without approval.
- Rows are **append-only**. Corrections are **reversals**. Every post has an **idempotency key**. Use **Decimal128**.
- Stock has its own append-only ledger. Documents that change both use **one MongoDB transaction**.

## Posting events

| Event | Money | Stock |
|-------|-------|-------|
| Sell or purchase order | none | reserve only (sell) |
| Sales invoice with dispatch | party owes more | out |
| Money received | party owes less | none |
| Sale return (credit note) | party owes less | in |
| Goods received with bill | we owe more | in |
| Supplier payment | we owe less | none |
| Purchase return (debit note) | we owe less | out |
| Cancel or bounce | reversal | reverse if goods moved |

## Build order (Phase 2)
1. Ledger and posting service (`ledger/`)
2. Sales invoice and dispatch
3. Payments and allocation (`payments/`)
4. Goods received
5. Returns (`returns/`)
6. Bank matching (reuse `modules/banking`; accountant approves — no auto-post)
7. Reports and alerts

## Tests (required before Phase 2 done)
Partial and part-wise payment, one payment for many bills, advance then invoice, double submit, same UTR twice, bounced cheque, return on a paid bill, two users allocating together, stock ledger matching batch quantity, party balance equal to unpaid bills minus unused advances and credits.

## Code (planned layout)
- `ledger/posting.service.js` — **only writer** to money + stock ledger rows
- `ledger/README.md` — public API, dependencies