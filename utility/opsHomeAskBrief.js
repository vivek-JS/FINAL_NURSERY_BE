const MAX_FARMERS = 3;

const fmt = (value) => Math.round(Number(value) || 0).toLocaleString("en-IN");

function varietyLabel(row) {
  return row?.subtypeName ? `${row.plantName} ${row.subtypeName}` : row?.plantName || "Crop";
}

function farmers(list) {
  return (list || [])
    .map((row) => row.farmerName)
    .filter(Boolean)
    .slice(0, MAX_FARMERS)
    .join(", ");
}

function varietyBlock(title, rows) {
  const lines = (rows || []).map(
    (row) =>
      `${varietyLabel(row)} | orders ${fmt(row.orders)} | advance orders ${fmt(row.advanceOrders)} | plants ${fmt(row.plants)}`
  );
  return [`=== ${title} ===`, ...(lines.length ? lines : ["none"])].join("\n");
}

function ruleBlock(alerts) {
  const lines = (alerts || []).map((row) => {
    const bits = [
      `kind ${row.kind}`,
      row.plantId ? `plant ${row.plantId}` : "",
      row.subtypeId ? `subtype ${row.subtypeId}` : "",
      row.bucket ? `bucket ${row.bucket}` : "",
      row.section ? `section ${row.section}` : "",
      `plants ${fmt(row.plants)}`,
      `orders ${fmt(row.orders)}`,
      row.reason ? `reason ${row.reason}` : "",
      row.gapDays ? `gap ${row.gapDays}` : "",
      farmers(row.list) ? `farmers ${farmers(row.list)}` : "",
      `text ${row.text}`,
    ].filter(Boolean);
    return bits.join(" | ");
  });
  return ["=== RULE LINES ===", ...(lines.length ? lines : ["none"])].join("\n");
}

/** Plain-text brief. Every number comes from the rules payload. */
export function buildOpsHomeBrief({ today, startDate, endDate, dispatch, bookings, sowing, attendance, cancelled, alerts }) {
  const bookingRows = bookings?.varieties || [];
  return [
    "Ram Biotech operations brief",
    `Today: ${today || ""}`,
    `Selected: ${startDate || ""} to ${endDate || ""}`,
    "",
    "Dispatched = order status set to DISPATCHED that day. Out = plants that left secondary that day.",
    "Sowing pending counts only crops we sow. Ready, Ready Fresh, and Ready Pingat are plants already in hand.",
    "A cancel reason must be copied exactly.",
    "",
    `DISPATCHED | orders ${fmt(dispatch?.dispatched?.orders)} | plants ${fmt(dispatch?.dispatched?.plants)}`,
    `SECONDARY OUT | orders ${fmt(dispatch?.out?.orders)} | plants ${fmt(dispatch?.out?.plants)}`,
    `BOOKINGS | orders ${fmt(bookings?.orders)} | advance orders ${fmt(bookings?.advanceOrders)} | plants ${fmt(bookings?.plants)}`,
    varietyBlock("BOOKINGS BY VARIETY", bookingRows),
    "",
    `SOWING OVERDUE | orders ${fmt(sowing?.overdue?.orders)} | plants ${fmt(sowing?.overdue?.plants)}`,
    varietyBlock("SOWING OVERDUE BY VARIETY", sowing?.overdue?.varieties),
    `SOWING TODAY | orders ${fmt(sowing?.today?.orders)} | plants ${fmt(sowing?.today?.plants)}`,
    varietyBlock("SOWING TODAY BY VARIETY", sowing?.today?.varieties),
    `SOWING FUTURE | orders ${fmt(sowing?.future?.orders)} | plants ${fmt(sowing?.future?.plants)}`,
    varietyBlock("SOWING FUTURE BY VARIETY", sowing?.future?.varieties),
    "",
    `CANCELLED | orders ${fmt(cancelled?.orders)} | plants ${fmt(cancelled?.plants)}`,
    ...((cancelled?.varieties || []).map(
      (row) => `${varietyLabel(row)} | orders ${fmt(row.orders)} | plants ${fmt(row.plants)} | reason ${row.reasonNote || "No reason written"}`
    ) || ["none"]),
    "",
    `ATTENDANCE | Gad ${fmt(attendance?.[0]?.workers)} | Primary ${fmt(attendance?.[1]?.workers)} | Machine ${fmt(attendance?.[2]?.workers)}`,
    "",
    ruleBlock(alerts),
  ].join("\n");
}

