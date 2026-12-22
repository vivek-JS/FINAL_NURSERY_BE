# Primary WhatsApp formats

Copy one of these into the hardening / load group, another allowed WhatsApp group, or a personal chat with the ERP number. The first line decides the kind. A primary slip is read before vehicle-load matching, so a personal `Lagad` message is not treated as a dispatch. The last line that is not a field is the person's name. If the slip has `दिनांक` or `Date`, that date is used. If not, lagwad and inward use the WhatsApp posted date in India. A matching slip stays pending for primary approval.

Marathi and English are the same slip. These are all the same line: `आर 1. 4160`, `आर1 4160`, `R 1:4160`, `R1-4160`. Extra spaces, missing spaces, `*` bold, and `,` in numbers are ignored. Devanagari digits (`०–९`) are read as `0–9`.

`93/2790` and `2790/93` are both 93 trays and **2790 bottles** (30 bottles per tray). If the two numbers are not 30× apart, nothing is written. The pair is stored on the slip and on the lagwad row as trays and bottles.

Batch `272` matches `272`, `RB 272`, and `RB_272`.

---

## 1. Lagwad — Marathi

Sows bottles at primary. R1 + R2 + R3 must equal `ऐकुण रोप`. Ladies or gents must be at least 1. One bottle total is split across the sizes by plant count. On this sample, 2790 bottles become R1 524, R2 917, R3 1349.

```
माय अचीवमेंट
प्रायमरी 7 मध्ये
ऐकुण रोप. 22,152
आर 1. 4160
आर 2. 7280
आर 3. 10712
बॉटल ट्रे. 93/2790
बॅच नंबर. 272
लेडीज. 17
पुरुष. 0
अजित पाटील
```

Same slip with the optional lines. `प्रति व्यक्ती` on the message is ignored. ERP calculates per person as `round(total plants / (ladies + gents))`. Here `22152 / 17 = 1303`.

```
माय अचीवमेंट
दिनांक. 16/12/26
प्रायमरी 7 मध्ये
ऐकुण रोप. 22,152
आर 1. 4160
आर 2. 7280
आर 3. 10712
बॉटल ट्रे. 93/2790
बॅच नंबर. 272
लेडीज. 17
पुरुष. 0
प्रति व्यक्ती. 1303 रोप
अजित पाटील
```

Also accepted as the first line: `माय अचीवमेट`.

---

## 2. Lagwad — English

```
Lagwad
Primary 7
Total plants. 22152
R1. 4160
R2. 7280
R3. 10712
Bottle tray. 93/2790
Batch number. 272
Ladies. 17
Gents. 0
Ajit Patil
```

With the optional lines:

```
Lagwad
Date. 16/12/26
In primary 7
Total plants. 22152
R1. 4160
R2. 7280
R3. 10712
Bottle tray. 93/2790
Batch number. 272
Ladies. 17
Gents. 0
Per person. 1303
Ajit Patil
```

Also accepted as the first line: `लागवड`, `Lagad`.

---

## 3. Receive — Marathi

Receives one open lab line. The size and the bottle count must match that line. `93/2790` means the lab line has 2790 bottles of R1.

```
प्राथमिक रिसीव
प्रायमरी 7 मध्ये
बॅच नंबर. 272
आर 1
बॉटल ट्रे. 93/2790
अजित पाटील
```

Several sizes. Each size is followed by its own bottles. `40/1200` is 1200 bottles. `53/1590` is 1590 bottles.

```
प्राथमिक रिसीव
प्रायमरी 7 मध्ये
बॅच नंबर. 272
आर 1
बॉटल ट्रे. 40/1200
आर 2
बॉटल ट्रे. 53/1590
अजित पाटील
```

Also accepted as the first line: `प्राथमिक रिसिव्ह`.

---

## 4. Receive — English

```
Primary receive
Primary 7
Batch number. 272
R1
Bottle tray. 93/2790
Ajit Patil
```

Several sizes:

