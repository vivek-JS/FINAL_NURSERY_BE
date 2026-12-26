# WhatsApp strict formats (orders + onboard)

Payment screenshots: no template — [09-wa-payment.md](../09-wa-payment.md).

## Commands
HELP / मदत | ONBOARD / नोंदणी | SELL / विक्री | PURCHASE / खरेदी | STOCK | BALANCE | होय / रद्द

## ONBOARD
```
ONBOARD
Role*: buyer | supplier | both
Name*: ...
Village*: ...
Mobile*: <10 digits typed>
Credit limit / days (buyer)
Account no / IFSC (supplier, typed)
```

## SELL
```
SELL
Party*: <name or mobile>
<item> - <qty> <unit>
Payment: cash | udhari
Date: dd-mm
```

## PURCHASE
```
PURCHASE
Party*: <supplier>
<item> - <qty> <unit> [- rate]
Date: dd-mm
```

Flow: summary → होय | बदल | रद्द → one confirm = one record (idempotency).