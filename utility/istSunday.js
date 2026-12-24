/** Start of a calendar day in IST (Asia/Kolkata), as a UTC Date. daysAgo: 0=today, 1=yesterday. */
function startOfIstDay(daysAgo = 0, now = new Date()) {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate() - Math.max(0, Math.floor(Number(daysAgo) || 0));
  return new Date(Date.UTC(y, m, d, 0, 0, 0) - 5.5 * 60 * 60 * 1000);
}

/** Sunday 00:00 IST of the week that contains `now`. Sunday itself stays that Sunday. */
export function startOfIstSunday(now = new Date()) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
  }).format(now);
  const daysFromSunday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday] ?? 0;
  return startOfIstDay(daysFromSunday, now);
}