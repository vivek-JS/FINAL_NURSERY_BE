/**
 * Read a WhatsApp order (Marathi or English) and match it to English master names.
 * Location rows, plants, and people are passed in — this file does not call the network.
 */

const CONS = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "f",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  ळ: "l",
  क्ष: "ksh",
  ज्ञ: "dny",
}

const MATRA = {
  "ा": "a",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
}

const VOWEL = {
  अ: "a",
  आ: "a",
  इ: "i",
  ई: "i",
  उ: "u",
  ऊ: "u",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऋ: "ri",
}

const STOP = new Set([
  "रोप",
  "ला",
  "पाठवणे",
  "साहेब",
  "ऑर्डर",
  "order",
  "plant",
  "plants",
  "तारीख",
  "दिनांक",
  "पोच",
  "डिलिव्हरी",
  "delivery",
  "dispatch",
  "dispach",
])

export function transliterateDevanagari(input) {
  const s = String(input || "")
  let out = ""
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    const next = s[i + 1]
    if (ch === "्") continue
    if (VOWEL[ch]) {
      out += VOWEL[ch]
      continue
    }
    if (CONS[ch]) {
      out += CONS[ch]
      if (next === "्") {
        i += 1
        continue
      }
      if (MATRA[next]) {
        out += MATRA[next]
        i += 1
        continue
      }
      if (next === "ं" || next === "ँ") {
        out += "n"
        i += 1
        continue
      }
      const boundary = !next || /[-\s,.()/\u2013]+/.test(next) || VOWEL[next]
      if (!boundary) out += "a"
      continue
    }
    if (MATRA[ch]) {
      out += MATRA[ch]
      continue
    }
    if (ch === "ं" || ch === "ँ") {
      out += "n"
      continue
    }
    if (ch === "ः") {
      out += "h"
      continue
    }
    out += ch
  }
  return out
}

/** Compare spellings: थ/th, व/w, ल/r, and the extra schwa in Devanagari. */
export function looseKey(value) {
  let x = String(value || "").toLowerCase()
  x = transliterateDevanagari(x)
  x = x.replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u")
  x = x.replace(/chh/g, "ch").replace(/ksh/g, "k")
  x = x.replace(/kh/g, "k").replace(/gh/g, "g").replace(/th/g, "t")
  x = x.replace(/dh/g, "d").replace(/bh/g, "b").replace(/ph/g, "f").replace(/sh/g, "s")
  x = x.replace(/w/g, "v").replace(/l/g, "r")
  x = x.replace(/[^a-z0-9]/g, "")
  let prev = ""
  while (x !== prev) {
    prev = x
    x = x.replace(/([bcdfghjklmnpqrstvz])a(?=[bcdfghjklmnpqrstvz])/g, "$1")
  }
  return x
}

export function similarity(a, b) {
  const ka = looseKey(a)
  const kb = looseKey(b)
  if (!ka || !kb) return 0
  if (ka === kb) return 1
  if (ka.length >= 4 && (kb.includes(ka) || ka.includes(kb))) return 0.92
  const dist = levenshtein(ka, kb)
  return 1 - dist / Math.max(ka.length, kb.length)
}

function levenshtein(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i])
  for (let j = 1; j <= b.length; j++) rows[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost)
    }
  }
  return rows[a.length][b.length]
}

function latinPlaceToken(raw) {
  const source = String(raw || "").trim()
  const kh = /खुर्द|खु\.?(?=\s|$)|khurd/i.test(source)
  const bk = /बुद्रुक|बुद्रूक|budruk/i.test(source)
  const core = source
    .replace(/खुर्द|खु\.?(?=\s|$)|बुद्रुक|बुद्रूक/gi, " ")
    .replace(/\b(khurd|budruk|kh|bk)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
  let latin = transliterateDevanagari(core).toLowerCase()
  latin = latin.replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim()
  latin = latin.replace(/gava?$/, "gaon")
  if (!latin) return ""
  const words = latin.split(" ").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1))
  if (kh) words.push("Kh")
  if (bk) words.push("Bk")
  return words.join(" ")
}

function sizeSuffix(name) {
  if (/खुर्द|\bkh\b|khurd/i.test(name)) return "kh"
  if (/बुद्रुक|\bbk\b|budruk/i.test(name)) return "bk"
  return ""
}

/** A handful of spellings the location search can match as a substring. */
export function placeSearchQueries(raw) {
  const base = latinPlaceToken(raw).toLowerCase().replace(/\b(kh|bk)\b/g, "").trim()
  if (!base || base.length < 3) return []
  const seeds = [base, base.replace(/v/g, "w"), base.replace(/w/g, "v")]
  const extra = []
  seeds.forEach((seed) => {
    extra.push(seed)
    if (seed.includes("l")) extra.push(seed.replace("l", "r"))
  })
  const grown = new Set()
  extra.forEach((seed) => {
    grown.add(seed)
    for (let i = 0; i < seed.length; i++) {
      if (seed[i] !== "a") continue
      grown.add(seed.slice(0, i) + seed.slice(i + 1))
    }
  })
  return [...grown]
    .map((q) => q.replace(/\s+/g, " ").trim())
    .filter((q) => q.length >= 4)
    .filter((q, i, arr) => arr.indexOf(q) === i)
    .slice(0, 12)
}

