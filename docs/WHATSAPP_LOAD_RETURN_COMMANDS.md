# WhatsApp Load / Return / Stock Commands

Commands the ERP WhatsApp bot understands for vehicle (dispatch) loading, returns, stock lists, and open-dispatch lists.

Dates are `DD/MM` (for example `4/12` = 4 Dec). Quantities are plant counts.

---

## 1. Load (vehicle filling)

### 1a. With TID (`D <TID>`)

1. Send `D 5087` (or `D INSTANT-5087`). The bot lists the vehicle's varieties and crates.
2. Reply with the sowing:
   - `पांडुरंग 26/11` → full remaining qty from the `26/11` sowing
   - `पांडुरंग 26/11 60` → 60 from the `26/11` sowing
   - `पांडुरंग 40 26/11 20` → 40 FIFO, then 20 from `26/11` (format varies by line)
3. The bot replies with the result and `फोटो पाठवा` (send a photo) while the vehicle is partial or fully loaded.

### 1b. Without TID (auto-match)

The bot finds the open dispatch whose remaining qty matches your total.

| Message | Meaning |
|---|---|
| `Pandurang 4/12 50` | 50 from the `4/12` sowing → matches a dispatch with 50 remaining |
| `Pandurang 4/12 50 5/12 10` | 50 from `4/12` + 10 from `5/12` → total 60 → matches a dispatch with 60 |
| `pandurang regular 123` / `pandurang reglar 123` | 123 FIFO from the Regular sowing |
| `pandurang regular rb 123` | 123 FIFO from Regular RB |
| `Papaya Pandurang Regular RB 60` | 60 from Regular RB, with plant named |
| `RB १५ नंबर 1150` / `15 नंबर 1150` | 1150 Papaya Pandurang → matches a dispatch with 1150 remaining |
| `कोंढाणा मिक्स 200` | batch + qty auto-match (shed batch) |

Rules:
- If more than one open dispatch matches, the bot lists them as `1 / 2 / …`. Reply with the number.
- **All-or-nothing:** if any date or sowing in the message is missing or short, nothing is loaded. The bot replies with `उपलब्ध सोइंग:` (available active sowings).
- Auto-match looks at open vehicles from this week's Sunday (IST), and always includes yesterday.
- Instant-pickup vehicles (`INSTANT-…`) are never auto-matched; use `D INSTANT-5127` explicitly if needed.
- Instant pickup also does **not** send admin `गाडी भरा` / `गाडी भरली` WhatsApp slips.

### 1c. GH vs RB

- Write `GH` in the message (`ghregular`, `gh regular`, `gh 06/12 60`) → only GH sowings are used.
- No `GH` → only non-GH (RB) sowings are used.

### 1d. Unlinked entries (temporary)

Start with `E` (or `ई`) to save a shed entry that is not linked to a dispatch:

```
E पुरंदर 312 111
```

Without `E`, the bot says no dispatch matched.

### 1e. Crates

```
1 19 krate + 106
```
= variety 1, 19 full crates, plus 106 loose plants.

### 1f. Photo

After a load, the bot asks for a photo (`फोटो पाठवा`). Send an image to save it on that vehicle. This also works right after `गाडी भरली` (full load).

---

## 2. Stock / active sowings

| Message | Shows |
|---|---|
| `Sowing` / `सोइंग` | all active sowings |
| `Sowing Pandurang` / `सोइंग पांडुरंग` | active sowings for that variety |
| `Sowing Regular RB` | active Regular RB sowings |
| `stock prachand` | active sowings for a variety |

---

## 3. Open dispatches for a day (`rem D`)

| Message | Shows |
|---|---|
| `rem D` | open dispatches created today (IST) |
| `rem D 7/12` | open dispatches created on 7 Dec |
| `rem D 7 december` | same |
| `7 december remaining dispatch` | same |
| `7 dec rem D` | same |

"Open" means `PENDING`, `IN_TRANSIT`, or `LOADED` with plants still left to load. Each line shows `बाकी <remaining> / <need>`.

---

## 4. Return (`वापस`)

### 4a. Full block (return group or DM)

```
RETURN
TID: 1479
विशालगड मधून 120 रोपे पपई RB15 वापस
```

- Header: `RETURN`, `वापस`, `wapas`, or `रिटर्न`.
- Line format: `<shed> मधून|मध्ये <qty> रोपे <crop> [date] [वापस]`.
- Optional date at the end: `DD/MM` or `DD/MM/YY`.

### 4b. Short command (TID on the line)

```
return 1479 प्रचंड 2000
वापस 1479 टरबुज प्रचंड 2000
```

### 4c. By DC / order number

```
R 3873 banana 32
R 3873 केळी 32
R 3873 प्रचंड 200
```

The number is looked up as an order number. The bot then uses that order's linked dispatch, so no TID is needed.

### 4d. Spoken note (रोपे रिटर्न group)

Word order can change. The challan number is not the plant count. A reason on the next line is saved with the return.

```
देवगिरी 180 केळी रोपे वापस तनय गाडी चलन नंबर -4020/4021
लहान रोपे होते म्हणून
```

```
देवगिरी रविंद्र 300 रोप केळी वापस ID no 4820 रोप जास्त मागवली होती
```

```
चलन 3978. 120 रोपे पपई तैवान विनोद नेहते
```

```
तोरणागड सागर भाऊ 200 रोपे केळी वापस id no 3949 रोपे जास्त मागवली होती
```

`चलन नंबर -4020/4021`, `चलन 3978`, `ID no 4820`, and `id no 3949` are the vehicle or order. `4020/4021` asks which challan when both still have that crop loaded. The name (`तनय`, `रविंद्र`, `विनोद`, `सागर भाऊ`) is used only when the number does not match. `वापस` can be left out when the challan and the plant count are both there.

### 4e. Driver-style (rope-return group only)

```
आनंदा राठोड 2000 रोपे टरबुज प्रचंड
```

The driver name is matched to an open vehicle. Lines containing `RB`, `CB`, `SB`, `MB`, `VS`, or `mix` are treated as loads, not returns.

### 4f. Same-batch lines

If the returned crop sits in several loaded lines from the same batch, the bot picks the largest line that covers the qty. It does not ask.

Returns above 2,000 plants also create a notice for the ERP floating popup.

---

## 5. Other

| Message | Action |
|---|---|
| `cancel D 1215` | cancel that vehicle |
| `upcoming W-46 AN 7000 12/12` | pending ready plants from nursery AN; `12/12` and `12/1/2027` are both ready dates |
| `upcoming` plus one line per variety | several upcoming entries in one message |
| `cancel upcoming 12/12` | cancel those upcoming pending entries |
| `D 1215` | show that vehicle's crates (no load) |