```
Primary receive
In primary 7
Batch no. 272
R1
Bottle tray. 40/1200
R2
Bottle tray. 53/1590
Ajit Patil
```

---

## 5. Dispatch — Marathi

Sends plants to secondary, from the oldest sow of that size that still has enough left. R1 + R2 + R3 must equal `ऐकुण रोप`. No bottle line.

```
प्राथमिक डिस्पॅच
प्रायमरी 7 मध्ये
ऐकुण रोप. 22,152
आर 1. 4160
आर 2. 7280
आर 3. 10712
बॅच नंबर. 272
अजित पाटील
```

One size only:

```
प्राथमिक डिस्पॅच
प्रायमरी 7 मध्ये
ऐकुण रोप. 4160
आर 1. 4160
बॅच नंबर. 272
अजित पाटील
```

Also accepted as the first line: `प्राथमिक पाठव`.

---

## 6. Dispatch — English

```
Primary dispatch
Primary 7
Total plants. 22152
R1. 4160
R2. 7280
R3. 10712
Batch number. 272
Ajit Patil
```

One size only:

```
Primary send
In primary 7
Total. 4160
R1. 4160
Batch no. 272
Ajit Patil
```

---

## 7. Reply to edit

Quote the original slip, the bot reply, or any later correction, and send the **full slip again**. That replaces the saved numbers. It does not add a second entry. The reply can switch language.

Example: the lagwad above was saved, then someone quotes it and sends:

```
माय अचीवमेंट
प्रायमरी 7 मध्ये
ऐकुण रोप. 20,000
आर 1. 4000
आर 2. 6000
आर 3. 10000
बॉटल ट्रे. 80/2400
बॅच नंबर. 272
लेडीज. 16
पुरुष. 0
अजित पाटील
```

A short reply such as only `R1. 4000` is not an edit. The bot says `पूर्ण संदेश पुन्हा पाठवा`.

The old numbers stay when:

| Slip | Blocked when | Reply |
|---|---|---|
| Receive | Those bottles are already sown | `आधीच लागवड झाली` |
| Lagwad | Any of those plants are already dispatched | `आधीच डिस्पॅच झाली` |
| Dispatch | Secondary has already taken that outward | `सेकंडरीने घेतले` |

---

## Words the bot accepts

| Kind | First line |
|---|---|
| Lagwad | `माय अचीवमेंट`, `माय अचीवमेट`, `Lagwad`, `Lagad`, `लागवड` |
| Receive | `प्राथमिक रिसीव`, `प्राथमिक रिसिव्ह`, `Primary receive` |
| Dispatch | `प्राथमिक डिस्पॅच`, `प्राथमिक पाठव`, `Primary dispatch`, `Primary send` |

| Field | Marathi or English |
|---|---|
| Shed | `प्रायमरी 7 मध्ये`, `Primary 7`, `In primary 7`, `प्रायमरी7` |
| Date | `दिनांक. 16/12/26`, `Date. 16-12-2026` |
| Total plants | `ऐकुण रोप`, `एकूण रोप`, `Total plants`, `Total` |
| Size | `आर 1`, `आर1`, `R1`, `R 1` (same for 2 and 3) |
| Bottles | `बॉटल ट्रे`, `बोटल टै`, `Bottle tray`, `Bottles` |
| Batch | `बॅच नंबर`, `बॅचनंबर`, `Batch number`, `Batch no`, `Batch` |
| Ladies | `लेडीज`, `Ladies` (optional) |
| Gents | `पुरुष`, `Gents`, `Men` (optional) |
| Per person | `प्रति व्यक्ती`, `Per person`, `Prati vyakti`, `Prati vyakti rope` (optional; ERP calculates it) |

Each size becomes one row on WhatsApp activity (`Primary receive`, `Primary lagwad`, `Primary dispatch`). A quote-reply updates those rows and adds an Edit row. The label looks like `Primary 7 · 272 · R1 · अजित पाटील`.
