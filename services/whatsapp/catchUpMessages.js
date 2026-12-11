/** WhatsApp seconds or millis → millis. 0 when the message has no time. */
export function messageTimestampMs(message) {
  const value = message?.messageTimestamp;
  if (value == null || value === "") return 0;
  const raw = typeof value === "object" && typeof value.toNumber === "function" ? value.toNumber() : Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1e12 ? raw : raw * 1000;
}

/**
 * Live messages (notify) always pass.
 * After a disconnect, WhatsApp replays the gap as append. Keep only messages
 * at or after the last one we already read, oldest first. Older history stays out.
 */
export function selectCatchUpMessages({ messages, type, cursorTs = 0, seenIds = new Set() } = {}) {
  if (type !== "notify" && type !== "append") return [];
  const picked = [];
  for (const message of messages || []) {
    const id = String(message?.key?.id || "");
    if (id && seenIds.has(id)) continue;
    if (type === "append") {
      const ts = messageTimestampMs(message);
      if (!cursorTs || !ts || ts < cursorTs) continue;
    }
    picked.push(message);
  }
  picked.sort((a, b) => messageTimestampMs(a) - messageTimestampMs(b));
  return picked;
}
