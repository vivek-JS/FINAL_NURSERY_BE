# Ram Agri Input — Models, Stock & Payment Ledger

Reference for how `FINAL_NURSERY_BE` models Ram Agri inputs, tracks stock, and posts money ledgers.

---

## 1. High-level architecture

```mermaid
flowchart TB
  subgraph master["Product master"]
    RIP["RamAgriInputsProduct<br/>crop + embedded varieties"]
  end

  subgraph stock["Stock layer"]
    BATCH["RamAgriBatch<br/>FIFO / expiry"]
    MOV["RamAgriStockMovement<br/>append-only qty audit"]
    RIP --> BATCH
    BATCH --> MOV
    BATCH -->|"syncVarietyStockFromBatches"| RIP
  end

  subgraph sales["Sales"]
    ASO["AgriSalesOrder<br/>payments[] + lineItems"]
  end

  subgraph money["Money / receivables"]
    RCL["RamAgriCustomerLedgerEntry<br/>retail farmers by mobile"]
    MLE["MoneyLedgerEntry book=RAM_AGRI<br/>B2B merchants + AP"]
  end

  ASO -->|"RETAIL + Ram Agri lines"| RCL
  ASO -->|"B2B merchant"| MLE
  GRN["GRN / PO"] --> BATCH
  GRN -->|"AP on Ram Agri lines"| MLE
```

There are **two money views** on purpose:

| Channel | Party key | Collection | Used for |
|--------|-----------|------------|----------|
| **Retail** (farmer / walk-in) | `customerMobile` (last 10 digits) | `RamAgriCustomerLedgerEntry` | Customer statement, advance transfer |
| **B2B** (`order.merchant`) | `Merchant._id` | `MoneyLedgerEntry` (`book: RAM_AGRI`, `side: AR`) | Unified money ledger UI, `merchant.outstandingAmount` |

B2B orders **do not** also write `RamAgriCustomerLedgerEntry` (avoids duplicate AR).

---

## 2. Data models

### 2.1 `RamAgriInputsProduct` — crop / product master

- **Collection concept:** one document per **crop** (`cropName` unique).
- **`productType`:** `seed` | `chemical` | `gift`.
- **`varieties[]`** (embedded subdocs), each with:
  - Units: `primaryUnit`, optional `secondaryUnit`, `conversionFactor`
  - Pricing: `defaultRate`, `sellerRate`, `dealerRate`, seasonal `rates[]`
  - **Denormalized stock:** `currentStock`, `stockValue`, `averagePrice`, `stockUpdatedAt`
  - Links: `linkedInventoryProductId`, `sowingPlantId` / `sowingSubtypeId`

Stock on the variety row is **derived from batches** via `syncVarietyStockFromBatches()` in `services/ramAgriBatchInventory.service.js` (sum of `remainingQuantity` on active/expired batches).

**Model:** `models/ramAgriInputsProduct.model.js`

### 2.2 `RamAgriBatch` — batch-level inventory

| Field | Role |
|-------|------|
| `batchNumber` | Unique (`RAG…` generated) |
| `ramAgriCropId` / `ramAgriVarietyId` | FK into master |
| `quantity` / `remainingQuantity` | Receipt vs available |
| `purchasePrice` | Valuation |
| `expiryDate` | FEFO / status |
| `status` | `active` \| `exhausted` \| `expired` \| `blocked` |
| `source` | `GRN`, `PO`, `MANUAL_ADJUSTMENT`, `OPENING_BALANCE`, `SALES_RETURN` |

Pre-save hook sets `exhausted` when `remainingQuantity <= 0`, and `expired` when past expiry.

**Model:** `models/ramAgriBatch.model.js`

### 2.3 `RamAgriStockMovement` — quantity ledger (not money)

Append-only rows per batch (grouped by `movementGroupKey` for UI lines).

**IN types:** `GRN_IN`, `MANUAL_IN`, `SALES_RETURN_IN`, `DEALER_RETURN_IN`, `ORDER_CANCEL_RESTORE_IN`  
**OUT types:** `MANUAL_OUT`, `SALE_DISPATCH_OUT`, `SOWING_RAISING_OUT`, `PURCHASE_RETURN_OUT`

