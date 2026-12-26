# Models (Phase 1)

Party fields on extended `Merchant` when `isRamAgriInputParty: true`.
Collections: `ram_agri_items`, `ram_agri_price_lists`, `ram_agri_batches`, `ram_agri_sell_orders`, `ram_agri_purchase_orders`, `ram_agri_reservations`, `ram_agri_chat_sessions`, `ram_agri_inbound_messages`.

States: Party PENDING|ACTIVE|BLOCKED|REJECTED; Sell DRAFT|PENDING_APPROVAL|CONFIRMED|...; PO DRAFT|CONFIRMED|SENT|PENDING_APPROVAL|CANCELLED.

SO/PO numbering: `SO-FY2526-000001` via `shared/ids.js`.