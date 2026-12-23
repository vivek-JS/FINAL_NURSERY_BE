/** Phone digits for WhatsApp allow-lists (kept after Ram Agri load links were removed). */
export function normalizePhoneForWhitelist(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return digits || "";
}