Variety ledger API builds **CREDIT = IN**, **DEBIT = OUT**, running qty balance (`buildVarietyLedgerFromMovements`).

**Model:** `models/ramAgriStockMovement.model.js`  
**Service:** `services/ramAgriStockMovement.service.js`

### 2.4 `AgriSalesOrder` — sales + payments

- Header: customer / merchant, `orderChannel` (`RETAIL` vs `B2B`), totals, `paymentStatus`, `balanceAmount`.
- **`payment[]`:** `paidAmount`, `paymentStatus` (`COLLECTED`, `PENDING`, `REJECTED`, `BANK_VERIFIED`), modes, bank verification fields, wallet/QR, etc.
- **`lineItems[]`:** Ram Agri lines use `isRamAgriProduct`, `ramAgriCropId`, `ramAgriVarietyId`, qty/rate.

Ledger logging only when `shouldLogRamAgriLedger(order)` — at least one Ram Agri line (root or `lineItems`).

**Model:** `models/agriSalesOrder.model.js`  
**Controller:** `controllers/agriSalesOrder.controller.js`

### 2.5 `RamAgriCustomerLedgerEntry` — retail AR

| Field | Meaning |
|-------|---------|
| `customerMobile` | Party id (normalized to 10 digits when posting) |
| `debit` / `credit` | **Debit ↑ they owe**, **credit ↓** (payment / return) |
| `refType` | `ORDER`, `PAYMENT`, `ADJUSTMENT`, `REVERSAL`, `SALES_RETURN`, `ORDER_COMPLETION`, `PAYMENT_ADJUSTMENT`, `ORDER_ADJUSTMENT`, `BALANCE_ADJUSTMENT` |
| `orderId` / `paymentId` | Links back to `AgriSalesOrder` |

**Immutable:** updates/deletes blocked; corrections = new `REVERSAL` rows.

**Model:** `models/ramAgriCustomerLedger.model.js`

### 2.6 `MoneyLedgerEntry` — unified book (Ram Agri AP + B2B AR)

| Field | Meaning |
|-------|---------|
| `book` | `RAM_AGRI` (or `BIOTECH`) |
| `side` | `AR` (they owe us) or `AP` (we owe them) |
| `partyType` | `CUSTOMER`, `MERCHANT`, `SUPPLIER`, `FARMER` |
| `refType` | `SELL`, `PAYMENT`, `PURCHASE`, `SALES_RETURN`, `PURCHASE_RETURN`, `DISCOUNT`, `ADJUSTMENT`, `REVERSAL` |
| `idempotencyKey` | Unique — safe retries |

Sign convention (from model comments):

- **AR:** debit ↑ receivable, credit ↓ (payment / sale return).
- **AP:** credit ↑ payable, debit ↓ (payment / purchase return).

Retail farmer AR **stays on** `RamAgriCustomerLedgerEntry`; B2B merchant AR and Ram Agri purchases use `MoneyLedgerEntry`.

**Model:** `models/moneyLedgerEntry.model.js`

### 2.7 Supporting models

- **`RamAgriDailyClosingStock`:** manual IST daily closing per variety (vs `systemStockAtSave`).  
  `models/ramAgriDailyClosingStock.model.js`
- **`Merchant`:** `outstandingAmount`, totals; synced from money ledger for B2B AR.
- **`RamAgriSalesConfig` / user `ramAgriOutstandingLimitRupees`:** credit limits (`services/ramAgriOutstanding.service.js`).

---

## 3. Stock management logic

### Inbound (stock ↑)

1. **PO → GRN approve** on Ram Agri line → `processRamAgriGrnItem()` creates/updates `RamAgriBatch`, syncs variety stock, writes `GRN_IN` movements.
2. **Manual adjustment** → batch + `MANUAL_IN` / `MANUAL_OUT`.
3. **Sales return / cancel restore** → `SALES_RETURN_IN` / `ORDER_CANCEL_RESTORE_IN`.

### Outbound (stock ↓)

