export const LLM_INTENTS = [
  "ONBOARD",
  "SELL",
  "PURCHASE",
  "RECEIVE",
  "EDIT",
  "CONFIRM",
  "CANCEL",
  "QUERY",
  "OTHER",
];

/** @param {unknown} data */
export function validateLlmExtract(data) {
  if (!data || typeof data !== "object") return { ok: false, error: "invalid_json" };
  const intent = String(data.intent || "OTHER").toUpperCase();
  if (!LLM_INTENTS.includes(intent)) return { ok: false, error: "bad_intent" };
  const lines = Array.isArray(data.lines) ? data.lines : [];
  for (const ln of lines) {
    if (ln && typeof ln !== "object") return { ok: false, error: "bad_line" };
  }
  return {
    ok: true,
    value: {
      intent,
      party: data.party != null ? String(data.party) : "",
      invoiceNo: data.invoiceNo != null ? String(data.invoiceNo) : data.invoice != null ? String(data.invoice) : "",
      poNo: data.poNo != null ? String(data.poNo) : data.po != null ? String(data.po) : "",
      deliveryDate:
        data.deliveryDate != null
          ? String(data.deliveryDate)
          : data.date != null
            ? String(data.date)
            : "",
      lines: lines.map((l) => ({
        name: l?.name != null ? String(l.name) : "",
        qty: l?.qty != null ? String(l.qty) : "",
        unit: l?.unit != null ? String(l.unit) : "",
        rate: l?.rate != null ? String(l.rate) : "",
        expiry: l?.expiry != null ? String(l.expiry) : l?.expiryDate != null ? String(l.expiryDate) : "",
        batchNo:
          l?.batchNo != null
            ? String(l.batchNo)
            : l?.batch != null
              ? String(l.batch)
              : l?.lotNo != null
                ? String(l.lotNo)
                : "",
      })),
      payMode: data.payMode != null ? String(data.payMode) : "",
      date: data.date != null ? String(data.date) : "",
      unclear: Array.isArray(data.unclear) ? data.unclear.map(String) : [],
    },
  };
}
