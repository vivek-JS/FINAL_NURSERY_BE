/** Map case codes to API annex error families. */
const MAP = {
  O05: "VALIDATION",
  O12: "NOT_ALLOWED",
  S04: "NOT_ALLOWED",
  idempotency: "VALIDATION",
  auth: "NOT_ALLOWED",
  not_found: "VALIDATION",
  VERSION_CONFLICT: "VERSION_CONFLICT",
};

export function apiErrorFamily(code) {
  return MAP[code] || (String(code).startsWith("O") ? "VALIDATION" : "VALIDATION");
}