function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/**
 * Pandurang and GH 15 share one excess pool on the same plant.
 * A lookup for either variety returns both. Every other subtype stays alone.
 */
export function coverSubtypeIds(subtypes, orderSubtypeId) {
  const id = String(orderSubtypeId || "").trim();
  if (!id) return [];
  const rows = Array.isArray(subtypes) ? subtypes : [];
  const selected = rows.find((row) => String(row?._id) === id);
  const key = varietyKey(selected?.name);
  if (!selected || (key !== "pandurang" && key !== "gh15")) return [id];
  const pair = ["pandurang", "gh15"]
    .map((name) => rows.find((row) => varietyKey(row?.name) === name))
    .map((row) => (row?._id ? String(row._id) : ""))
    .filter(Boolean);
  const unique = [...new Set(pair)];
  if (unique.length < 2) return [id];
  return unique;
}
