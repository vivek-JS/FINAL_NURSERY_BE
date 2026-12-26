# Ram Agri Input module

Read only the doc section your task needs:

| Task | Doc |
|------|-----|
| **which file for purchase/sell/return/stock/payment/ledger/WhatsApp** | `docs/agri-docs/00-file-map.md` |
| models, states | `docs/01-model.md` |
| chat, parsing, voice, channels | `docs/02-chat.md` |
| onboarding | `docs/03-onboarding.md` |
| sell order | `docs/04-sell.md` |
| purchase order | `docs/05-purchase.md` |
| reply text | `docs/06-replies.md` |
| WhatsApp templates | `docs/07-whatsapp-formats.md` |
| LLM parser, schemas, voice STT | `llm/README.md` |

Hard rules: LLM never writes DB; orders/POs post no stock or money ledger in Phase 1; Decimal128 for money/qty; confirm once per idempotency key.

Feature flag: `RAM_AGRI_INPUT_ENABLED=true`