function clean(text) {
  const asciiDigits = String(text || "").replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d)))
  return asciiDigits.replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").trim()
}

/** Labeled lines from the नवीन ऑर्डर WhatsApp template. Empty labels are ignored. */
function readLabeledFields(text) {
  const rules = [
    ["quantity", /^(?:रोप\s*संख्या|संख्या|qty|quantity)\s*[-:–.]+\s*(.*)$/i],
    ["variety", /^(?:रोप\s*\/\s*variety|plant\s*\/\s*variety|variety|वाण)\s*[-:–.]+\s*(.*)$/i],
    ["variety", /^रोप\s*[-:–.]+\s*(.*)$/i],
    ["phone", /^(?:नंबर|नं\.?|मोबाईल|मोबाइल|mobile|phone|mo\.{0,3})\s*[-:–.]+\s*(.*)$/i],
    ["name", /^(?:शेतकऱ्याचे\s*नाव|नाव|name)\s*[-:–.]+\s*(.*)$/i],
    ["village", /^(?:गाव|village)\s*[-:–.]+\s*(.*)$/i],
    ["media", /^(?:मीडिया|मिडिया|media|cavity|ट्रे|tray)\s*[-:–.]+\s*(.*)$/i],
    ["rate", /^(?:भाव|rate|दर)\s*[-:–.]+\s*(.*)$/i],
    ["date", /^(?:डिलिव्हरी(?:\s*डेट)?|delivery(?:\s*date)?|पोच(?:\s*दिनांक)?|dispatch|dispach)\s*[-:–.]+\s*(.*)$/i],
    ["advance", /^.*(?:advance|adv\.?|डव्हान्स|ड्वान्स).*?\s*[-:–.]+\s*(.*)$/i],
  ]
  const out = {}
  for (const line of text.split(/\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    for (const [field, re] of rules) {
      if (out[field]) continue
      const match = trimmed.match(re)
      if (!match) continue
      const value = match[1].replace(/[.\s]+$/g, "").trim()
      if (value) out[field] = value
      break
    }
  }
  return out
}

function digitsPhone(value) {
  const last = String(value || "").replace(/\D/g, "").slice(-10)
  return /^[6-9]\d{9}$/.test(last) ? last : ""
}

function paymentModeFrom(text) {
  const s = String(text || "")
  if (/upi|यूपीआय|gpay|phonepe|फोनपे/i.test(s)) return "UPI"
  if (/neft|rtgs|नेफ्ट/i.test(s)) return "NEFT/RTGS"
  if (/cheque|check|चेक/i.test(s)) return "Cheque"
  if (/\bcash\b|कॅश|कैश|रोख/i.test(s)) return "Cash"
  return ""
}

function cavityCountFrom(media) {
  const match = String(media || "").match(/\d{1,3}/)
  if (!match) return ""
  const count = Number(match[0])
  if (count < 1 || count > 300) return ""
  return String(count)
}

function extractPhone(text) {
  const labeled = text.match(
    /(?:मोबाईल|मोबाइल|mobile|mo\.{0,3}|नंबर|नं\.?)\s*[-:–.]*\s*(\+?\d[\d\s]{8,14})/i
  )
  const fromLabel = labeled ? labeled[1].replace(/\D/g, "").slice(-10) : ""
  if (/^[6-9]\d{9}$/.test(fromLabel)) return fromLabel
  const compact = text.replace(/[^\d+]/g, " ")
  const found = compact.match(/(?:\+?91)?([6-9]\d{9})\b/g) || []
  if (!found.length) return ""
  const last = found[found.length - 1].replace(/\D/g, "")
  return last.slice(-10)
}

function extractAdvance(text) {
  const labeled = text.match(
    /(?:advance|adv\.?|डव्हान्स|ड्वान्स)(?:\s*(?:पेमेंट|payment|डिटेल|डिटेल्स|detail|details))?\s*[-:–.]?\s*([^\n]+)/i
  )
  if (!labeled) return { advance: "", advanceMode: "" }
  const rest = labeled[1].trim()
  const amount = (rest.match(/(\d{2,7})/) || [])[1] || ""
  return { advance: amount, advanceMode: paymentModeFrom(rest) }
}

function extractRate(text) {
  const slash = text.match(/(\d+(?:\.\d+)?)\s*\/\s*-/)
  if (slash) return slash[1]
  const rs = text.match(/\brs\.?\s*(\d+(?:\.\d+)?)/i)
  if (rs) return rs[1]
  const bhav = text.match(/(?:भाव|दर|rate)\s*[-:–.]?\s*(\d+(?:\.\d+)?)/i)
  return bhav ? bhav[1] : ""
}

function resolveYear(raw, now) {
  const yearNow = now.getFullYear()
  if (raw.length === 4) return Number(raw)
  if (raw.length === 2) return 2000 + Number(raw)
  if (raw.length === 3 && String(yearNow).startsWith(raw)) return yearNow
  return yearNow
}

function extractDate(text, now) {
  const re = /(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{2,4})/g
  const hits = []
  let m
  while ((m = re.exec(text))) {
    const day = Number(m[1])
    const month = Number(m[2])
    const year = resolveYear(m[3], now)
    if (month < 1 || month > 12 || day < 1 || day > 31) continue
    const date = new Date(year, month - 1, day)
    if (date.getMonth() !== month - 1) continue
    hits.push({ index: m.index, date })
  }
  if (!hits.length) return null
  const cue = text.search(/डिलिव्हरी|पोच|तारीख|dispatch|dispach|delivery/i)
  if (cue >= 0) {
    const after = hits.find((h) => h.index >= cue - 20)
    if (after) return after.date
  }
  return hits[hits.length - 1].date
}

function extractPerson(text) {
  const dealer = text.match(/(?:डीलर|dealer)\s*[-:–.]+\s*([^(\n]+)/i)
  if (dealer) {
    const name = dealer[1].replace(/[.\s]+$/g, "").trim()
    if (name) return { personName: name, personRole: "dealer" }
  }
  const sales = text.match(/(?:salesman|sales\s*man|seamons|seamon|seams)\b\s*([^\n]+)/i)
  if (sales) {
    const parts = sales[1].split(/\s+/)
    const name = parts.find((p) => p && !/^b-?1$/i.test(p) && !/^g-?9$/i.test(p) && !/^\d/.test(p) && p.length > 2)
    if (name) return { personName: name.replace(/[.,]/g, ""), personRole: "sales" }
  }
  return { personName: "", personRole: "" }
}

function hasG9(text) {
  return /g\s*-?\s*9/i.test(text)
}

function extractPlantTokens(text) {
  let plantHint = ""
  if (/watermelon|water\s*melon|टरबूज|tarbuj/i.test(text)) plantHint = "watermelon"
  else if (/papaya|पपई|papai/i.test(text)) plantHint = "papaya"
  else if (/banana|केळी|केळ|keli/i.test(text) || hasG9(text)) plantHint = "banana"

  let subtypeHint = ""
  if (hasG9(text)) subtypeHint = "G-9"
  else if (/\bb\s*-?\s*1\b/i.test(text)) subtypeHint = "B1"

  return { plantHint, subtypeHint }
}

function extractQuantity(text, phone) {
  const patterns = [
    /(?:रोप\s*संख्या|संख्या)\s*[-:–.]?\s*(\d{2,6})/i,
    /g\s*-?\s*9(?:\s*\.?\s*plants?)?\s*[.-]+\s*(\d{2,6})/i,
    /(\d{2,6})\s*(?:plants?|रोप|केळी)/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (!m) continue
    if (m[1] === phone) continue
    if (m[1].length === 10) continue
    return m[1]
  }
  return ""
}

function extractPlaces(text) {
  const withoutDealer = text.replace(/(?:डीलर|dealer)\s*[-:–.]+\s*[^(\n]*(\([^)]*\))?/gi, " ")
  let villageRaw = ""
  let talukaRaw = ""
  let districtRaw = ""

  const post = withoutDealer.match(/(?:मु\.?\s*पोस्ट|post)\s*[-:–.]+\s*([^,\n]+)/i)
  if (post) villageRaw = post[1].trim()

  const gaon = withoutDealer.match(/(?:^|[\s\n])(?:गाव|village)\s*[-:–.]?\s*([^\s,]+)/i)
  if (gaon) villageRaw = gaon[1].trim()

  const lead = withoutDealer.match(/^\s*([^\s,]{2,})\s+(?:ता|ta|तालुका|जि|जिल्हा)\b/i)
  if (lead && !villageRaw) villageRaw = lead[1].trim()

  if (!villageRaw && !/\n/.test(withoutDealer)) {
    const beforeAdmin = withoutDealer.split(
      /\s*(?:,\s*)?(?:तालुका|(?:^|\s)ता(?=\s)|(?:^|\s)ta\b|जिल्हा|(?:^|\s)जि(?=\s)|district|dist\.?)\b/i
    )[0]
    const token = beforeAdmin.replace(/[.,]/g, " ").replace(/\s+/g, " ").trim()
    if (token && token.length <= 40 && !/^\d/.test(token) && !isPlantWord(token)) {
      villageRaw = token
    }
  }

  const commaTa = withoutDealer.match(/([^\n,]{2,80}?)\s*,\s*(?:ta|तालुका|ता)\b/i)
  if (commaTa && !villageRaw) villageRaw = commaTa[1].trim()

  const taluka = withoutDealer.match(/(?:तालुका|(?:^|[\s,])ता(?=\s)|(?:^|[\s,])ta\b)\s*[-:–.]?\s*([^\s,.\n]+)/i)
  if (taluka) talukaRaw = taluka[1].trim()

  const district = withoutDealer.match(/(?:जिल्हा|(?:^|[\s,])जि(?=\s)|district|dist\.?)\s*[-:–.]?\s*([^\s,.\n]+)/i)
  if (district) districtRaw = district[1].trim()

  if (!villageRaw || !talukaRaw) {
    const sentence = parseLoosePlaceLine(withoutDealer)
    if (!villageRaw && sentence.villageRaw) villageRaw = sentence.villageRaw
    if (!talukaRaw && sentence.talukaRaw) talukaRaw = sentence.talukaRaw
    if (!villageRaw && sentence.onlyVillage) villageRaw = sentence.onlyVillage
  }

  return {
    villageRaw,
    talukaRaw,
    districtRaw,
    villageQuery: latinPlaceToken(villageRaw),
    talukaQuery: latinPlaceToken(talukaRaw),
    districtQuery: latinPlaceToken(districtRaw),
  }
}

function isPlantWord(token) {
  return /^(watermelon|banana|papaya|keli|केळी|केळ|टरबूज|पपई)$/i.test(token)
}

function parseLoosePlaceLine(text) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean)
  let onlyVillage = ""
  for (const line of lines) {
    if (isPlantWord(line)) continue
    if (/^(g\s*-?\s*9|b\s*-?\s*1)/i.test(line)) continue
    if (/^\d/.test(line)) continue
    if (line.split(/\s+/).length === 1 && /^[A-Za-z][A-Za-z.-]{2,}$/.test(line)) {
      onlyVillage = line
    }
  }

  for (const line of lines) {
    if (!/गाव|केळी|\d/.test(line)) continue
    const tokens = line
      .replace(/[.,]/g, " ")
      .split(/\s+/)
      .filter((t) => t && !STOP.has(t.toLowerCase()) && !STOP.has(t) && !/^\d+$/.test(t) && !isPlantWord(t))
    const gaonAt = tokens.findIndex((t) => /गाव$/.test(t))
    if (gaonAt >= 0 && tokens[gaonAt + 1]) {
      return { talukaRaw: tokens[gaonAt], villageRaw: tokens[gaonAt + 1], onlyVillage: "" }
    }
  }
  return { villageRaw: "", talukaRaw: "", onlyVillage }
}

