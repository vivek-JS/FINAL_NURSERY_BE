/** Map colloquial unit words to canonical pack name (C03). */
const UNIT_TO_PACK = new Map([
  ["bag", "BAG"],
  ["bags", "BAG"],
  ["बॅग", "BAG"],
  ["बैग", "BAG"],
  ["पोती", "BAG"],
  ["गोणी", "BAG"],
  ["pkt", "PKT"],
  ["packet", "PKT"],
  ["packets", "PKT"],
  ["प्याकेट", "PKT"],
]);

/** @param {string} raw */
export function normalizePackToken(raw) {
  const key = String(raw || "").trim().toLowerCase();
  return UNIT_TO_PACK.get(key) || String(raw || "").trim().toUpperCase();
}

/** @param {{ packs?: { name: string }[] }} item @param {string} packToken */
export function itemHasPack(item, packToken) {
  const want = normalizePackToken(packToken);
  const packs = item?.packs || [];
  return packs.some((p) => String(p.name || "").toUpperCase() === want);
}