# Order, payment, and inventory formats

Copy a slip into the group that matches it. The first line, or the labels, decide the kind. Marathi and English are the same slip. Extra spaces, `*` bold, commas in numbers, and Devanagari digits (`०–९`) are ignored. No date means today in India.

| Slip | Bot saves it today |
|---|---|
| Farmer plant booking | Yes, into the WhatsApp order queue. Staff still confirm it in Add Order. |
| Google Pay / PhonePe screenshot on that booking | Yes. Payment is filled on the queue, or posted on the order after it is placed. |
| Seed order (`कृषी ऑर्डर`) | Yes, when every crop and variety matches the catalog. The rate comes from the catalog. Send date is today. |
| Stock (`स्टॉक`) | Yes. The bot replies with the quantity on hand. Stock is not changed. |
| Purchase, sell, sell return, purchase return | Yes, as a note for the office. Stock is not changed. |

Copy-paste examples of every slip are in [EXAMPLES.md](./EXAMPLES.md). Primary nursery slips are in [PRIMARY_WHATSAPP.md](../PRIMARY_WHATSAPP.md). Vehicle load and plant return commands are in [WHATSAPP_LOAD_RETURN_COMMANDS.md](../WHATSAPP_LOAD_RETURN_COMMANDS.md).

---

## 1. Farmer plant booking

Send this in a booking group (`Booking…` or `Mission 100% Booking`). Hardening and Sowing groups are ignored.

```
नाव. रवी पाटील
नंबर. 9876543210
गाव. कवलापूर
रोप. G9
संख्या. 1000
भाव. 12
मीडिया. 99
डिलिव्हरी. 18/12/26
आगाऊ. 500 Cash
```

English labels work on the same lines: `Name`, `Mobile`, `Village`, `Variety`, `Qty`, `Rate`, `Tray`, `Delivery`, `Advance`.

A short line is also an order when the phone, the quantity, and the plant are all there: `Ravi Patil` then `9876543210` then `G9-1000`.

A later message in the same chat, or a reply to the slip, updates that queue row. `भाव. 14` changes only the rate. A bare `n` changes nothing.

| Field | Marathi or English | Required |
|---|---|---|
| Name | `नाव`, `शेतकऱ्याचे नाव`, `Name` | No. A known mobile fills it |
| Mobile | `नंबर`, `मोबाईल`, `Mobile` | Yes, 10 digits |
| Village | `गाव`, `Village` | No |
| Plant | `रोप`, `वाण`, `Variety` | Yes. `G9` and `G-9` are banana G9 |
| Quantity | `संख्या`, `रोप संख्या`, `Qty` | Yes |
| Rate | `भाव`, `दर`, `Rate` | No |
| Tray | `मीडिया`, `ट्रे`, `Tray` | No. The number is the cavity |
| Delivery | `डिलिव्हरी`, `पोच`, `Delivery` | No. `18/12/26` or `18-12-2026` |
| Advance | `आगाऊ`, `Advance` | No. Amount, then `Cash`, `UPI`, `NEFT`, or `Cheque` |

The sender's WhatsApp number is the sales person or dealer.

---

## 2. Payment screenshot

Google Pay and PhonePe only. The scan reads the amount, UTR, payee, date, and app name. The same scan as the receipt upload on Add Order.

### 2a. Reply onto an order

Quote the booking, or send the photo alone just after it. No caption is required.

The amount on the screenshot replaces a typed advance. The payment mode becomes UPI. The photo is the receipt.

- The order is still in the queue: the form opens with amount, UTR, payee, date, and the photo filled in.
- The order is already placed: the payment is added to that order and stays pending verification.
- The photo is not Google Pay or PhonePe: the bot asks for that slip. A farmer photo with no quote is left for the visit handler.

### 2b. Screenshot with the whole order typed on it

The caption is the booking from section 1. The photo is the payment. Both are saved on one queue row.

```
नाव. रवी पाटील
नंबर. 9876543210
गाव. कवलापूर
रोप. G9
संख्या. 1000
```

Send that text as the caption of the Google Pay or PhonePe screenshot. A typed advance does not override the amount on the screenshot.

If that caption has a different 10-digit mobile from the order you quoted, it is a new order. The payment stays on the new order.

The bot replies with the amount and the UTR. `UTR दिसत नाही` means the slip was read and the reference was not. A placed order is not given a payment until the UTR is visible.

---

## 3. Seed order

Send this in an allowed WhatsApp group or a booking group. The customer is two lines: the name, then district, taluka, and village. Each product is one line: crop, variety, quantity. Rate, delivery, and a booker name are not written. The bot uses today's date and the catalog rate.

```
कृषी ऑर्डर
9876543210
vivek
jalgaon bhuswal wanjola
tomato hybrid 1200
papya gavrani 20
```

```
Seed order
9876543210
vivek
jalgaon bhuswal wanjola
tomato hybrid 1200
papya gavrani 20
```

Also accepted as the first line: `Agri order`, `Ram agri`.

If a crop or variety does not match one catalog name, the bot replies `जुळले नाही` and does not create the order. `papya` matches `Papaya`.

| Field | How to write it | Required |
|---|---|---|
| Kind | `कृषी ऑर्डर`, `Seed order`, `Agri order`, `Ram agri` | Yes, first line |
| Mobile | 10 digits on their own line | Yes |
| Name | `vivek` | Yes |
| Place | `jalgaon bhuswal wanjola` — district, taluka, village | Yes |
| Product | `tomato hybrid 1200` — crop, variety, quantity | Yes. One line per product |

The sender's WhatsApp number must be a staff user. A field sales number is stored as the sales person.

---

## 4. Purchase, sell, and returns

These slips are saved for the office. The bot replies `स्टॉक हलला नाही`. They do not receive goods, approve a sale, or post a return.

Purchase and sell product lines are crop, variety, quantity, then rate. A photo of the invoice can be attached to that message. The caption can be the full slip, or only the kind and the merchant when the bill itself has the rows. The server reads the bill, matches the merchant and each product, and replies with what matched. `सापडले नाही` is a name that is not in the catalog. The bill can arrive when there is no purchase order yet.

Purchase. The first line after the kind is the merchant or the supplier.

```
खरेदी
rama seeds
tomato hybrid 100 450
papya gavrani 20 180
```

```
Purchase
rama seeds
tomato hybrid 100 450
papya gavrani 20 180
```

Bill photo. The caption is only the kind and the merchant when the rows are on the invoice:

```
खरेदी
rama seeds
```

Sell. The first line after the kind is the merchant or the buyer.

```
विक्री
krushi kendra
tomato hybrid 50 420
papya gavrani 10 180
```

```
Sell
krushi kendra
tomato hybrid 50 420
papya gavrani 10 180
```

```
विक्री
krushi kendra
```

Sell return. The first line after the kind is the mobile or the order number.

```
विक्री परत
9876543210
tomato hybrid 10
```

```
Sell return
9876543210
tomato hybrid 10
```

Purchase return. The first line after the kind is the supplier or the PO number.

```
खरेदी परत
PO-123
tomato hybrid 10
```

```
Purchase return
PO-123
tomato hybrid 10
```

---

## 5. Stock

The bot replies with the quantity on hand. Nothing is written.

```
स्टॉक
tomato hybrid
```

```
Stock
tomato hybrid
```

A crop with no variety lists every variety of that crop:

```
स्टॉक
tomato
```

```
Stock
tomato
```
