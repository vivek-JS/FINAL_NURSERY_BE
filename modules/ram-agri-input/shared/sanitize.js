/** Strip sensitive fields before API responses. */
export function sanitizeParty(doc) {
  if (!doc) return doc;
  const o = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  if (o.raiBank) {
    o.raiBank = {
      last4: o.raiBank.last4 || "",
      ifsc: o.raiBank.ifsc || "",
      verified: Boolean(o.raiBank.verified),
    };
  }
  return o;
}