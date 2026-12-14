import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  draftFromParsed,
  isBookingOrderGroupSubject,
  isSystemGeneratedWhatsAppMessage,
  looksLikeBookingOrderMessage,
  mergeOrderFollowUp,
  orderParseConfidence,
  parseWhatsAppOrder,
} from "../services/bookingWhatsappOrderParser.service.js"

describe("booking WhatsApp order parser helpers", () => {
  it("accepts Booking and Mission groups, not Hardening/Sowing", () => {
    assert.equal(isBookingOrderGroupSubject("Mission 100% Booking For season"), true)
    assert.equal(isBookingOrderGroupSubject("bookings NVC"), true)
    assert.equal(isBookingOrderGroupSubject("Booking-Shetkari Krushi Kendra Kinod"), true)
    assert.equal(isBookingOrderGroupSubject("Hardening Campus"), false)
    assert.equal(isBookingOrderGroupSubject("Sowing"), false)
  })

  it("detects labeled order messages", () => {
    const text = `नाव: Ravi Patil
नंबर: 9876543210
रोप / variety: G9
संख्या: 1000
डिलिव्हरी: 15/03/2026`
    assert.equal(looksLikeBookingOrderMessage(text), true)
    const parsed = parseWhatsAppOrder(text, { now: new Date("2026-03-01") })
    assert.equal(parsed.phone, "9876543210")
    assert.equal(parsed.quantity, "1000")
    assert.equal(orderParseConfidence(parsed), "high")
  })

  it("merges follow-up rate and treats n as no-op", () => {
    const base = parseWhatsAppOrder("Ravi Patil\n9876543210\nG9-1000")
    const withRate = mergeOrderFollowUp(base, "भाव: 12")
    assert.equal(withRate.rate, "12")
    const skipped = mergeOrderFollowUp(withRate, "n")
    assert.equal(skipped.rate, "12")
    assert.equal(skipped.quantity, withRate.quantity)
  })

  it("draftFromParsed keeps phone and qty", () => {
    const draft = draftFromParsed({ phone: "9876543210", quantity: "500", plantHint: "banana" })
    assert.equal(draft.phone, "9876543210")
    assert.equal(draft.quantity, "500")
    assert.equal(draft.plantHint, "banana")
  })

  it("ignores ERP / system-generated group messages", () => {
    const confirm = `🌱 *ऑर्डर बुकिंग कन्फर्म*

नमस्कार Ravi,
आपली रोपे बुकिंग यशस्वी झाली आहे.

🧾 *ऑर्डर क्र.:* R1234
📦 *एकूण रोपे:* 1000
💰 *दर:* ₹12`
    assert.equal(isSystemGeneratedWhatsAppMessage(confirm), true)
    assert.equal(looksLikeBookingOrderMessage(confirm), false)

    const placed = "🟢 *New Order Placed*\nOrder No: 55\nCustomer: Ravi\nPlants: 1000"
    assert.equal(isSystemGeneratedWhatsAppMessage(placed), true)
    assert.equal(looksLikeBookingOrderMessage(placed), false)

    const load = "गाडी भरा\nTID: 3695\nपन्हाळागड मधून 1000 रोपे"
    assert.equal(isSystemGeneratedWhatsAppMessage(load), true)
  })
})
