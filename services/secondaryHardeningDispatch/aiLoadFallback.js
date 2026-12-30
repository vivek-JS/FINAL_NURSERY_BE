/**
 * Optional Gemini fallback when rule parsers miss a load line (no-D auto-match or D+lines).
 * Off unless WHATSAPP_HARDENING_AI_LOAD=true. Uses the same daily cap as the AI trial.
 */
import { parseDirectDispatchLoad } from "./parser.js";
import {
  aiReadingSafeForLoad,
  buildCrateFollowTextFromAiReading,
  isHardeningAiLoadFallbackEnabled,
  inventedQuantities,
  logHardeningAiLoadFallback,
  maskPhones,
  readWithAi,
  takeHardeningAiCallSlot,
  worthAskingAi,
} from "./aiTrial.js";
import { findDispatchesMatchingBatchQtyExact, findDispatchesMatchingVarietyQtyExact } from "./logic.js";

function wantsAiLoadHelp(text, parsedNoD) {
  if (!worthAskingAi(text)) return false;
  if (parsedNoD?.kind === "load" && parsedNoD.lines?.length) return true;
  return parsedNoD == null;
}

async function lookUpVehicles(reading) {
  if (reading.intent !== "LOAD") return [];
  const out = [];
  for (const line of reading.lines) {
    if (line.qty < 1 || (!line.batch && !line.variety && !line.plant)) continue;
    const found = line.batch
      ? await findDispatchesMatchingBatchQtyExact({ batchNumber: line.batch, qty: line.qty })
      : await findDispatchesMatchingVarietyQtyExact({
          plant: line.plant,
          variety: line.variety,
          qty: line.qty,
        });
    out.push({
      line: [line.shed, line.batch || line.variety || line.plant, line.qty].filter(Boolean).join(" "),
      note: found.note || "",
      vehicles: (found.hits || []).map((h) => ({ transportId: h.transportId, driverName: h.driverName || "" })),
    });
  }
  return out;
}

/**
 * @param {{ msg: object, text: string, parsedNoD: object|null, senderPhone: string, runDirectLoad: Function, runAutoMatch: Function }} ctx
 */
export async function attemptHardeningAiLoadFallback(ctx) {
  const { msg, text, parsedNoD, senderPhone, runDirectLoad, runAutoMatch } = ctx;
  if (!isHardeningAiLoadFallbackEnabled()) return { handled: false, reason: "off" };
  if (!msg || !text?.trim()) return { handled: false, reason: "empty" };
  if (!wantsAiLoadHelp(text, parsedNoD)) return { handled: false, reason: "not_load_shape" };
  const { isHardeningAiTrialSource } = await import("./inbound.js");
  if (!(await isHardeningAiTrialSource(msg))) return { handled: false, reason: "source" };
  if (!takeHardeningAiCallSlot()) return { handled: false, reason: "daily_cap" };

  const masked = maskPhones(text);
  const startedAt = Date.now();
  let model = "";
  let reading = null;
  try {
    const out = await readWithAi(masked);
    model = out.model;
    reading = out.reading;
  } catch (err) {
    await logHardeningAiLoadFallback(msg, masked, {
      status: "error",
      tookMs: Date.now() - startedAt,
      error: String(err?.message || err).slice(0, 300),
      loadFallback: { action: "read_failed" },
    });
    return { handled: false, reason: "ai_error" };
  }

  const safe = aiReadingSafeForLoad(reading, masked);
  const inventedQty = inventedQuantities(masked, reading.lines);
  const wouldMatch = await lookUpVehicles(reading);
  const baseLog = {
    status: "ok",
    model,
    tookMs: Date.now() - startedAt,
    ai: reading,
    inventedQty,
    wouldMatch,
  };

  if (!safe.ok) {
    await logHardeningAiLoadFallback(msg, masked, {
      ...baseLog,
      loadFallback: { action: "rejected", reason: safe.reason },
    });
    return { handled: false, reason: `ai_unsafe_${safe.reason}` };
  }

  const rebuilt = buildCrateFollowTextFromAiReading(reading);
  if (!rebuilt) {
    await logHardeningAiLoadFallback(msg, masked, {
      ...baseLog,
      loadFallback: { action: "rejected", reason: "empty_rebuild" },
    });
    return { handled: false, reason: "ai_empty_rebuild" };
  }

  if (rebuilt.trim() === masked.trim()) {
    await logHardeningAiLoadFallback(msg, masked, {
      ...baseLog,
      loadFallback: { action: "rejected", reason: "same_as_rules" },
    });
    return { handled: false, reason: "ai_same_text" };
  }

  const tid = String(reading.transportId || "").replace(/\D/g, "");
  if (tid) {
    const synthetic = `D ${tid}\n${rebuilt}`;
    const direct = parseDirectDispatchLoad(synthetic);
    if (direct) {
      const done = await runDirectLoad(msg, direct);
      if (done?.handled) {
        await logHardeningAiLoadFallback(msg, masked, {
          ...baseLog,
          loadFallback: { action: "direct_load", synthetic, result: done.reason || "ok" },
        });
        return { ...done, reason: "ai_load_direct" };
      }
    }
  }

  const auto = await runAutoMatch(msg, rebuilt, senderPhone);
  if (auto?.handled) {
    await logHardeningAiLoadFallback(msg, masked, {
      ...baseLog,
      loadFallback: { action: "auto_match", rebuilt, result: auto.reason || "ok" },
    });
    return { ...auto, reason: "ai_load_auto" };
  }

  await logHardeningAiLoadFallback(msg, masked, {
    ...baseLog,
    loadFallback: { action: "no_match", rebuilt },
  });
  return { handled: false, reason: "ai_load_no_match" };
}