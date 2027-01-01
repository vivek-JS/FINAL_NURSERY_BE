const TITLE_WORDS = new Set(["mr", "mrs", "ms", "sir", "ji", "shri"]);

export function normalizePerson(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token && !TITLE_WORDS.has(token))
    .join(" ")
    .trim();
}

export function userAliases(user) {
  const raw = String(user?.name || "");
  const aliases = [raw, raw.replace(/\([^)]*\)/g, " ")];
  for (const match of raw.matchAll(/\(([^)]+)\)/g)) aliases.push(match[1]);
  return [...new Set(aliases.map(normalizePerson).filter(Boolean))];
}

export function displayEmployeeName(user) {
  const raw = String(user?.name || "").trim();
  const inner = raw.match(/\(([^)]+)\)/);
  if (inner?.[1] && inner[1].trim().split(/\s+/).length >= 2) return inner[1].trim();
  return raw.replace(/\s+/g, " ").trim();
}

function aliasMatches(hay, alias) {
  if (!hay || !alias) return false;
  if (hay.includes(alias)) return true;
  const tokens = alias.split(" ").filter((token) => token.length > 2);
  return tokens.length >= 2 && tokens.every((token) => hay.includes(token));
}

/** Prefer assigned users. Otherwise match the link name/slug to a sales employee. */
export function resolvePublicLinkEmployees(link, usersById, salesUsers) {
  const assigned = (link?.assignedUserIds || [])
    .map((id) => usersById.get(String(id)))
    .filter(Boolean);
  if (assigned.length) {
    return assigned.map((user) => ({ id: String(user._id), name: displayEmployeeName(user) }));
  }

  const hay = normalizePerson(`${link?.name || ""} ${String(link?.slug || "").replace(/-/g, " ")}`);
  const hits = [];
  for (const user of salesUsers || []) {
    if (userAliases(user).some((alias) => aliasMatches(hay, alias))) hits.push(user);
  }
  if (hits.length === 1) return [{ id: String(hits[0]._id), name: displayEmployeeName(hits[0]) }];
  if (hits.length > 1) {
    const sales = hits.filter((user) => String(user.jobTitle || user.role || "").toUpperCase() === "SALES");
    const pick = sales.length === 1 ? sales[0] : hits[0];
    return [{ id: String(pick._id), name: displayEmployeeName(pick) }];
  }
  return [{ id: `link:${String(link._id)}`, name: link.name || "Unassigned" }];
}
