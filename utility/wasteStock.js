/**
 * Shed-count waste (फेकण्यासारखे / फैकण्यासारखे) stays on the line for the label,
 * but it is not sellable stock and must not be counted.
 */
export function isWasteStock(line) {
  const text = `${line?.label || ""} ${line?.remarks || ""}`;
  return /waste|फेक|फैल|फैक/i.test(text);
}
