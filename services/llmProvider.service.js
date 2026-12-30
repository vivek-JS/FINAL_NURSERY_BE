/**
 * LLM backend switch: Gemini (cloud) or Ollama / OpenAI-compatible (your server).
 *
 * Set LLM_BACKEND=ollama on the same machine as Ollama, or openai_compat for vLLM / LocalAI.
 * Hardening WhatsApp intent uses this when WHATSAPP_HARDENING_AI_* is enabled.
 */

import { generateJson, GeminiType as Type } from "./gemini.service.js";

const DEFAULT_OLLAMA = "http://127.0.0.1:11434";
const DEFAULT_TIMEOUT_MS = 20 * 1000;

export function getLlmBackend() {
  const raw = String(process.env.LLM_BACKEND || process.env.WHATSAPP_HARDENING_LLM_BACKEND || "gemini")
    .trim()
    .toLowerCase();
  if (raw === "ollama" || raw === "local") return "ollama";
  if (raw === "openai_compat" || raw === "openai" || raw === "vllm") return "openai_compat";
  return "gemini";
}

export function isLocalLlmBackend() {
  return getLlmBackend() !== "gemini";
}

function ollamaBaseUrl() {
  return String(process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA).replace(/\/$/, "");
}

function openAiCompatBaseUrl() {
  const u = String(process.env.LLM_OPENAI_BASE_URL || process.env.OPENAI_BASE_URL || "").trim();
  if (!u) throw new Error("LLM_OPENAI_BASE_URL is not set (e.g. http://127.0.0.1:8080/v1)");
  return u.replace(/\/$/, "");
}

/** Models to try: env list, then defaults per backend. */
export function hardeningLlmModelChain() {
  const fromEnv = String(process.env.OLLAMA_MODEL || process.env.LLM_MODEL || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (fromEnv.length) return fromEnv.map((model) => ({ model, thinking: false }));
  if (getLlmBackend() === "ollama") {
    return [{ model: "qwen2.5:7b-instruct", thinking: false }];
  }
  if (getLlmBackend() === "openai_compat") {
    return [{ model: process.env.LLM_OPENAI_MODEL || "local-model", thinking: false }];
  }
  return [
    { model: "gemini-2.5-flash", thinking: false },
    { model: "gemini-3.5-flash-lite", thinking: true },
  ];
}

/** Plain JSON schema description for local models (no Gemini Type enums). */
export const HARDENING_WHATSAPP_JSON_SHAPE = `{
  "intent": "LOAD|RETURN|REDUCE|CANCEL|STOCK_QUERY|VEHICLE_QUERY|OTHER",
  "transportId": "string digits only or empty",
  "vehicleNumber": "string or empty",
  "driver": "string or empty",
  "lines": [{"shed":"","batch":"","plant":"","variety":"","sowingDate":"","qty":0}],
  "confidence": "high|medium|low",
  "unclear": "short English note or empty"
}`;

export function extractJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("Empty LLM response");
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("No JSON in LLM response");
    return JSON.parse(raw.slice(start, end + 1));
  }
}

async function postJson(url, body, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timer;
  const res = await Promise.race([
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("AI timeout")), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  return res.json();
}

async function generateViaOllama({ system, user, model, timeoutMs }) {
  const body = await postJson(
    `${ollamaBaseUrl()}/api/chat`,
    {
      model,
      stream: false,
      format: "json",
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    {},
    timeoutMs
  );
  return extractJsonObject(body?.message?.content);
}

async function generateViaOpenAiCompat({ system, user, model, timeoutMs }) {
  const key = String(process.env.LLM_OPENAI_API_KEY || process.env.OPENAI_API_KEY || "local").trim();
  const body = await postJson(
    `${openAiCompatBaseUrl()}/chat/completions`,
    {
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    { authorization: `Bearer ${key}` },
    timeoutMs
  );
  const content = body?.choices?.[0]?.message?.content;
  return extractJsonObject(content);
}

/** Gemini structured output (existing). */
async function generateViaGemini({ prompt, schema, model, thinking }) {
  return generateJson(prompt, schema, { model, thinking });
}

/**
 * Hardening WhatsApp message → JSON object.
 * @param {{ instructionPrompt: string, message: string, geminiSchema: object, model: string, thinking?: boolean, timeoutMs?: number }}
 */
export async function generateHardeningWhatsappJson({
  instructionPrompt,
  message,
  geminiSchema,
  model,
  thinking = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const backend = getLlmBackend();
  const user = typeof message === "string" ? message : JSON.stringify(message);

  if (backend === "ollama") {
    const system = `${instructionPrompt}\nReturn ONLY valid JSON matching this shape:\n${HARDENING_WHATSAPP_JSON_SHAPE}`;
    return generateViaOllama({ system, user, model, timeoutMs });
  }

  if (backend === "openai_compat") {
    const system = `${instructionPrompt}\nReturn ONLY valid JSON matching this shape:\n${HARDENING_WHATSAPP_JSON_SHAPE}`;
    return generateViaOpenAiCompat({ system, user, model, timeoutMs });
  }

  return generateViaGemini({
    prompt: instructionPrompt + JSON.stringify(message),
    schema: geminiSchema,
    model,
    thinking,
  });
}

/** Re-export for callers that still build Gemini schemas. */
export { Type as GeminiType };