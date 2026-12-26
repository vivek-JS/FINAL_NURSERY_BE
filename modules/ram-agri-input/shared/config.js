/** Ram Agri Input feature flags and limits. */
export function isRamAgriInputEnabled() {
  return String(process.env.RAM_AGRI_INPUT_ENABLED || "false").toLowerCase() === "true";
}

export function getRamAgriLlmModel() {
  return process.env.RAM_AGRI_LLM_MODEL || "claude-haiku-4-5";
}

export function getRamAgriLlmFallbackModel() {
  return process.env.RAM_AGRI_LLM_FALLBACK_MODEL || "claude-sonnet-4-5";
}

export function getRamAgriFieldEncryptionKey() {
  return String(process.env.RAM_AGRI_FIELD_ENCRYPTION_KEY || "").trim();
}

export function getRamAgriAllowedPhones() {
  return String(process.env.RAM_AGRI_INPUT_ALLOWED_PHONES || "")
    .split(/[,;\s]+/)
    .map((s) => s.replace(/\D/g, "").slice(-10))
    .filter((s) => s.length === 10);
}

export function isPhoneAllowedForRamAgri(phone10) {
  const allow = getRamAgriAllowedPhones();
  if (!allow.length) return true;
  return allow.includes(String(phone10 || "").slice(-10));
}

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const DUPLICATE_CONTENT_WINDOW_MS = 10 * 60 * 1000;
export const HIGH_CREDIT_STAFF_THRESHOLD = Number(process.env.RAM_AGRI_HIGH_CREDIT_THRESHOLD || 500000);
export const LARGE_QTY_THRESHOLD = Number(process.env.RAM_AGRI_LARGE_QTY_THRESHOLD || 1000);