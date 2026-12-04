const THREE_HOURS = 3 * 60 * 60 * 1000;
let intel = null;

export function saveOpsHomeIntel(key, lines, alertSource) {
  intel = { key: String(key || ""), at: Date.now(), lines: lines || [], alertSource: alertSource || "rules" };
}

export function readOpsHomeIntel(key) {
  if (!intel || intel.key !== String(key || "")) return null;
  if (Date.now() - intel.at > THREE_HOURS) {
    intel = null;
    return null;
  }
  return intel;
}
