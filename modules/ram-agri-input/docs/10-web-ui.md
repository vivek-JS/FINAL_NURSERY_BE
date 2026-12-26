# Web UI (Phase 1 spec; build after screen plan approval)

Read business rules in `01`–`06`. Reuse existing ERP web app: framework, design system, auth, layout, API client. **Screen plan first → approval → code.**

## Users
Office staff (desktop), sales (phone browser), admin (approvals), accounts. Role-based visibility.

## Look and feel
Counter tool for fertilizer/seed: dense, calm.
- Default tokens if no DS: surface white, ink `#1C2420`, primary `#2F6B3C`, warn `#B77900`, block `#B3261E`, lines `#D9DED9`. Font **Mukta**; tabular numbers.
- Tables over card grids. Status = text + colour. Marathi/English switch. ₹2,00,000 and dd-mm-yyyy.

## Menu
**Phase 1 (build):** Home, Chat entry, Merchants, Sell orders, Purchase orders, Approvals.  
**Later (disabled in nav):** Goods received, Stock, Returns, Payments, Bank matching, Alerts, Reports, Settings.

## Home
Work lists: merchants awaiting approval, orders on hold, my drafts, POs past delivery. Actions: New merchant, Sell order, Purchase order.

## Merchants
List: code, name, village, mobile, roles, credit limit, status. Search name/mobile/village. Filters: role, status, village.

**New merchant — two panes:** paste/record + “Fill form” | form with highlights (filled / missing / invalid; never guessed).  
Steps: Identity → Address → Credit (buyer) → Bank → Licences/GST. Duplicate mobile, similar name+village, double account entry, inline IFSC/GSTIN/mobile validation, autosave draft.

**Detail:** Profile, Orders, Purchases, Documents, History (Balance/Ledger later).  
**Approval:** licences, set limit/days, Approve / Reject (reason) / Block, audit trail.

## Sell order
Party search + credit summary. Lines: item, pack, qty, rate, tax, amount, stock, lot/expiry. Warnings: short stock, expiry, rate, limit. Sticky total → Confirm or Send for approval. Recheck before save. List with source column.

## Purchase order
Supplier, expected date, lines, last rate reference, rate pending. Open PO warning. Confirm, Send, Amend, Cancel.

## Chat entry
Chat left, live draft right. Voice transcript. Choices for ambiguous party/item. Save only on Confirm. Strict format fallback if AI down.

## Shared UX
Loading, empty, error, permission, offline. Idempotency on confirm. Concurrent edit banner. 360px: stacked rows/tabs. Accessible labels and focus.

## Shared components (plan)
PartyPicker, ItemLineTable, StatusBadge, CreditSummary, DraftPanel, ChatBox, VoiceRecorder, ConfirmDialog, AuditTimeline.

## Build order (UI)
Layout + components → Merchants → Approvals → Sell → Purchase → Chat. Mock missing APIs; list APIs needed.

## Intuitive use (required)
3-step merchant form; smart defaults; errors beside fields; disabled button explains why; next-step CTAs; global + New and search; mobile large targets.

**Prototype first:** merchant onboarding clickable; 3 staff usability test (&lt;2 min merchant, &lt;1 min 5-line order) before other screens.