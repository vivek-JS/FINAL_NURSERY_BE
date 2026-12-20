/**
 * Splits one WhatsApp message that contains several sowing slips (one per
 * "दिनांक dd/mm/yy" header) into per-date blocks, and parses each block.
 */

import {
  parseSowingSlipWithCatalog,
  parseSowingSlipRegex,
} from "./sowingWhatsappSlipParser.service.js";

const DATE_HEADER_RE = /^\s*(?:दिनांक|दिनाक|date)\s*[:\-–—]?\s*\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}/i;

/** @returns {string[]} raw text per date block (header line included) */
export function splitSowingSlipBlocks(text) {
  const lines = String(text || "").split(/\r?\n/);
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (DATE_HEADER_RE.test(line) && current.some((l) => l.trim())) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.some((l) => l.trim())) blocks.push(current.join("\n"));
  return blocks;
}

/** Regex-only parse of every block that has at least one sowing line. */
export function parseSowingSlipBlocksRegex(text) {
  return splitSowingSlipBlocks(text)
    .map((block) => parseSowingSlipRegex(block))
    .filter((parsed) => parsed.items.length > 0);
}

/**
 * Catalog-resolved parse of every block. Blocks are parsed sequentially so
 * the optional Gemini fallback stays within rate limits.
 */
export async function parseSowingSlipBlocksWithCatalog(text, catalog = [], opts = {}) {
  const out = [];
  for (const block of splitSowingSlipBlocks(text)) {
    const parsed = await parseSowingSlipWithCatalog(block, catalog, opts);
    if (parsed.items.length > 0) out.push(parsed);
  }
  return out;
}
