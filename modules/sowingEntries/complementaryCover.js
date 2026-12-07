function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/** Booked variety, then its ready-plants partner. */
const VARIETY_PAIRS = [
  ["pandurang", "gh15"],
  ["taiwan", "ghtaiwan"],
];

/**
 * Pandurang/GH 15 and Taiwan/GH Taiwan each share one excess pool.
 * A lookup for either name in a complete pair returns both. Every other subtype stays alone.
 */
export function coverSubtypeIds(subtypes, orderSubtypeId) {
  const id = String(orderSubtypeId || "").trim();
  if (!id) return [];
  const rows = Array.isArray(subtypes) ? subtypes : [];
  const selected = rows.find((row) => String(row?._id) === id);
  const key = varietyKey(selected?.name);
  const names = VARIETY_PAIRS.find((pair) => pair.includes(key));
  if (!selected || !names) return [id];
  const pair = names
    .map((name) => rows.find((row) => varietyKey(row?.name) === name))
    .map((row) => (row?._id ? String(row._id) : ""))
    .filter(Boolean);
  const unique = [...new Set(pair)];
  if (unique.length < 2) return [id];
  return unique;
}
