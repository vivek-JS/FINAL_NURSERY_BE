import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { purchaseLotNo } from "../stock/stock.service.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function walkJs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkJs(p, out);
    else if (name.endsWith(".js")) out.push(p);
  }
  return out;
}

test("purchaseLotNo is unique per invoice item expiry", () => {
  const a = purchaseLotNo("INV-1", "itemA", "2027-12-31");
  const b = purchaseLotNo("INV-1", "itemA", "2028-01-01");
  assert.equal(a, "INV-1:itemA:2027-12-31");
  assert.notEqual(a, b);
});

test("purchaseLotNo prefers given batch number", () => {
  assert.equal(purchaseLotNo("INV-1", "itemA", "2027-12-31", "LOT-77"), "LOT-77");
});

test("Ram Agri batch qty writes live only in stock.service.js", () => {
  const writers = [];
  for (const file of walkJs(root)) {
    const src = readFileSync(file, "utf8");
    const writesBatch =
      /RamAgriBatch\.(create|insertMany|updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|bulkWrite)/.test(src) ||
      /availableQty:\s*toDecimal128/.test(src);
    if (writesBatch) writers.push(file.slice(root.length + 1));
  }
  assert.deepEqual(writers, ["stock/stock.service.js"]);
});