function extractName(text) {
  const labeled = text.match(/(?:शेतकऱ्याचे\s*नाव|नाव|name)\s*[-:–.]+\s*([^\n.]+)/i)
  if (labeled) return labeled[1].replace(/[.\s]+$/g, "").trim()

  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean)
  for (const line of lines) {
    const bare = line.replace(/[.]/g, "").trim()
    const words = bare.split(/\s+/).filter(Boolean)
    if (words.length < 2 || words.length > 5) continue
    if (words.some((w) => /\d/.test(w) || isPlantWord(w) || STOP.has(w))) continue
    if (/(तालुका|जिल्हा|मोबाईल|डीलर|गाव|ता\b|जि\b|ta\b|village)/i.test(bare)) continue
    if (/^[\p{L}\s.'-]+$/u.test(bare)) return bare
  }

  const flat = text.replace(/[.,]/g, " ")
  const tokens = flat.split(/\s+/).filter(Boolean)
  const gaonAt = tokens.findIndex((t) => /गाव$/.test(t))
  if (gaonAt >= 0) {
    const nameTokens = []
    for (let i = gaonAt + 2; i < tokens.length; i++) {
      const t = tokens[i]
      if (STOP.has(t) || /^\d+$/.test(t) || /तारीख|दिनांक/.test(t)) break
      if (isPlantWord(t)) continue
      nameTokens.push(t)
    }
    if (nameTokens.length) return nameTokens.join(" ")
  }
  return ""
}

export function parseWhatsAppOrder(raw, { now = new Date() } = {}) {
  const text = clean(raw)
  const labeled = readLabeledFields(text)
  const phone = digitsPhone(labeled.phone) || extractPhone(text)
  const person = extractPerson(text)
  const fromVariety = labeled.variety ? extractPlantTokens(labeled.variety) : { plantHint: "", subtypeHint: "" }
  const plant =
    fromVariety.plantHint || fromVariety.subtypeHint ? fromVariety : extractPlantTokens(text)
  const advance = labeled.advance
    ? { advance: (labeled.advance.match(/(\d{2,7})/) || [])[1] || "", advanceMode: paymentModeFrom(labeled.advance) }
    : extractAdvance(text)
  const labeledQty = (labeled.quantity || "").match(/(\d{1,6})/)
  const rateFromLabel = (labeled.rate || "").match(/(\d+(?:\.\d+)?)/)
  return {
    phone,
    name: labeled.name || extractName(text),
    ...extractPlaces(labeled.village || text),
    ...plant,
    varietyRaw: labeled.variety || "",
    quantity: labeledQty ? labeledQty[1] : extractQuantity(text, phone),
    rate: rateFromLabel ? rateFromLabel[1] : extractRate(text),
    advance: advance.advance,
    advanceMode: advance.advanceMode,
    media: labeled.media || "",
    cavityCount: cavityCountFrom(labeled.media),
    deliveryDate: extractDate(labeled.date || text, now),
    ...person,
  }
}

function rowTaluka(row) {
  if (!row) return ""
  if (typeof row.taluka === "string") return row.taluka
  return row.taluka?.name || ""
}

function rowDistrict(row) {
  if (!row) return ""
  if (typeof row.district === "string") return row.district
  return row.district?.name || ""
}

function rowState(row) {
  if (!row) return ""
  if (typeof row.state === "string") return row.state
  return row.state?.name || "Maharashtra"
}

function scorePlace(query, name) {
  if (!query || !name) return 0
  let score = similarity(query, name)
  const want = sizeSuffix(query)
  const got = sizeSuffix(name)
  if (want && got === want) score += 0.12
  if (want && got && got !== want) score -= 0.25
  return score
}

function bestRows(query, rows, type) {
  return rows
    .filter((row) => !type || row.type === type)
    .map((row) => ({ row, score: scorePlace(query, row.name) }))
    .filter((item) => item.score >= 0.72)
    .sort((a, b) => b.score - a.score)
}

function isClearWinner(ranked) {
  if (!ranked.length) return false
  if (ranked.length === 1) return true
  return ranked[0].score >= 0.8 && ranked[0].score - ranked[1].score >= 0.08
}

/**
 * Pick a village from location-search rows. Asks when two names are equally close.
 * rows: { type, name, taluka, district, state }
 */
export function resolvePlaces(parsed, rows) {
  const list = Array.isArray(rows) ? rows : []
  const districtRanked = bestRows(parsed.districtQuery, list, "district")
  const talukaRanked = bestRows(parsed.talukaQuery, list, "taluka")
  const talukaName = isClearWinner(talukaRanked) ? talukaRanked[0].row.name : parsed.talukaQuery || ""
  const districtName = isClearWinner(districtRanked)
    ? districtRanked[0].row.name
    : (talukaRanked[0] && rowDistrict(talukaRanked[0].row)) || parsed.districtQuery || ""

  let villageRanked = bestRows(parsed.villageQuery, list, "village")
  if (talukaName) {
    const inTaluka = villageRanked.filter((item) => similarity(talukaName, rowTaluka(item.row)) >= 0.8)
    if (inTaluka.length) villageRanked = inTaluka
  } else if (districtName) {
    const inDistrict = villageRanked.filter((item) => similarity(districtName, rowDistrict(item.row)) >= 0.8)
    if (inDistrict.length) villageRanked = inDistrict
  }

  const picked = isClearWinner(villageRanked) ? villageRanked[0].row : null
  const choices = picked ? [] : villageRanked.slice(0, 5).map((item) => item.row)
  const source = picked || villageRanked[0]?.row
  return {
    village: picked,
    villageChoices: choices,
    needsVillageChoice: !picked && choices.length > 1,
    taluka: (picked && rowTaluka(picked)) || talukaName || "",
    district: (picked && rowDistrict(picked)) || districtName || "",
    state: (source && rowState(source)) || "Maharashtra",
    fallbackVillage: parsed.villageQuery || "",
  }
}

function normSubtype(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "")
}

