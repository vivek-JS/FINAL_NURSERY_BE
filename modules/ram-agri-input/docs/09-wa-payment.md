# WhatsApp payment with receipt screenshot (Phase 2)

See also [08-payment.md](./08-payment.md). Hard rule **2** exception: screenshot saves **once** as `WAITING_APPROVAL` — **no YES step**.

## Identity
- **Merchant** WhatsApp number → party = that merchant.
- **Staff** number → party from caption, else ask.
- **Unknown** number → record nothing; staff review queue.

## Image pipeline
1. Store image **privately**, **hash** (block reuse).
2. Vision LLM → JSON: `amount`, `utr`, `date`, `time`, `payer`, `payee`, `app`, `status`. Null if unreadable; **never guess**.
3. Save **`WAITING_APPROVAL`** with image attached. Unknown party/amount → `needs-details`, ask only that field. Missing UTR → flagged, ask to type.
4. Sender may **रद्द** while waiting; keep audit row.

## Bank check (separate field)
- `bankStatus`: `NOT_FOUND` | `MATCHED` (exact UTR + amount, credit to our account).
- Re-check on each statement fetch. **`MATCHED` never posts ledger.**

## Accountant UI
List shows `bankStatus`, image, extracted fields; sort matched-first.

## Replies
| When | Text |
|------|------|
| Receipt saved | पेमेंट नोंद झाली ({ref}). Rs {amount}. पडताळणी बाकी आहे. |
| Bank match (not posted) | Rs {amount} बँकेत मिळाले. अकाउंटंट पडताळणी बाकी आहे. |
| Approved | Rs {amount} खात्यात जमा झाले. बाकी Rs {balance}. |
| Rejected | पेमेंट नाकारले. कारण: {reason} |

If bank matched immediately after save, send **bank-match reply only** (not duplicate receipt text).

## Cases
Blurred image (ask again); UTR unreadable (type it); failed/pending txn (tell sender, not paid); wrong payee (flag); duplicate image/UTR (earlier ref); caption vs image amount (ask); not a receipt (say so); several images (one payment each); one merchant → two parties (ask which).

## Code (planned)
`llm/ocr-payment.js`, `payments/screenshot.service.js`, extend `chat/core.js` for C11 **payment image only**.