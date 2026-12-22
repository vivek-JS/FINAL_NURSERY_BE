/**
 * Primary receive / lagwad / dispatch slips.
 * Marathi and English, extra spaces, and . : - = / are the same slip.
 */
import { devanagariToAsciiDigits } from "../utility/devanagariNumerals.js";

const BOTTLES_PER_TRAY = 30;

function clean(line) {
  return devanagariToAsciiDigits(String(line || ""))
    .replace(/\*/g, "")
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function compact(line) {
  return clean(line)
    .toLowerCase()
    .replace(/[\s.:\-–=/]+/g, "");
}

export function primarySlipKind(line) {
  const key = compact(line);
  if (!key) return "";
  if (
    key === "मायअचीवमेंट" ||
    key === "मायअचीवमेट" ||
    key === "lagwad" ||
    key === "lagad" ||
    key === "लागवड"
  ) {
    return "lagwad";
  }
  if (key === "प्राथमिकरिसीव" || key === "प्राथमिकरिसिव्ह" || key === "प्राथमिकरिसिव" || key === "primaryreceive") {
    return "receive";
  }
  if (
    key === "प्राथमिकडिस्पॅच" ||
    key === "प्राथमिकपाठव" ||
    key === "प्राथमिकपाठवणे" ||
    key === "primarydispatch" ||
    key === "primarysend"
  ) {
    return "dispatch";
  }
  return "";
}

export function looksLikePrimarySlip(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map(clean)
    .filter(Boolean);
  return Boolean(primarySlipKind(lines[0] || ""));
}

function intsIn(line) {
  return [...clean(line).replace(/,/g, "").matchAll(/(\d+)/g)].map((m) => parseInt(m[1], 10));
}

function parseDate(line) {
  const match = clean(line).match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!match) return "";
  const dd = parseInt(match[1], 10);
  const mm = parseInt(match[2], 10);
  let yy = parseInt(match[3], 10);
  if (yy < 100) yy += 2000;
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return "";
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/** Plants per labour. Uses ladies + gents. The slip number is ignored. */
export function plantsPerPerson(totalPlants, ladies, gents) {
  const people = Math.floor(Number(ladies) || 0) + Math.floor(Number(gents) || 0);
  const plants = Math.floor(Number(totalPlants) || 0);
  if (people < 1 || plants < 1) return 0;
  return Math.round(plants / people);
}

/** 93/2790 and 2790/93 are 93 trays and 2790 bottles. One number is bottles. */
export function parseBottlePair(line) {
  const nums = intsIn(line).filter((n) => n >= 0);
  if (!nums.length) return { error: "Enter bottles" };
  if (nums.length === 1) return { bottles: nums[0], trays: Math.floor(nums[0] / BOTTLES_PER_TRAY) };
  const [a, b] = nums;
  if (a * BOTTLES_PER_TRAY === b) return { bottles: b, trays: a };
  if (b * BOTTLES_PER_TRAY === a) return { bottles: a, trays: b };
  return { error: "Bottle and tray counts must be 30 apart" };
}

/**
 * Split bottles across sizes in proportion to plants.
 * Leftover bottles go to the largest remainder, then the bigger size.
 */
export function splitBottlesByPlants(totalBottles, lines) {
  const total = Math.floor(Number(totalBottles) || 0);
  const active = (lines || []).filter((line) => Math.floor(Number(line.plants) || 0) > 0);
  if (!active.length || total < 1) {
    return (lines || []).map((line) => ({ ...line, bottles: Math.floor(Number(line.bottles) || 0) }));
  }
  const plantSum = active.reduce((sum, line) => sum + line.plants, 0);
  const parts = active.map((line) => {
    const exact = (line.plants / plantSum) * total;
    const bottles = Math.floor(exact);
    return { ...line, bottles, frac: exact - bottles };
  });
  let left = total - parts.reduce((sum, line) => sum + line.bottles, 0);
  const order = parts
    .map((line, index) => ({ index, frac: line.frac, plants: line.plants }))
    .sort((a, b) => b.frac - a.frac || b.plants - a.plants);
  let cursor = 0;
  while (left > 0 && order.length) {
    parts[order[cursor % order.length].index].bottles += 1;
    left -= 1;
    cursor += 1;
  }
  while (parts.some((line) => line.bottles < 1) && parts.some((line) => line.bottles > 1)) {
    const zero = parts.find((line) => line.bottles < 1);
    const donor = [...parts].sort((a, b) => b.bottles - a.bottles)[0];
    if (!zero || !donor || donor.bottles < 2) break;
    donor.bottles -= 1;
    zero.bottles += 1;
  }
  const bySize = new Map(parts.map((line) => [line.size, line.bottles]));
  return lines.map((line) => ({
    ...line,
    bottles: bySize.has(line.size) ? bySize.get(line.size) : Math.floor(Number(line.bottles) || 0),
  }));
}

function fail(error, kind = "") {
  return { ok: false, error, kind };
}

export function parsePrimarySlip(text) {
  const rawLines = String(text || "")
    .split(/\r?\n/)
    .map(clean)
    .filter(Boolean);
  const kind = primarySlipKind(rawLines[0] || "");
  if (!kind) return fail("Not a primary slip");

  let shed = "";
  let batchNumber = "";
  let reportedTotal = null;
  let sharedBottles = null;
  let sharedTrays = null;
  let bottleError = "";
  let laboursLadies = 0;
  let laboursGents = 0;
  let date = "";
  let supervisorName = "";
  const lines = [];
  let pending = null;

  const takeBottles = (line) => {
    const pair = parseBottlePair(line);
    if (pair.error) {
      bottleError = pair.error;
      return;
    }
    if (pending != null && lines[pending] && lines[pending].bottles == null) {
      lines[pending].bottles = pair.bottles;
      pending = null;
      return;
    }
    sharedBottles = pair.bottles;
    sharedTrays = pair.trays;
  };

  for (const line of rawLines.slice(1)) {
    if (/^(?:दिनांक|date)(?:$|[\s.:\-])/i.test(line)) {
      date = parseDate(line);
      continue;
    }

    const shedMatch = line.match(/(?:^|\s)(?:in\s+)?(?:प्रायमरी|primary)\s*(\d+)/i);
    if (shedMatch && !/^(?:आर|r)\s*[123]/i.test(line)) {
      shed = `Primary ${parseInt(shedMatch[1], 10)}`;
      continue;
    }

    if (/(?:ऐकुण|एकूण)\s*रोप|(?:^|\s)total(?:\s*plants)?\b/i.test(line)) {
      const nums = intsIn(line);
      if (nums.length) reportedTotal = nums[nums.length - 1];
      continue;
    }

    const sizeMatch = line.match(/^(?:आर|r)\s*([123])(?:\s*[.:\-–=/]*\s*(\d+))?\s*$/i);
    if (sizeMatch) {
      const plants = kind === "receive" ? 0 : parseInt(sizeMatch[2] || "0", 10);
      lines.push({ size: `R${sizeMatch[1]}`, plants, bottles: null });
      pending = plants > 0 ? null : lines.length - 1;
      continue;
    }

    if (/^(?:बॉटल|बोटल|bottles|bottle)(?:\s*[/]?\s*(?:ट्रे|टै|tray))?/i.test(line)) {
      takeBottles(line);
      if (bottleError) return fail(bottleError, kind);
      continue;
    }

    const batchMatch = line.match(/^(?:बॅच|batch)\s*(?:नंबर|number|no\.?|#)?\s*[.:\-–=/]*\s*(.+)$/i);
    if (batchMatch) {
      batchNumber = batchMatch[1].trim().replace(/[.:\-–=/]+$/, "").trim();
      continue;
    }

    const ladiesMatch = line.match(/^(?:लेडीज|ladies)\s*[.:\-–=/]*\s*(\d+)/i);
    if (ladiesMatch) {
      laboursLadies = parseInt(ladiesMatch[1], 10);
      continue;
    }

    const gentsMatch = line.match(/^(?:पुरुष|gents|men)\s*[.:\-–=/]*\s*(\d+)/i);
    if (gentsMatch) {
      laboursGents = parseInt(gentsMatch[1], 10);
      continue;
    }

    if (/^(?:प्रति\s*व्यक्ती|प्रति\s*व्यक्ति|per\s*person|prati\s*vyakti)(?:$|[\s.:\-])/i.test(line)) {
      continue;
    }

    supervisorName = line;
  }

  if (!batchNumber) return fail("Batch number is required", kind);

  let sized = lines.filter((line) => (kind === "receive" ? true : line.plants > 0));
  if (kind !== "receive" && !sized.length) return fail("Enter plants", kind);
  if (kind === "receive" && !sized.length) return fail("Enter bottles", kind);

  if (sharedBottles != null) {
    const missing = sized.filter((line) => line.bottles == null);
    if (missing.length) {
      const split = splitBottlesByPlants(sharedBottles, missing);
      const bottlesBySize = new Map(split.map((line) => [line.size, line.bottles]));
      sized = sized.map((line) =>
        line.bottles == null ? { ...line, bottles: bottlesBySize.get(line.size) || 0 } : line
      );
    } else {
      const sum = sized.reduce((total, line) => total + (line.bottles || 0), 0);
      if (sum !== sharedBottles) return fail("Bottle and tray counts must be 30 apart", kind);
    }
  }

  if (sized.some((line) => !line.bottles || line.bottles < 1)) {
    if (kind === "dispatch") {
      sized = sized.map((line) => ({ ...line, bottles: 0 }));
    } else {
      return fail("Enter bottles", kind);
    }
  }

  const totalPlants = sized.reduce((sum, line) => sum + (line.plants || 0), 0);
  if (reportedTotal != null && kind !== "receive" && reportedTotal !== totalPlants) {
    return fail("Size plants do not add up to the total", kind);
  }
  const totalBottles =
    kind === "dispatch" ? 0 : sized.reduce((sum, line) => sum + (line.bottles || 0), 0);

  return {
    ok: true,
    kind,
    shed,
    batchNumber,
    date,
    laboursLadies,
    laboursGents,
    supervisorName,
    plantsPerPerson: kind === "receive" ? 0 : plantsPerPerson(totalPlants, laboursLadies, laboursGents),
    totalPlants: kind === "receive" ? 0 : totalPlants,
    totalBottles,
    trays: sharedTrays,
    lines: sized.map((line) => ({
      size: line.size,
      plants: line.plants || 0,
      bottles: line.bottles || 0,
    })),
  };
}
