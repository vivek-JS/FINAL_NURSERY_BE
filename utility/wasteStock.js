/**
 * Shed-count waste (फेकण्यासारखे / फैकण्यासारखे) stays on the line for the label,
 * but it is not sellable stock and must not be counted.
 */
export function isWasteStock(line) {
  const text = `${line?.label || ""} ${line?.remarks || ""}`;
  return /waste|फेक|फैल|फैक/i.test(text);
}

/**
 * Old / june lagwad is sellable but not counted in Expected (same idea as old Gone loads).
 * "जुने fresh" and similar are not old.
 */
export function isOldLagwadStock(line) {
  if (!line || line.oldStock) return true;
  const text = `${line.label || ""} ${line.remarks || ""}`;
  if (/\bfresh\b/i.test(text)) return false;
  return /(?:^|[\s·]|)(?:old|june|जुने|जुना|जुनी|ओल्ड)(?:$|[\s·]|)/i.test(text);
}

export function isOldBatchName(batchNumber) {
  const name = String(batchNumber || "").trim();
  if (!name) return false;
  if (/\bfresh\b/i.test(name)) return false;
  return /\b(old|जुने|जुना)\b/i.test(name);
}
