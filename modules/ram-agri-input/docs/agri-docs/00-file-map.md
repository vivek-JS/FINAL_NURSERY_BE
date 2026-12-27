# Ram Agri Input — which file for what

Use this map before editing code. **Phase 1** = built now. **Later** = not in repo yet; do not invent paths — add here when implemented.

Module root: [`modules/ram-agri-input/`](../../)

---

## WhatsApp (all flows)

| What | Phase | Files |
|------|-------|--------|
| DM hook (Baileys) | P1 | [`channels/whatsapp/handler.js`](../../channels/whatsapp/handler.js) |
| Redis Bull worker + reply | P1 | [`channels/whatsapp/queue.js`](../../channels/whatsapp/queue.js) |
| ERP router registration | P1 | [`services/whatsapp/inboundRouter.js`](../../../../services/whatsapp/inboundRouter.js) (repo root) |
| Send text | P1 | [`services/whatsapp/transport.js`](../../../../services/whatsapp/transport.js) |
| Pipeline (all intents) | P1 | [`chat/core.js`](../../chat/core.js) |
| Strict templates / commands | P1 | [`chat/rule-parser.js`](../../chat/rule-parser.js) |
| Marathi reply strings | P1 | [`chat/replies.js`](../../chat/replies.js), [`docs/06-replies.md`](../06-replies.md), [`docs/07-whatsapp-formats.md`](../07-whatsapp-formats.md) |
| Session + dedupe | P1 | [`chat/session.js`](../../chat/session.js), [`chat/inbound.js`](../../chat/inbound.js), [`chat/inboundMessage.model.js`](../../chat/inboundMessage.model.js) |
| LLM draft (never saves) | P1 | [`llm/parser.js`](../../llm/parser.js), [`llm/schemas.js`](../../llm/schemas.js), [`llm/README.md`](../../llm/README.md) |
| Voice → transcript | P1 | [`llm/speech.js`](../../llm/speech.js) |

---

## Purchase order (we buy)

| What | Phase | Files |
|------|-------|--------|
| Spec / cases P01–P14 | P1 | [`docs/05-purchase.md`](../05-purchase.md) |
| Model | P1 | [`purchase/purchaseOrder.model.js`](../../purchase/purchaseOrder.model.js) |
| Business logic | P1 | [`purchase/purchase.service.js`](../../purchase/purchase.service.js) |
| Line shape (shared with sell) | P1 | [`sell/orderLine.schema.js`](../../sell/orderLine.schema.js) |
| Chat confirm | P1 | [`chat/core.js`](../../chat/core.js) → `confirmPurchaseOrder` |
| HTTP (items/parties/chat) | P1 | [`routes/index.js`](../../routes/index.js) |
| Tests | P1 | [`tests/rule-parser.test.mjs`](../../tests/rule-parser.test.mjs) (strict `PURCHASE` block) |

**Goods received:** `POST /purchase-orders/:id/receive` → `receivePurchaseOrderGoods` (stock + AP). PO save itself posts neither.

**Later:** PO send to supplier (P14), purchase **return** — new folder `purchase-return/` or extend `purchase/`.

---

## Sell order (we sell)

| What | Phase | Files |
|------|-------|--------|
| Spec / cases S01–S24 | P1 | [`docs/04-sell.md`](../04-sell.md) |
| Model | P1 | [`sell/sellOrder.model.js`](../../sell/sellOrder.model.js) |
| Business logic + credit + stock hold | P1 | [`sell/sell.service.js`](../../sell/sell.service.js) |
| Stock hold rows (not ledger) | P1 | [`sell/reservation.model.js`](../../sell/reservation.model.js) |
| Price list | P1 | [`item/priceList.model.js`](../../item/priceList.model.js), [`item/item.service.js`](../../item/item.service.js) `getCurrentPrice` |
| Chat confirm | P1 | [`chat/core.js`](../../chat/core.js) → `confirmSellOrder` |

**Later:** dispatch (`PART_DISPATCHED` / `DISPATCHED`), sell **return** — new `sell-return/` (or `returns/sale/`).

---

## Purchase return

| Phase | Status | Where to add |
|-------|--------|----------------|
| Later | Not built | Plan: `purchase-return/` — model, service, `chat.handler` or extend `chat/rule-parser.js` + `chat/core.js`; WhatsApp format in `docs/07-whatsapp-formats.md` |
| Reference only | Old ERP (removed) | Git commit `4009f11b` — do **not** restore without approval |

---

## Sell return (sales return)

| Phase | Status | Where to add |
|-------|--------|----------------|
| Later | Not built | Plan: `sell-return/` or `returns/sale/`; finance hook via existing [`modules/finance/events/handlers/agriHandlers.js`](../../../finance/events/handlers/agriHandlers.js) `AGRI_SALES_RETURN` when ledger phase runs |
| P1 | No stock/ledger on returns | — |

---

## Stock (quantity / batches)

