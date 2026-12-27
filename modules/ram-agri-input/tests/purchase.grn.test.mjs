import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "purchase/purchase.service.js"), "utf8");

function fnBody(name) {
  const start = src.indexOf(`export async function ${name}`);
  assert.ok(start >= 0, `${name} missing`);
  const nextExport = src.indexOf("\nexport ", start + 1);
  const nextFn = src.indexOf("\nasync function ", start + 1);
  const nextConst = src.indexOf("\nconst ", start + 1);
  const cuts = [nextExport, nextFn, nextConst].filter((n) => n >= 0);
  const end = cuts.length ? Math.min(...cuts) : undefined;
  return src.slice(start, end);
}

test("PO save does not add stock or post accounts", () => {
  const body = fnBody("confirmPurchaseOrder");
  assert.equal(body.includes("receivePurchaseOrder"), false);
  assert.equal(body.includes("postEntry"), false);
  assert.equal(body.includes("postRamAgriPurchaseAp"), false);
  assert.equal(body.includes('status = "RECEIVED"'), false);
});

test("goods received later posts stock and AP", () => {
  const body = fnBody("receivePurchaseOrderGoods");
  assert.ok(body.includes("receivePurchaseOrder("));
  assert.ok(body.includes("postRamAgriPurchaseAp"));
  assert.ok(body.includes('fresh.status = "RECEIVED"'));
  assert.ok(body.includes("assignPurchaseBatchNos"));
});

test("WhatsApp chat can goods-receive after confirm", () => {
  const core = readFileSync(join(root, "chat/core.js"), "utf8");
  assert.ok(core.includes("receivePurchaseOrderGoods"));
  assert.ok(core.includes("findReceivablePurchaseOrders"));
  assert.ok(core.includes('intent === "RECEIVE"'));
});

test("PO edit blocked after ledger post", () => {
  const body = fnBody("updatePurchaseOrder");
  assert.ok(body.includes("stockPosted"));
  assert.ok(body.includes("accountsPosted"));
  assert.ok(body.includes("editHistory"));
});