function plantMatchesHint(name, hint) {
  const n = String(name || "").toLowerCase()
  if (hint === "banana") return /banana|keli|केळ/.test(n)
  if (hint === "watermelon") return /watermelon|water melon|tarbuj|टरबूज/.test(n)
  if (hint === "papaya") return /papaya|papai|पपई/.test(n)
  return false
}

/**
 * plants: [{ id, name, subtypes: [{ id, name }] }]
 */
export function matchPlant(parsed, plants) {
  const list = Array.isArray(plants) ? plants : []
  const hint = parsed.subtypeHint ? normSubtype(parsed.subtypeHint) : ""
  const hinted = list.filter((plant) => plantMatchesHint(plant.name, parsed.plantHint))

  const withSubtype = (pool) =>
    pool
      .map((plant) => {
        const subtypes = (plant.subtypes || []).filter((st) => hint && normSubtype(st.name) === hint)
        return { plant, subtypes }
      })
      .filter((item) => item.subtypes.length)

  if (hint && hinted.length) {
    const hits = withSubtype(hinted)
    if (hits.length === 1 && hits[0].subtypes.length === 1) {
      return packPlant(hits[0].plant, hits[0].subtypes[0], [])
    }
    if (hits.length === 1 && hits[0].subtypes.length > 1) {
      return packPlant(hits[0].plant, null, hits[0].subtypes.map((st) => ({ plant: hits[0].plant, subtype: st })))
    }
    if (hinted.length === 1 && !hits.length) {
      return packPlant(hinted[0], null, [], `${parsed.subtypeHint} is not on ${hinted[0].name}`)
    }
  }

  if (hint && !hinted.length) {
    const hits = withSubtype(list)
    if (hits.length === 1 && hits[0].subtypes.length === 1) {
      return packPlant(hits[0].plant, hits[0].subtypes[0], [])
    }
    if (hits.length > 1) {
      const banana = hits.find((item) => plantMatchesHint(item.plant.name, "banana"))
      if (hint === "g9" && banana && banana.subtypes.length === 1) {
        return packPlant(banana.plant, banana.subtypes[0], [])
      }
      return packPlant(null, null, hits.map((item) => ({ plant: item.plant, subtype: item.subtypes[0] })))
    }
  }

  if (hinted.length === 1) {
    const mentioned = subtypeMentioned(parsed.varietyRaw, hinted[0])
    if (mentioned.length === 1) return packPlant(hinted[0], mentioned[0], [])
    return packPlant(hinted[0], null, [])
  }
  if (hinted.length > 1) {
    return packPlant(null, null, hinted.map((plant) => ({ plant, subtype: null })))
  }

  const fromVariety = varietyCatalogHits(parsed.varietyRaw, list)
  if (fromVariety.length === 1) return packPlant(fromVariety[0].plant, fromVariety[0].subtype, [])
  if (fromVariety.length > 1) {
    return packPlant(null, null, fromVariety.map((hit) => ({ plant: hit.plant, subtype: hit.subtype })))
  }
  return packPlant(null, null, [])
}

