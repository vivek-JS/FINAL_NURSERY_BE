/**
 * Free-text → structured draft JSON. Never writes to the database.
 * Rule-based parsing lives in chat/rule-parser.js; this runs only when rules fail.
 */
import { getRamAgriLlmModel, getRamAgriLlmFallbackModel } from "../shared/config.js";
import { validateLlmExtract } from "./schemas.js";
import { EXTRACT_SYSTEM_PROMPT, EXTRACT_INTENT_LIST } from "./prompts.js";
import { maskDraftForLlm } from "./maskDraft.js";

/**
 * @param {{ message: string, draft?: object }} input
 */
export async function parseMessageWithLlm(input) {
  const apiKey = String(process.env.ANTHROPIC_API_KEY || "").trim();
  if (!apiKey) return { ok: false, error: "llm_disabled" };

  const userPayload = JSON.stringify({
    message: input.message,
    draft: maskDraftForLlm(input.draft || {}),
    intents: EXTRACT_INTENT_LIST,
  });

  for (const model of [getRamAgriLlmModel(), getRamAgriLlmFallbackModel()]) {
    const parsed = await callAnthropicJson({ apiKey, model, userPayload });
    if (!parsed) continue;
    const v = validateLlmExtract(parsed);
    if (v.ok) return { ok: true, value: v.value };
  }
  return { ok: false, error: "llm_failed" };
}

/** @deprecated use parseMessageWithLlm */
export const extractWithLlm = parseMessageWithLlm;

async function callAnthropicJson({ apiKey, model, userPayload }) {
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: EXTRACT_SYSTEM_PROMPT,
        messages: [{ role: "user", content: userPayload }],
      }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const text = body?.content?.find((c) => c.type === "text")?.text || "";
    const jsonStart = text.indexOf("{");
    const jsonEnd = text.lastIndexOf("}");
    if (jsonStart < 0) return null;
    return JSON.parse(text.slice(jsonStart, jsonEnd + 1));
  } catch {
    return null;
  }
}