| What | Phase | Files |
|------|-------|--------|
| Batch read + admin set qty (P1) | P1 | [`item/batch.model.js`](../../item/batch.model.js), [`item/item.controller.js`](../../item/item.controller.js) `POST .../batches` |
| Available qty / FEFO read | P1 | [`item/item.service.js`](../../item/item.service.js) |
| Central stock writer | P2 | [`stock/stock.service.js`](../../stock/stock.service.js) `applyStockDelta` |
| Sell reservation (decrement batch) | P1 | [`sell/sell.service.js`](../../sell/sell.service.js) `reserveStock` → `reserveFefo` |
| Catalog + packs + aliases | P1 | [`item/item.model.js`](../../item/item.model.js) |
| `STOCK` WhatsApp query | P1 | [`chat/core.js`](../../chat/core.js), [`chat/rule-parser.js`](../../chat/rule-parser.js) |

**Writer:** only [`stock/stock.service.js`](../../stock/stock.service.js) may change `ram_agri_batches.availableQty`. Movements live in `ram_agri_stock_movements`.

---

## Payment (receipts / payouts)

| Phase | Status | Where to add / reuse |
|-------|--------|----------------------|
| P1 | **Not in Ram Agri module** | Sell `cash` / `udhari` is terms only — no payment capture |
| Later | Central engine | Plan: `modules/payments/` or `ram-agri-input/payments/` — **only** writer for payment records |
| Reuse (existing ERP) | Biotech / farmer orders | [`modules/banking/`](../../../banking/), [`services/orderPayment.service.js`](../../../../services/orderPayment.service.js) — **do not duplicate** for nursery orders |

**Later WhatsApp:** `PAYMENT IN/OUT`, screenshot → `PENDING_VERIFY` — extend [`llm/`](../../llm/) (e.g. `vision-parser.js`); confirm via ICICI — see banking reconciliation below.

---

## Ledger (money / GL)

| Phase | Status | Where to add / reuse |
|-------|--------|----------------------|
| P1 | **No posts** on sell/PO confirm | Hard rule in [`AGENTS.md`](../../AGENTS.md) |
| Later Ram Agri AR/AP rows | Central payment engine | Reuse [`services/moneyLedger/postEntry.js`](../../../../services/moneyLedger/postEntry.js) `book: RAM_AGRI` — **only** from payment engine on `CONFIRMED` + idempotency |
| Later GL shadow | Finance module | [`modules/finance/integration/financeShadow.js`](../../../finance/integration/financeShadow.js), [`modules/finance/events/handlers/agriHandlers.js`](../../../finance/events/handlers/agriHandlers.js) |
| Opening balance (O14) | Later | Accounts API only — not chat; `canPostOpeningBalance` in [`shared/roles.js`](../../shared/roles.js) |

---

## Party / onboarding (often needed with sell & PO)

| What | Phase | Files |
|------|-------|--------|
| Model | P1 | [`models/merchant.model.js`](../../../../models/merchant.model.js) (`isRamAgriInputParty`, …) |
| Service / validators | P1 | [`party/party.service.js`](../../party/party.service.js), [`party/party.validators.js`](../../party/party.validators.js) |
| Admin approve | P1 | [`party/party.controller.js`](../../party/party.controller.js), [`routes/index.js`](../../routes/index.js) |
| Spec O01–O14 | P1 | [`docs/03-onboarding.md`](../03-onboarding.md) |

---

## Shared cross-cutting

| Concern | Files |
|---------|--------|
| Feature flag | [`shared/config.js`](../../shared/config.js) |
| Decimal128 money | [`shared/money.js`](../../shared/money.js) |
| SO/PO numbers (FY) | [`shared/ids.js`](../../shared/ids.js) |
| Confirm once | [`shared/idempotency.model.js`](../../shared/idempotency.model.js) |
| Bank account encrypt | [`shared/encrypt.js`](../../shared/encrypt.js) |
| Audit | [`shared/audit.model.js`](../../shared/audit.model.js) |
| HTTP mount | [`app.js`](../../../../app.js) → `/api/v1/ram-agri-input` |

---

## ICICI / bank reconciliation (payments phase)

Not under `ram-agri-input` today — **reuse**, do not rewrite:

| Concern | Files (repo) |
|---------|----------------|
| Statement fetch + normalize | [`services/iciciStatement.service.js`](../../../../services/iciciStatement.service.js) |
| Bank lines | [`models/bankStatementEntry.model.js`](../../../../models/bankStatementEntry.model.js) |
| Match engine | [`modules/banking/services/reconciliationEngine.service.js`](../../../banking/services/reconciliationEngine.service.js) |

Wire from future `payments/providers/icici/` adapter.

---

## Quick “I want to change…”

| Change | Start here |
|--------|------------|
| WhatsApp wording / formats | `docs/06-replies.md`, `docs/07-whatsapp-formats.md`, `chat/replies.js` |
| New strict command | `chat/rule-parser.js` + `chat/core.js` |
| Sell pricing / stock hold | `sell/sell.service.js` |
| PO rules | `purchase/purchase.service.js` |
| Add sell return | New doc `docs/agri-docs/08-sell-return.md` + new service folder when approved |
| Post ledger | **Not Phase 1** — payment engine + `moneyLedger/postEntry.js` only |