function subtypeMentioned(text, plant) {
  const key = looseKey(text)
  if (!key) return []
  return (plant?.subtypes || []).filter((subtype) => {
    const name = looseKey(subtype.name)
    return name.length >= 2 && key.includes(name)
  })
}

function varietyCatalogHits(text, plants) {
  const key = looseKey(text)
  if (!key) return []
  const hits = []
  plants.forEach((plant) => {
    subtypeMentioned(text, plant).forEach((subtype) => hits.push({ plant, subtype }))
  })
  return hits
}

function packPlant(plant, subtype, choices, note = "") {
  return {
    plantId: plant?.id || "",
    plantName: plant?.name || "",
    subtypeId: subtype?.id || "",
    subtypeName: subtype?.name || "",
    choices,
    needsChoice: choices.length > 1,
    note,
  }
}

function scorePerson(query, name) {
  const qTokens = String(query || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  const nTokens = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!qTokens.length || !nTokens.length) return 0
  const first = similarity(qTokens[0], nTokens[0])
  if (qTokens.length === 1) return first
  const last = similarity(qTokens[qTokens.length - 1], nTokens[nTokens.length - 1])
  return first * 0.45 + last * 0.55
}

/**
 * dealers and sales: [{ id, name }]
 */
export function matchPerson(parsed, dealers, sales) {
  const query = parsed.personName || ""
  if (!query) return { id: "", name: "", role: "", choices: [], needsChoice: false }
  const pool =
    parsed.personRole === "dealer"
      ? tag(dealers, "dealer")
      : parsed.personRole === "sales"
        ? tag(sales, "sales")
        : [...tag(dealers, "dealer"), ...tag(sales, "sales")]
  const ranked = pool
    .map((person) => ({ ...person, score: scorePerson(query, person.name) }))
    .filter((person) => person.score >= 0.7)
    .sort((a, b) => b.score - a.score)
  if (!ranked.length) return { id: "", name: "", role: parsed.personRole, choices: [], needsChoice: false }
  const clear = ranked.length === 1 || ranked[0].score - ranked[1].score >= 0.08
  if (clear && ranked[0].score >= 0.82) {
    return { id: ranked[0].id, name: ranked[0].name, role: ranked[0].role, choices: [], needsChoice: false }
  }
  return {
    id: "",
    name: "",
    role: parsed.personRole,
    choices: ranked.slice(0, 4),
    needsChoice: true,
  }
}

