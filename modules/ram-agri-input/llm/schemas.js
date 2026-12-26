export const LLM_INTENTS = [
  "ONBOARD",
  "SELL",
  "PURCHASE",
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
      lines: lines.map((l) => ({
        name: l?.name != null ? String(l.name) : "",
        qty: l?.qty != null ? String(l.qty) : "",
        unit: l?.unit != null ? String(l.unit) : "",
      })),
      payMode: data.payMode != null ? String(data.payMode) : "",
      date: data.date != null ? String(data.date) : "",
      unclear: Array.isArray(data.unclear) ? data.unclear.map(String) : [],
    },
  };
}