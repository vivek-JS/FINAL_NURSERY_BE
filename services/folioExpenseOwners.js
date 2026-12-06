/** Shared category list. Each person has a separate expense collection. */
export const FOLIO_OWNERS = [
  { key: "vivek", name: "Vivek", phone: "7588686453" },
  { key: "shruti", name: "Shruti", phone: "9405679107" },
];

export function folioOwnerByKey(value) {
  const key = String(value || "").trim().toLowerCase();
  return FOLIO_OWNERS.find((owner) => owner.key === key) || FOLIO_OWNERS[0];
}

export function folioOwnerByPhone(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(-10);
  if (digits.length < 10) return null;
  return FOLIO_OWNERS.find((owner) => owner.phone === digits) || null;
}
