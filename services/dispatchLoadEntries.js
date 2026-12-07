function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/** Booked variety and its ready-plants partner load together. */
const VARIETY_PAIRS = [
  ["pandurang", "gh15"],
  ["taiwan", "ghtaiwan"],
];

/**
 * Pandurang/GH 15 and Taiwan/GH Taiwan load together. The selected variety stays first.
 * Every other variety stays on its own subtype.
 * @returns {string[]}
 */
export function dispatchLoadSubtypeIds(subtypes, subtypeId) {
  const id = String(subtypeId || "").trim();
  if (!id) return [];
  const rows = Array.isArray(subtypes) ? subtypes : [];
  const selected = rows.find((row) => String(row?._id) === id);
  const key = varietyKey(selected?.name);
  const names = VARIETY_PAIRS.find((pair) => pair.includes(key));
  if (!names) return [id];
  const ids = names
    .map((name) => rows.find((row) => varietyKey(row?.name) === name))
    .map((row) => (row?._id ? String(row._id) : ""))
    .filter(Boolean);
  if (ids.length < 2 || !ids.includes(id)) return [id];
  return [id, ...ids.filter((item) => item !== id)];
}

/** Label the shed app already prints on the sowing row. */
export function dispatchVarietyLabel(doc) {
  const name = String(doc?.subtypeName || "").trim();
  const key = name.toLowerCase().replace(/[\s_-]+/g, "");
  if (doc?.readyPlants === true && (key === "gh15" || key === "ghtaiwan")) return "GH ready";
  return name;
}

/** Shed name plus the variety, so the current app shows the label without a new build. */
export function shedLabelWithVariety(doc) {
  const shed = String(doc?.shedName || "").trim();
  const variety = dispatchVarietyLabel(doc);
  if (!variety || shed.toLowerCase().includes(variety.toLowerCase())) return shed;
  return [shed, variety].filter(Boolean).join(" · ");
}

/**
 * Pandurang and GH 15 share this list. Either order can send the other's sowings.
 * A ready-plants row still waiting on the truck is not loadable.
 */
export function keepDispatchLoadEntry(doc, { subtypeId, subtypes }) {
  if (!doc || doc.isIrrelevant) return false;
  if (doc.readyPlants === true && doc.readyPlantsReceived === false) return false;
  const docSubtype = String(doc.subtypeId || "");
  if (!docSubtype) return false;
  return dispatchLoadSubtypeIds(subtypes, subtypeId).includes(docSubtype);
}
