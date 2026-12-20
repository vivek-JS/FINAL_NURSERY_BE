import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  draftFromParsed,
  isBookingOrderGroupSubject,
  isGooglePayOrPhonePe,
  mergeSlipPayment,
  paymentFieldsFromUpiOcr,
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

  it("reads a PhonePe slip into the payment fields the order form fills", () => {
    const ocr = {
      app_name: "PhonePe",
      amount: "500",
      utr_number: "123456789012",
      transaction_id: "T123",
      name: "Ram Biotech",
      date: "16 Dec 2026",
      raw_text: "Paid to Ram Biotech",
    }
    assert.equal(isGooglePayOrPhonePe(ocr), true)
    assert.equal(isGooglePayOrPhonePe({ app_name: "Paytm", raw_text: "Paytm" }), false)
    const fields = paymentFieldsFromUpiOcr(ocr, { receiptUrl: "https://example.com/slip.jpg" })
    assert.equal(fields.slip, true)
    assert.equal(fields.advance, "500")
    assert.equal(fields.advanceMode, "UPI")
    assert.equal(fields.utrNumber, "123456789012")
    assert.equal(fields.receiptPayeeName, "Ram Biotech")
    assert.equal(fields.paymentDate, "2026-12-16")
    assert.deepEqual(fields.receiptPhoto, ["https://example.com/slip.jpg"])
    const draft = draftFromParsed(mergeSlipPayment({ phone: "9876543210", quantity: "1000" }, fields))
    assert.equal(draft.phone, "9876543210")
    assert.equal(draft.advance, "500")
    assert.equal(draft.utrNumber, "123456789012")
    assert.equal(draft.receiptApp, "PhonePe")
  })

  it("keeps the typed order when the payment screenshot is on the same message", () => {
    const order = parseWhatsAppOrder("नाव: Ravi Patil\nनंबर: 9876543210\nरोप / variety: G9\nसंख्या: 1000")
    const slip = paymentFieldsFromUpiOcr(
      { app_name: "Google Pay", amount: "1500", utr_number: "998877665544", name: "Ram Biotech", date: "16/12/2026" },
      { receiptUrl: "https://example.com/gpay.jpg" }
    )
    const draft = draftFromParsed(mergeSlipPayment(order, slip))
    assert.equal(draft.phone, "9876543210")
    assert.equal(draft.quantity, "1000")
    assert.equal(draft.advance, "1500")
    assert.equal(draft.advanceMode, "UPI")
    assert.equal(draft.utrNumber, "998877665544")
    assert.equal(draft.receiptApp, "Google Pay")
  })

  it("draftFromParsed keeps phone and qty", () => {
    const draft = draftFromParsed({ phone: "9876543210", quantity: "500", plantHint: "banana" })
    assert.equal(draft.phone, "9876543210")
    assert.equal(draft.quantity, "500")
    assert.equal(draft.plantHint, "banana")
  })

  it("rejects booking chatter and payment-only notes (not pasteable orders)", () => {
    const chatter =
      "अजून जैन ची बुकिंग चालू झाली नाही पण प्रोसिजर चालू आहे विदाउट ट्रान्सपोर्ट -20/21राहण्याची शक्यता आहे असे माहिती मिळाली"
    assert.equal(looksLikeBookingOrderMessage(chatter), false)

    const payOnly = `गुलाब बाराने
इच्छापूर निमखेडी
1.90/-प्रमाणे पूर्ण पेमेंट जमा *NIL*`
    assert.equal(looksLikeBookingOrderMessage(payOnly), false)

    const real = `शेतकऱ्याचे नाव - भूषण चौधरी
मोबाईल -9921583848
G9-2500
डिलिव्हरी डेट -25/11/2026`
    assert.equal(looksLikeBookingOrderMessage(real), true)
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
