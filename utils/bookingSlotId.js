/** Id string for an order booking slot (ObjectId, populated slot, or empty). */
export function bookingSlotId(value) {
  if (value == null || value === "") return "";
  if (Array.isArray(value)) return bookingSlotId(value[0]);
  if (typeof value === "object") {
    const id = value._id || value.id || value.slotId;
    return id != null && id !== "" ? String(id) : "";
  }
  const text = String(value).trim();
  if (!text || text === "undefined" || text === "null" || text === "[object Object]") {
    return "";
  }
  return text;
}

/** True only when both sides are present and the same slot. */
export function sameBookingSlot(a, b) {
  const left = bookingSlotId(a);
  const right = bookingSlotId(b);
  return left !== "" && left === right;
}
