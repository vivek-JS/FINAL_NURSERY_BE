export const PLACEHOLDERS = [
  "farmer_name",
  "lagwad_date",
  "days",
  "inputs_list",
  "product",
  "qty",
  "acre",
  "next_dose_date",
];

const ALLOWED = new Set(PLACEHOLDERS);

export function badPlaceholders(text) {
  const bad = [];
  const re = /\{([^{}]+)\}/g;
  let match = re.exec(String(text || ""));
  while (match) {
    if (!ALLOWED.has(match[1])) bad.push(match[0]);
    match = re.exec(String(text || ""));
  }
  return bad;
}

export function fillMessage(template, vars) {
  return String(template || "").replace(/\{([a-z_]+)\}/g, (_, key) =>
    vars[key] == null ? "" : String(vars[key])
  );
}

export function inputSummary(inputs) {
  const list = Array.isArray(inputs) ? inputs : [];
  return list
    .filter((row) => row?.name)
    .map((row) => [row.name, row.qty, row.unit].filter(Boolean).join(" "))
    .join(", ");
}

/** Publish rules. Returns an array of human-readable problems. */
export function validateDoses(doses) {
  const problems = [];
  if (!Array.isArray(doses) || doses.length < 1) {
    return ["Add at least one dose"];
  }
  let prevOffset = -1;
  doses.forEach((dose, index) => {
    const expected = index + 1;
    if (Number(dose?.doseNo) !== expected) {
      problems.push(`Dose numbers must be 1..${doses.length}`);
    }
    const offset = Number(dose?.offsetDays);
    if (!Number.isFinite(offset) || offset < 0) {
      problems.push(`Dose ${expected}: offset days cannot be negative`);
    } else if (offset <= prevOffset) {
      problems.push(`Dose ${expected}: days after previous dose must be at least 1`);
    } else {
      prevOffset = offset;
    }
    const message = String(dose?.messages?.mr || dose?.messages?.en || "").trim();
    if (!message) problems.push(`Dose ${expected}: paste the WhatsApp message`);
  });
  return [...new Set(problems)];
}

export function snapshotFromDose(dose) {
  return {
    offsetDays: Number(dose.offsetDays) || 0,
    title: {
      mr: dose.title?.mr || "",
      en: dose.title?.en || "",
    },
    stage: dose.stage || "",
    method: dose.method || "",
    inputs: (dose.inputs || []).map((row) => ({
      name: row.name || "",
      qty: String(row.qty ?? ""),
      unit: row.unit || "",
      note: row.note || "",
    })),
    messages: {
      mr: dose.messages?.mr || "",
      hi: dose.messages?.hi || "",
      en: dose.messages?.en || "",
    },
    sendMode: dose.sendMode === "AUTO" ? "AUTO" : "MANUAL",
    sendTime: dose.sendTime || "09:00",
  };
}
