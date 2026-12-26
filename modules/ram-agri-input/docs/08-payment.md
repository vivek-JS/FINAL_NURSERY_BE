# Payments and approval (Phase 2)

Depends on: [07-ledger.md](./07-ledger.md). Hard rule **9**: only an **accountant's approval** posts a payment. Bank match or screenshot **never** auto-posts.

## Party-wise open item

### Approval
- Payment from sales, staff, merchant, WhatsApp, Android, or **screenshot** → save as **`WAITING_APPROVAL`** (“Waiting for accountant approval”).
- While waiting: **no** ledger row, **no** allocation, **no** outstanding or credit limit change. Show **“Pending approval Rs X”** on party, bills, alerts.
- Accountant: **Mark collected** (ledger + allocation in one transaction) or **Reject** (reason required, sender informed).
- Accountant's own entry may go **directly collected** with audit.
- States: `WAITING_APPROVAL` → `COLLECTED` | `REJECTED` | `CANCELLED`; `COLLECTED` → `REVERSED`.
- Bank statement match = **suggestion only**; accountant still approves.

### Approval cases
| Case | Action |
|------|--------|
| Same UTR / cheque / party+amount+date | Warn; **block** repeated UTR |
| Screenshot, no bank credit yet | Keep waiting |
| Amount ≠ money received | Reject and re-enter; never silent edit |
| Wrong party | Reject, or reverse if already collected |
| Cheque | Collect only after clear |
| Cash with sales person | Waiting until handover; report by person |
| Creator cancel | Only while waiting |
| Waiting > 2 days | Remind accountant |
| Double click / two accountants | Post once (idempotency) |
| Merchant notify | “waiting for approval” then “collected” or “rejected” |

### Allocation (at approval only)
- Named bill first; else oldest due date, then older invoice.
- Fill each bill fully before next. **No** proportional split.
- Skip disputed bills with reason. Extra → **advance**.
- Accountant may edit; total ≤ payment; bill ≤ pending.
- `Allocation(payment|creditNote, invoice, amount)` separate from ledger, audited. Lock party while allocating.
- Reversal removes allocations and reopens bills.

## Web screens (Phase 2+)
Party account: outstanding, overdue, advance; unpaid bills; statement; receive payment; pay supplier; **payments waiting for approval**; ageing (not due, 1–30, 31–60, 61–90, 90+).

## Code (planned)
`payments/` — entry model, approval service, allocation, bank-match adapter (suggestions only).