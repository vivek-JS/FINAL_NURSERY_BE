function normalizeCategory(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, " ");
}

export function isGiftInventoryCategory(category) {
  return normalizeCategory(category) === "gift";
}
