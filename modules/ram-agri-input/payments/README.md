# Payments (Phase 2 — not implemented)

**Purpose:** Payment entry, `WAITING_APPROVAL`, accountant collect/reject, allocation; bank match as hint only.  
**Public API (planned):** `createPayment`, `approvePayment`, `rejectPayment`, `allocateOnCollect`.  
**Depends on:** `ledger/` posting service, `modules/banking` for statement lines.  
**Spec:** `docs/08-payment.md`, `docs/09-wa-payment.md`