- **Dispatch** on agri order → batch allocations, `SALE_DISPATCH_OUT`.
- **Sowing / raising transfer** → `SOWING_RAISING_OUT` (packets to nursery).
- **Purchase return** → `PURCHASE_RETURN_OUT`.

### Source of truth

- **Physical qty:** `RamAgriBatch.remainingQuantity` (FEFO allocation in batch service).
- **Fast read:** `variety.currentStock` (recomputed from batches).
- **Audit / variety ledger UI:** `RamAgriStockMovement` (preferred); legacy path still scans GRNs + orders if no movements (`controllers/ramAgriLedger.controller.js` → `getVarietyLedger`).

---

## 4. Payment & money ledger logic

### 4.1 Sign convention (running balance)

For **customer mobile ledger** (`getRamAgriRunningBalanceAfterMobile` in `utils/ramAgriLedgerHelper.js`):

```text
running += debit - credit
```

- **Positive balance** → customer **owes** (receivable).
- **Negative balance** → **advance** (overpaid).

### 4.2 When entries are created

| Event | Retail (`!merchant`) | B2B (`merchant`) |
|-------|----------------------|------------------|
| Order created (accepted) | `RamAgriCustomerLedgerEntry` `ORDER` **debit** = `totalAmount` | `MoneyLedgerEntry` `SELL` **debit** + any **COLLECTED** payments as **credit** (`postAgriSalesOrderAr`) |
| Payment → `COLLECTED` | `refType: PAYMENT` **credit** | `postAgriSalesPaymentAr` **credit** |
| Payment un-collected after `COLLECTED` | `REVERSAL` **debit** (payment status rolled back if ledger fails) | `reverseAgriSalesPaymentAr` → ledger `REVERSAL` |
| Sales return | `SALES_RETURN` **credit** (`postAgriSalesReturnLedgers`) | Same service posts **credit** on `MoneyLedgerEntry` for merchant |
| Order cancel (B2B) | Customer ledger adjustments in order controller | `reverseAgriSalesOrderAr` reverses SELL + PAYMENT lines |
| Manual customer adjustment | API `manual-entry` → `ADJUSTMENT` debit/credit | N/A (use `/money-ledger/payments` etc.) |
| Advance between customers | `transfer-advance` → paired `ADJUSTMENT` | N/A |

**Idempotency examples:**

| Key pattern | Use |
|-------------|-----|
| `ram_agri:ar:order:{orderId}` | Retail order debit |
| `ram_agri:ar:order:{orderId}:payment:{paymentId}` | Retail payment credit |
| `ram_agri:ar:sell:{orderId}` | B2B SELL debit |
| `ram_agri:ar:sell:{orderId}:payment:{paymentId}` | B2B payment credit |

Retail uses `metadata.idempotencyKey`; B2B uses top-level `idempotencyKey` on `MoneyLedgerEntry`.

### 4.3 Purchases (AP)

On **approved GRN**, `postPurchaseFromGrn()` (`services/moneyLedger/purchasePosts.js`) splits lines:

- Classic inventory → `book: BIOTECH`, `side: AP`
- Ram Agri lines → `book: RAM_AGRI`, `side: AP`, **credit** = amount owed to supplier/merchant

`Merchant.outstandingAmount` / `Supplier.outstandingAmount` can combine BIOTECH + RAM_AGRI AP balances.

### 4.4 Finance shadow

`createCustomerLedgerEntry()` also calls `modules/finance/integration/financeShadow.shadowAgriFromLedgerRow()` (best-effort) so central finance projections can follow agri customer lines without blocking the main path.

### 4.5 Payment status vs ledger

Only **`COLLECTED`** payments hit the ledger as credits. Status transitions to/from `COLLECTED` drive retail and B2B money posts in `agriSalesOrder.controller.js` (`updatePaymentStatus`).

---

## 5. HTTP APIs

**Base:** `/api/v1/inventory/…` (authenticated), plus `/api/v1/inventory/money-ledger/…`.