function tag(list, role) {
  return (Array.isArray(list) ? list : [])
    .filter((person) => person && (person.name || person.label))
    .map((person) => ({
      id: String(person.id || person.value || ""),
      name: person.name || person.label || "",
      role,
    }))
}

/** Booking / Mission group subjects (exclude Hardening / Sowing ops). */
export function isBookingOrderGroupSubject(subject = "") {
  const s = String(subject || "").trim()
  if (!s) return false
  if (/hardening|sowing/i.test(s) && !/booking/i.test(s)) return false
  if (/mission\s*100\s*%?\s*booking/i.test(s)) return true
  return /\bbookings?\b/i.test(s)
}

const OPS_NOISE =
  /^(?:gh\b|load\b|return\b|stock\b|wm\b|कomb|lagwad|लागवड|रोपे\s*रिटर्न|गाडी)/i

/**
 * ERP / bot slips that get shared into booking groups — never treat as a new booking.
 * (Confirmations, load slips, admin alerts, automated digests.)
 */
export function isSystemGeneratedWhatsAppMessage(raw = "") {
  const text = String(raw || "").trim()
  if (!text) return false
  if (
    /(?:New Order Placed|ऑर्डर बुकिंग कन्फर्म|पेमेंट स्वीकारले\s*[—\-]? ?ऑर्डर|ऑर्डर डिस्पॅच झाली|ERP WhatsApp test|_Automated engine|Automated engine scan|गाडी\s*भरा|गाडी\s*भरली|Ready Plants|farm[- ]?ready|Big order|मोठी ऑर्डर)/i.test(
      text
    )
  ) {
    return true
  }
  // Confirmation / receipt style: order id line + plants/amount block
  if (
    /(?:Order No|ऑर्डर\s*क्र\.?|ऑर्डर\s*आयडी|Order ID)\s*[:：]/i.test(text) &&
    /(?:Plants|रोपे|एकूण रोपे|Amount|एकूण रक्कम|दर|Rate)\s*[:：]/i.test(text)
  ) {
    return true
  }
  if (/^\*?✅\*?\s*पेमेंट/i.test(text) || /^\*?🌱\*?\s*ऑर्डर/i.test(text) || /^🟢\s*\*?New Order/i.test(text)) {
    return true
  }
  return false
}

