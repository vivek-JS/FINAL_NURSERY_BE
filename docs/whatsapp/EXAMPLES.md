# WhatsApp examples

Copy one block into the group. The first line decides the slip. Marathi and English are the same slip.

Rules for the other fields are in [ORDER_FORMATS.md](./ORDER_FORMATS.md).

---

## Plant booking

Booking group only (`Booking…` or `Mission 100% Booking`).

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

```
Name. Ravi Patil
Mobile. 9876543210
Village. Kavalapur
Variety. G9
Qty. 1000
Rate. 12
Tray. 99
Delivery. 18/12/26
Advance. 500 Cash
```

Short form, when the phone, the plant, and the quantity are all there:

```
Ravi Patil
9876543210
G9-1000
```

---

## Payment screenshot

Quote the booking, or send the photo alone just after it. Google Pay or PhonePe.

Or put the whole booking on the photo as the caption:

```
नाव. रवी पाटील
नंबर. 9876543210
गाव. कवलापूर
रोप. G9
संख्या. 1000
```

---

## Seed order

Allowed group or booking group. Name, then district taluka village. One product per line: crop, variety, quantity.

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

`Agri order` and `Ram agri` are the same first line as `Seed order`.

---

## Purchase

Merchant or supplier, then product lines. The last two numbers are quantity and rate. Saved for the office. Stock stays as it is.

A photo of the bill can be sent with this caption, or with only the first two lines. The server reads the bill, matches the merchant and each product, and replies. A bill can arrive when there is no purchase order yet.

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

Bill photo, when the rows are on the invoice. Caption is the kind and the merchant:

```
खरेदी
rama seeds
```

```
Purchase
rama seeds
```

---

## Sell

Merchant or buyer, then product lines. Quantity, then rate. A bill photo on this caption is read and matched the same way.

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

Bill photo on a sell. Caption is the kind and the merchant:

```
विक्री
krushi kendra
```

```
Sell
krushi kendra
```

---

## Sell return

Mobile or order number, then product lines.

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

---

## Purchase return

Supplier or PO number, then product lines.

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

## Stock

One crop and variety. The bot replies with the quantity on hand.

```
स्टॉक
tomato hybrid
```

```
Stock
tomato hybrid
```

A crop alone lists every variety of that crop:

```
स्टॉक
tomato
```

```
Stock
tomato
```
