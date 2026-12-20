import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inventorySlipKind,
  nameMatches,
  parseInventorySlip,
  parseProductLine,
} from "../services/inventoryWhatsappSlipParser.service.js";

describe("inventory WhatsApp slip parser", () => {
  it("reads a product line as crop, variety, quantity", () => {
    const line = parseProductLine("tomato hybrid 1,200");
    assert.equal(line.crop, "tomato");
    assert.equal(line.variety, "hybrid");
    assert.equal(line.qty, 1200);
    assert.equal(parseProductLine("papya gavrani 20").variety, "gavrani");
  });

  it("tells sell return from sell, and purchase return from purchase", () => {
    assert.equal(inventorySlipKind("विक्री परत"), "sell_return");
    assert.equal(inventorySlipKind("Sell"), "sell");
    assert.equal(inventorySlipKind("खरेदी परत"), "purchase_return");
    assert.equal(inventorySlipKind("Purchase"), "purchase");
    assert.equal(inventorySlipKind("कृषी ऑर्डर"), "seed");
    assert.equal(inventorySlipKind("स्टॉक"), "stock");
  });

  it("reads a seed order without rate, delivery, or a booker", () => {
    const slip = parseInventorySlip(`कृषी ऑर्डर
9876543210
vivek
jalgaon bhuswal wanjola
tomato hybrid 1200
papya gavrani 20`);
    assert.equal(slip.ok, true);
    assert.equal(slip.kind, "seed");
    assert.equal(slip.mobile, "9876543210");
    assert.equal(slip.name, "vivek");
    assert.equal(slip.district, "jalgaon");
    assert.equal(slip.taluka, "bhuswal");
    assert.equal(slip.village, "wanjola");
    assert.equal(slip.lines.length, 2);
    assert.equal(slip.lines[1].qty, 20);
  });

  it("reads purchase, sell, and returns as a party plus product lines", () => {
    const purchase = parseInventorySlip("खरेदी\nrama seeds\ntomato hybrid 100");
    assert.equal(purchase.ok, true);
    assert.equal(purchase.party, "rama seeds");
    assert.equal(purchase.lines[0].qty, 100);
    assert.equal(purchase.lines[0].rate, null);

    const rated = parseInventorySlip("खरेदी\nrama seeds\ntomato hybrid 100 450\npapya gavrani 20 180");
    assert.equal(rated.party, "rama seeds");
    assert.equal(rated.lines[0].qty, 100);
    assert.equal(rated.lines[0].rate, 450);
    assert.equal(rated.lines[1].variety, "gavrani");
    assert.equal(rated.lines[1].rate, 180);

    const sellRated = parseInventorySlip("विक्री\nkrushi kendra\ntomato hybrid 50 420");
    assert.equal(sellRated.kind, "sell");
    assert.equal(sellRated.lines[0].rate, 420);

    const sell = parseInventorySlip("Sell\nkrushi kendra\ntomato hybrid 50");
    assert.equal(sell.kind, "sell");
    assert.equal(sell.party, "krushi kendra");

    const back = parseInventorySlip("विक्री परत\n9876543210\ntomato hybrid 10");
    assert.equal(back.kind, "sell_return");
    assert.equal(back.party, "9876543210");

    const po = parseInventorySlip("Purchase return\nPO-123\ntomato hybrid 10");
    assert.equal(po.kind, "purchase_return");
    assert.equal(po.party, "PO-123");
  });

  it("reads a stock question with no quantity", () => {
    const slip = parseInventorySlip("स्टॉक\ntomato hybrid");
    assert.equal(slip.ok, true);
    assert.equal(slip.kind, "stock");
    assert.equal(slip.lines[0].crop, "tomato");
    assert.equal(slip.lines[0].variety, "hybrid");
    assert.equal(slip.lines[0].qty, null);
  });

  it("matches papya to papaya and ignores a short fragment", () => {
    assert.equal(nameMatches("papya", "Papaya"), true);
    assert.equal(nameMatches("hybrid", "Hybrid"), true);
    assert.equal(nameMatches("to", "tomato"), false);
  });
});