/**
 * Status / gossip lines that mention "booking" but are not a placeable order
 * (procedure updates, "payment done at rate", no farmer mobile / plant qty).
 */
export function isBookingChatterNotOrder(raw = "") {
  const text = String(raw || "").trim()
  if (!text) return false
  const parsed = parseWhatsAppOrder(text)
  const hasCore =
    Boolean(parsed.phone) ||
    (Boolean(parsed.quantity) && Boolean(parsed.plantHint || parsed.subtypeHint || parsed.varietyRaw)) ||
    (Boolean(parsed.quantity) && Boolean(parsed.name))
  if (hasCore) return false
  // Payment / rate-only notes without a plant order block
  if (
    /(?:पूर्ण\s*पेमेंट|पेमेंट\s*जमा|जमा\s*\*?NIL\*?|प्रमाणे\s*पूर्ण)/i.test(text) &&
    !parsed.quantity &&
    !parsed.phone
  ) {
    return true
  }
  // Procedural chatter
  if (
    /(?:प्रोसिजर|procedure|शक्यता|माहिती\s*मिळाली|चालू\s*झाली\s*नाही|विदाउट\s*ट्रान्सपोर्ट|without\s*transport)/i.test(
      text
    ) &&
    !parsed.phone &&
    !parsed.quantity
  ) {
    return true
  }
  return false
}

/** True when a brand-new pending row is worth creating (paste-quality booking). */
export function isPlaceableBookingDraft(parsed) {
  if (!parsed) return false
  const phone = String(parsed.phone || "").replace(/\D/g, "").slice(-10)
  const qty = Number(parsed.quantity) || 0
  const plant = parsed.plantHint || parsed.subtypeHint || parsed.varietyRaw
  if (phone.length === 10 && qty > 0) return true
  if (qty > 0 && plant && (parsed.name || parsed.villageRaw)) return true
  if (orderParseConfidence(parsed) === "high") return true
  return false
}

/** True when text looks like a farmer booking order (or a short follow-up). */
export function looksLikeBookingOrderMessage(raw, { hasOpenThread = false, isReply = false } = {}) {
  const text = String(raw || "").trim()
  if (!text) return false
  if (isSystemGeneratedWhatsAppMessage(text)) return false
  if (OPS_NOISE.test(text)) return false
  if (isBookingChatterNotOrder(text) && !hasOpenThread && !isReply) return false
  if (/^n$/i.test(text) && (hasOpenThread || isReply)) return true
  if (hasOpenThread || isReply) {
    if (
      /(?:भाव|rate|दर|advance|adv\.?|डव्हान्स|ड्वान्स|upi|cash|neft|cheque|कॅश|qty|संख्या|रोप|plants?|मीडिया|media|cavity|ट्र[ेे]|tray|\d{1,2}\s*[./-]\s*\d{1,2})/i.test(
        text
      )
    ) {
      return true
    }
    if (/^\d{2,6}$/.test(text.replace(/\s/g, ""))) return true
  }
  const labeled = /(?:नाव|name|नंबर|मोबाईल|mobile|गाव|village|रोप|variety|भाव|rate|डिलिव्हरी|delivery|संख्या|qty)\s*[-:–.]/i.test(
    text
  )
  const parsed = parseWhatsAppOrder(text)
  if (labeled) {
    // Labeled paste (WhatsApp copy format) — still need something placeable.
    return isPlaceableBookingDraft(parsed) || Boolean(parsed.phone) || Boolean(parsed.quantity)
  }
  const scoreBits = [parsed.phone, parsed.quantity, parsed.plantHint || parsed.subtypeHint || parsed.varietyRaw].filter(
    Boolean
  )
  if (scoreBits.length >= 2) return true
  if (parsed.quantity && (parsed.name || parsed.villageRaw) && (parsed.plantHint || parsed.subtypeHint || parsed.varietyRaw || parsed.phone)) {
    return true
  }
  // Standalone: require paste-quality core fields (same bar as WhatsApp Order Paste).
  if (!hasOpenThread && !isReply) return isPlaceableBookingDraft(parsed)
  return false
}

export function orderParseConfidence(parsed) {
  if (!parsed) return "low"
  let score = 0
  if (parsed.phone) score += 2
  if (parsed.quantity) score += 2
  if (parsed.plantHint || parsed.subtypeHint || parsed.varietyRaw) score += 2
  if (parsed.name) score += 1
  if (parsed.deliveryDate) score += 1
  if (parsed.rate) score += 1
  if (parsed.villageRaw) score += 1
  if (score >= 6) return "high"
  if (score >= 3) return "medium"
  return "low"
}