| Endpoint | Purpose |
|----------|---------|
| `GET /ram-agri-inputs` | Crop master CRUD subtree |
| `GET /ram-agri-inputs/batches` | Batch list / summary |
| `GET /ram-agri-variety-ledger?cropId&varietyId` | Stock qty ledger |
| `GET /ram-agri-customer-ledger?customerMobile` | Retail money statement |
| `GET /ram-agri-customer-ledger/parties` | Customer party list + balances (`requirePaymentAccess`) |
| `POST /ram-agri-customer-ledger/transfer-advance` | Advance transfer |
| `POST /ram-agri-customer-ledger/manual-entry` | Manual debit/credit |
| `GET /ram-agri-merchant-ledger?merchantId` | **Purchase** view (PO/GRN as supplier) — not B2B sales AR |
| `GET /money-ledger/books` | `RAM_AGRI` vs `BIOTECH` |
| `GET /money-ledger/parties?book=RAM_AGRI` | Unified parties (farmers + merchants + suppliers) |
| `GET /money-ledger/parties/:partyType/:partyId?book=RAM_AGRI` | Statement |
| `POST /money-ledger/payments` | Standalone payment flows |
| `POST /money-ledger/discounts` | Party discount |
| `POST /money-ledger/documents/:type/:id/payments` | Document-scoped payment |

Alternate mount: `GET /api/v1/inventory/ram-agri-customer-ledger/parties` (see `app.js`).

**Routes:** `routes/inventory.route.js`, `routes/moneyLedger.route.js`

`services/ramAgriMoneyLedgerAr.service.js` bridges farmer statements (`RamAgriCustomerLedgerEntry`) and merchant AR (`MoneyLedgerEntry`) for money-ledger UIs (`partyKind`: `ALL` | `FARMER` | `MERCHANT`).

---

## 6. Key services & utilities

| Area | File |
|------|------|
| Customer ledger create + balance | `utils/ramAgriLedgerHelper.js` |
| Retail idempotent wrapper | `services/moneyLedger/agriAdapter.js` |
| B2B sell / pay / reverse | `services/moneyLedger/agriSellPosts.js` |
| Order create soft post | `services/moneyLedger/agriOrderMoneyLedger.helpers.js` |
| Sales return | `services/salesReturnLedger.service.js` |
| GRN AP split | `services/moneyLedger/purchasePosts.js` |
| Append-only post + party balance | `services/moneyLedger/postEntry.js` |
| Unified party list / statement | `services/moneyLedger/unifiedPartyLedger.js` |
| Stock movements + variety ledger | `services/ramAgriStockMovement.service.js` |
| Batch + sync variety | `services/ramAgriBatchInventory.service.js` |
| Ledger HTTP | `controllers/ramAgriLedger.controller.js`, `controllers/moneyLedger.controller.js` |

---

## 7. Design rules (for changes)

1. **Append-only ledgers** — never update/delete ledger rows; use `REVERSAL` / `postLedgerReversal` (`services/moneyLedger/reversals.js`).
2. **No double AR on B2B** — merchant sales → `MoneyLedgerEntry` only, not customer mobile ledger.
3. **Mobile normalization** — last 10 digits (`normalizeAgriCustomerMobile`); merchants with same phone are excluded from farmer party list.
4. **Gross sale on B2B** — `originalTotalAmount` if set, else `totalAmount`; returns bump `returnCreditAmount` and post credits without rewriting history.
5. **Stock vs money** — `RamAgriStockMovement` is quantity only; money uses the collections above.
6. **Ledger failure on payment status (retail)** — payment status change is **rolled back** if customer ledger write fails.

---

## 8. Roles

`RAM_AGRI_SALES`, `RAM_AGRI_SALES_MANAGER`, `RAM_AGRI_SALES_OFFICE_MANAGER`, `RAM_AGRI_MASTER`, `RAM_AGRI_INPUT_ADMIN` — order/payment and dashboard access; several ledger party routes use `requirePaymentAccess`.

**User model:** `models/user.model.js`

---

## 9. Related docs

- `docs/RAM_AGRI_ORDER_SALES_RETURN_STOCK_TEST_CASES.md`
- `docs/whatsapp/ORDER_FORMATS.md` (Agri / Ram agri WhatsApp orders)

---

*Last aligned with codebase structure in `FINAL_NURSERY_BE`.*