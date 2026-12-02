function varietyKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

/**
 * Pandurang and GH 15 load together. The selected variety stays first.
 * Every other variety stays on its own subtype.
 * @returns {string[]}
 */
export function dispatchLoadSubtypeIds(subtypes, subtypeId) {
  const id = String(subtypeId || "").trim();
  if (!id) return [];
  const rows = Array.isArray(subtypes) ? subtypes : [];
  const selected = rows.find((row) => String(row?._id) === id);
  const key = varietyKey(selected?.name);
  if (key !== "pandurang" && key !== "gh15") return [id];
  const partnerName = key === "pandurang" ? "gh15" : "pandurang";
  const partner = rows.find((row) => varietyKey(row?.name) === partnerName);
  const partnerId = partner?._id ? String(partner._id) : "";
  if (!partnerId || partnerId === id) return [id];
  return [id, partnerId];
}

/** Label the shed app already prints on the sowing row. */
export function dispatchVarietyLabel(doc) {
  const name = String(doc?.subtypeName || "").trim();
  const key = name.toLowerCase().replace(/[\s_-]+/g, "");
  if (doc?.readyPlants === true && key === "gh15") return "GH ready";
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