/** Merge a follow-up line into an existing parsed draft. Bare `n` = skip/no change. */
export function mergeOrderFollowUp(baseParsed, followUpRaw) {
  const text = String(followUpRaw || "").trim()
  const base = { ...(baseParsed || {}) }
  if (!text || /^n$/i.test(text)) return base
  const next = parseWhatsAppOrder(text)
  const fields = [
    "phone",
    "name",
    "villageRaw",
    "talukaRaw",
    "districtRaw",
    "villageQuery",
    "talukaQuery",
    "districtQuery",
    "plantHint",
    "subtypeHint",
    "varietyRaw",
    "quantity",
    "rate",
    "advance",
    "advanceMode",
    "media",
    "cavityCount",
    "deliveryDate",
    "personName",
    "personRole",
  ]
  for (const key of fields) {
    const value = next[key]
    if (value == null || value === "") continue
    base[key] = value
  }
  return base
}

const OCR_MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
}

/** Google Pay and PhonePe receipts, including the Marathi names on the screenshot. */
export function isGooglePayOrPhonePe(data) {
  const blob = `${data?.app_name || ""}\n${data?.raw_text || ""}`
  return /google\s*pay|\bgpay\b|phone\s*pe|\bphonepe\b|फोन\s*पे|गूगल\s*पे/i.test(blob)
}

function paymentDateFromOcr(raw) {
  const s = String(raw || "").trim()
  if (!s) return ""
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dmy = s.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/)
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]
    const month = Number(dmy[2])
    const day = Number(dmy[1])
    if (month < 1 || month > 12 || day < 1 || day > 31) return ""
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  }
  const named = s.match(/(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})/)
  if (!named) return ""
  const month = OCR_MONTHS[named[2].slice(0, 3).toLowerCase()]
  if (!month) return ""
  return `${named[3]}-${String(month).padStart(2, "0")}-${String(named[1]).padStart(2, "0")}`
}

/**
 * Map the order-form UPI OCR payload onto the booking draft.
 * `slip` is true only for a Google Pay or PhonePe screenshot.
 */
export function paymentFieldsFromUpiOcr(data, { receiptUrl = "" } = {}) {
  const amountRaw = data?.amount != null ? String(data.amount).replace(/[^\d.]/g, "") : ""
  const amount = Number(amountRaw)
  const utr = String(data?.utr_number || "").replace(/\s/g, "").trim()
  const tid = String(data?.transaction_id || "").replace(/\s/g, "").trim()
  const payee = String(data?.name || "").trim()
  const app = String(data?.app_name || "").trim()
  return {
    slip: isGooglePayOrPhonePe(data),
    advance: Number.isFinite(amount) && amount > 0 ? String(amount) : "",
    advanceMode: "UPI",
    utrNumber: utr,
    transactionId: tid && utr && tid !== utr ? tid : utr || tid,
    receiptPayeeName: payee,
    paymentDate: paymentDateFromOcr(data?.date),
    receiptPhoto: receiptUrl ? [receiptUrl] : [],
    receiptApp: app,
  }
}

/** Keep a scanned slip on the draft. Empty OCR fields do not wipe a previous slip. */
export function mergeSlipPayment(parsed, fields) {
  const base = { ...(parsed || {}) }
  const next = fields || {}
  if (next.advance) {
    base.advance = next.advance
    base.advanceMode = "UPI"
  }
  if (next.utrNumber) base.utrNumber = next.utrNumber
  if (next.transactionId) base.transactionId = next.transactionId
  if (next.receiptPayeeName) base.receiptPayeeName = next.receiptPayeeName
  if (next.paymentDate) base.paymentDate = next.paymentDate
  if (Array.isArray(next.receiptPhoto) && next.receiptPhoto.length) base.receiptPhoto = next.receiptPhoto
  if (next.receiptApp) base.receiptApp = next.receiptApp
  return base
}

export function draftFromParsed(parsed) {
  const p = parsed || {}
  return {
    phone: p.phone || "",
    name: p.name || "",
    villageRaw: p.villageRaw || "",
    talukaRaw: p.talukaRaw || "",
    districtRaw: p.districtRaw || "",
    villageQuery: p.villageQuery || "",
    talukaQuery: p.talukaQuery || "",
    districtQuery: p.districtQuery || "",
    plantHint: p.plantHint || "",
    subtypeHint: p.subtypeHint || "",
    varietyRaw: p.varietyRaw || "",
    quantity: p.quantity || "",
    rate: p.rate || "",
    advance: p.advance || "",
    advanceMode: p.advanceMode || "",
    utrNumber: p.utrNumber || "",
    transactionId: p.transactionId || "",
    receiptPayeeName: p.receiptPayeeName || "",
    paymentDate: p.paymentDate || "",
    receiptPhoto: Array.isArray(p.receiptPhoto) ? p.receiptPhoto.filter(Boolean) : [],
    receiptApp: p.receiptApp || "",
    media: p.media || "",
    cavityCount: p.cavityCount || "",
    deliveryDate: p.deliveryDate instanceof Date ? p.deliveryDate.toISOString() : p.deliveryDate || null,
    personName: p.personName || "",
    personRole: p.personRole || "",
  }
}
