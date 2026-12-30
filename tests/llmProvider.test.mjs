import test from "node:test";
import assert from "node:assert/strict";
import {
  extractJsonObject,
  getLlmBackend,
  hardeningLlmModelChain,
} from "../services/llmProvider.service.js";

test("extractJsonObject parses bare or fenced JSON", () => {
  assert.deepEqual(extractJsonObject('{"intent":"LOAD","lines":[],"confidence":"high"}').intent, "LOAD");
  assert.deepEqual(
    extractJsonObject('Here:\n{"intent":"OTHER","lines":[],"confidence":"low"}\n').intent,
    "OTHER"
  );
});

test("local backend reads env", () => {
  const prev = process.env.LLM_BACKEND;
  process.env.LLM_BACKEND = "ollama";
  assert.equal(getLlmBackend(), "ollama");
  assert.equal(hardeningLlmModelChain()[0].model, "qwen2.5:7b-instruct");
  if (prev === undefined) delete process.env.LLM_BACKEND;
  else process.env.LLM_BACKEND = prev;
});