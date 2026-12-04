import assert from "node:assert/strict";
import test from "node:test";
import {
  formatExcessStockReply,
  formatVarietyStock,
  parseStockPlantQuery,
} from "../services/whatsappExcessStock.service.js";

test("stock WM is watermelon and stock P is papaya", () => {
  assert.equal(parseStockPlantQuery("stock WM")?.id, "watermelon");
  assert.equal(parseStockPlantQuery("stock wm")?.title, "Watermelon");
  assert.equal(parseStockPlantQuery("stock watermelon")?.id, "watermelon");
  assert.equal(parseStockPlantQuery("stock P")?.id, "papaya");
  assert.equal(parseStockPlantQuery("stock p")?.title, "Papaya");
  assert.equal(parseStockPlantQuery("stock papaya")?.id, "papaya");
  assert.equal(parseStockPlantQuery("stock prachand"), null);
  assert.equal(parseStockPlantQuery("LOAD\nstock WM"), null);
});

test("reply lists Ready then each date", () => {
  const block = formatVarietyStock("SImbha", [
    { isReady: true, remaining: 36495, miniJumbo: 0, key: "ready" },
    { isReady: false, remaining: 1600, miniJumbo: 0, key: "2026-12-07" },
    { isReady: false, remaining: 0, miniJumbo: 0, key: "2026-12-19" },
  ]);
  assert.equal(block, "*SImbha*\n*Ready* - 36,495\n*07/12* - 1,600");
  const text = formatExcessStockReply("टरबूज", [block, ""]);
  assert.match(text, /^\*टरबूज — बुकिंग घेऊ शकतो\*/);
  assert.match(text, /\*Ready\* - 36,495/);
  assert.match(text, /\*07\/12\* - 1,600/);
});

test("empty plant says no booking", () => {
  assert.equal(formatExcessStockReply("पपई", []), "*पपई*\nबुकिंग नाही.");
});