export function analystPrompt(brief) {
  return [
    "You are the Ram Biotech nursery desk.",
    "Rewrite the RULE LINES so a supervisor can act in one glance.",
    "Every output line must match a rule line by kind, plant, subtype, bucket, and section.",
    "Do not add a kind. Do not drop a line. If you are unsure, repeat the original text.",
    "Copy plants, order counts, dates, sowing names, and cancel reasons exactly.",
    "Never invent a crop, a farmer, or a reason. Never change a number.",
    "Say the action already in the line: rope mothi, make komb and check every 3-4 hours, or other orders of this variety may be short.",
    "Marathi mixed with the English crop name is fine. One sentence per line. No markdown.",
    "",
    'OUTPUT: one JSON object, nothing else. {"lines":[{"kind","plantId","subtypeId","bucket","section","text"}]}',
    "Copy plantId, subtypeId, bucket, and section from the rule line. Use an empty string when the rule line has none.",
    "",
    brief,
  ].join("\n");
}

export function parseOpsHomeInsights(text) {
  const raw = String(text || "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const body = JSON.parse(raw.slice(start, end + 1));
    const lines = Array.isArray(body?.lines) ? body.lines : null;
    if (!lines) return null;
    return lines
      .filter((row) => row && typeof row.kind === "string" && typeof row.text === "string")
      .map((row) => ({
        kind: row.kind,
        plantId: String(row.plantId || ""),
        subtypeId: String(row.subtypeId || ""),
        bucket: String(row.bucket || ""),
        section: String(row.section || ""),
        text: String(row.text).replace(/\s+/g, " ").trim(),
      }));
  } catch {
    return null;
  }
}

function digits(value) {
  return String(Math.round(Number(value) || 0));
}

function hasCount(text, value) {
  const raw = digits(value);
  if (!raw || raw === "0") return true;
  return String(text || "").replace(/[,\s]/g, "").includes(raw);
}

function factsOk(rule, text) {
  if (!hasCount(text, rule.plants)) return false;
  if (rule.orders && !hasCount(text, rule.orders) && rule.kind === "cancelled") return false;
  if (rule.reason && !String(text || "").includes(rule.reason)) return false;
  if (rule.gapDays && !hasCount(text, Math.abs(rule.gapDays))) return false;
  return true;
}

function matchIndex(rule, lines, used) {
  const exact = lines.findIndex(
    (line, index) =>
      !used.has(index) &&
      line.kind === rule.kind &&
      (line.plantId || "") === (rule.plantId || "") &&
      (line.subtypeId || "") === (rule.subtypeId || "") &&
      (line.bucket || "") === (rule.bucket || "") &&
      (line.section || "") === (rule.section || "")
  );
  if (exact >= 0) return exact;
  const sameKind = lines
    .map((line, index) => ({ line, index }))
    .filter((row) => !used.has(row.index) && row.line.kind === rule.kind);
  if (sameKind.length === 1 && !rule.plantId) return sameKind[0].index;
  return -1;
}

/**
 * Replace wording only. A missing rule line stays. An invented kind is dropped.
 * A line that changes the plant count, gap, or cancel reason stays as the rule wrote it.
 */
export function mergeOpsHomeAlerts(rules, lines) {
  const used = new Set();
  let rewritten = 0;
  const alerts = (rules || []).map((rule) => {
    const index = matchIndex(rule, lines || [], used);
    if (index < 0) return rule;
    used.add(index);
    const next = lines[index].text;
    if (!next || next === rule.text || !factsOk(rule, next)) return rule;
    rewritten += 1;
    return { ...rule, text: next };
  });
  return { alerts, alertSource: rewritten ? "ai" : "rules" };
}

export async function askOpsHomeOpenRouter(brief, signal) {
  const apiKey = String(process.env.OPENROUTER_API_KEY || "").trim();
  if (!apiKey) return null;
  const model = String(process.env.OPENROUTER_MODEL || "openrouter/free").trim() || "openrouter/free";
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://erp.rambiotechplants.com",
      "X-Title": "Ram Live Ops",
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: "Reply with a single JSON object. No markdown." },
        { role: "user", content: analystPrompt(brief) },
      ],
    }),
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body?.error?.message || `OpenRouter HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return parseOpsHomeInsights(body?.choices?.[0]?.message?.content || "");
}
