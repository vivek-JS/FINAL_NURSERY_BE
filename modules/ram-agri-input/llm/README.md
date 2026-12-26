# LLM (Ram Agri Input)

| File | Role |
|------|------|
| `parser.js` | Free-text → JSON draft (`parseMessageWithLlm`) |
| `schemas.js` | Validate LLM JSON (no DB writes) |
| `prompts.js` | System prompt + intent list |
| `maskDraft.js` | Redact mobile/account before LLM |
| `speech.js` | Sarvam voice → transcript |
| `index.js` | Public exports |

**Order:** `chat/rule-parser.js` (strict templates) first → `parser.js` only if rules fail → domain services resolve party/item in code.

Config: `shared/config.js` (`RAM_AGRI_LLM_MODEL`, `ANTHROPIC_API_KEY`).