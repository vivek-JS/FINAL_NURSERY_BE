const T = {
  ask_role: "हा खरेदीदार, पुरवठादार की दोन्ही?",
  ask_field: (field) => `कृपया ${field} पाठवा.`,
  pick_party: (list) => `कोणती पार्टी?\n${list}`,
  pick_item: (text, list) => `"${text}" म्हणजे कोणते?\n${list}`,
  ask_qty: (item) => `${item} किती आणि कोणते युनिट?`,
  summary: (party, lines, total) => `${party}\n${lines}\nएकूण: ₹${total}\nबरोबर आहे का?`,
  created: (docNo) => `${docNo} तयार.`,
  approval: (reason) => `ऑर्डर मंजुरीसाठी पाठवली. कारण: ${reason}`,
  short_stock: (item, qty) => `${item} फक्त ${qty} शिल्लक. काय करू?`,
  duplicate: (docNo) => `हा मेसेज आधी आला आहे (${docNo}). नवीन ऑर्डर करू का?`,
  changed: "दर किंवा स्टॉक बदलला आहे. पुन्हा तपासा.",
  cancelled: "रद्द केले.",
  expired: "जुना ड्राफ्ट संपला. पुन्हा पाठवा.",
  not_allowed: "याची परवानगी नाही.",
  balance_na: "बाकी रक्कम अजून उपलब्ध नाही.",
  media_na: "Invoice फोटो, मजकूर किंवा आवाज पाठवा. Video चालत नाही.",
  invoice_fail: "Invoice वाचता आले नाही. स्पष्ट फोटो किंवा PDF पाठवा.",
  voice_fail: "आवाज समजला नाही. Purchase order मजकुरात पाठवा.",
  party_created: (code, status) => `पार्टी नोंदली. कोड: ${code}. स्थिती: ${status}.`,
  fallback: `समजले नाही. Purchase साठी मजकूर किंवा आवाज चालेल:
PURCHASE
Merchant: <नाव>
Invoice: <नंबर>
Delivery: dd-mm-yyyy
<item> - <qty> <unit> - <rate> - <expiry> - <batch optional>
Invoice फोटो किंवा PDF पाठवा — catalog शी close match होईल.
माल आल्यावर RECEIVE / माल आला + PO किंवा invoice. नंतर होय.`,
};

export const BUTTONS_CONFIRM = ["होय", "बदल", "रद्द"];

export function reply(key, ...args) {
  const v = T[key];
  if (typeof v === "function") return v(...args);
  return v || "";
}