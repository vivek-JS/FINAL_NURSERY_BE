import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dealersWithCommission } from "../services/dealerCommission.service.js";
import { buildCommissionSheetPdfHtml } from "../services/commissionSheetPdf.service.js";
import {
  formatCommissionDay,
  formatCommissionDetail,
  formatCommissionDealerList,
  formatCommissionDealerListChunks,
  formatCommissionSummary,
  matchDealerName,
  parseCommissionChoice,
  parseCommissionCommand,
} from "../services/whatsappCommissionParser.service.js";

const dealers = [
  { id: "1", name: "Gurukrupa Sales Mangrual" },
  { id: "2", name: "Patil Nursery" },
  { id: "3", name: "Gurukrupa Nursery" },
];

describe("whatsapp commission command", () => {
  it("reads commission and common spellings, with or without a name", () => {
    assert.deepEqual(parseCommissionCommand("commission"), { name: "" });
    assert.deepEqual(parseCommissionCommand("commision gurukrupa"), { name: "gurukrupa" });
    assert.deepEqual(parseCommissionCommand("commisoin Gurukrupa"), { name: "Gurukrupa" });
    assert.equal(parseCommissionCommand("stock"), null);
  });

  it("matches a dealer name at 80 percent", () => {
    const match = matchDealerName("gurukrupa sales", [
      { id: "1", name: "Gurukrupa Sales Mangrual" },
      { id: "2", name: "Patil Nursery" },
    ]);
    assert.equal(match.dealer?.name, "Gurukrupa Sales Mangrual");
    assert.equal(match.needsChoice, false);

    const close = matchDealerName("gurukrupa", dealers);
    assert.equal(close.needsChoice, true);
    assert.deepEqual(
      close.choices.map((dealer) => dealer.name),
      ["Gurukrupa Nursery", "Gurukrupa Sales Mangrual"]
    );

    const miss = matchDealerName("zzzz dealer", dealers);
    assert.equal(miss.dealer, null);
    assert.equal(miss.needsChoice, false);
  });

  it("leaves out dealers whose commission is 0", () => {
    const rows = dealersWithCommission([
      { name: "Zero Dealer", expectedCommission: 0, actualCommission: 0 },
      { name: "Gurukrupa Sales Mangrual", expectedCommission: 44625, actualCommission: 21200 },
      { name: "Small Dealer", expectedCommission: 100, actualCommission: 0 },
    ]);
    assert.deepEqual(
      rows.map((row) => row.name),
      ["Gurukrupa Sales Mangrual", "Small Dealer"]
    );
  });

  it("formats dates as 1-Oct-2026 and 6-Dec-2026", () => {
    assert.equal(formatCommissionDay("2026-10-01"), "1-Oct-2026");
    assert.equal(formatCommissionDay("2026-12-06"), "6-Dec-2026");
  });

  it("builds the summary, detail message, and PDF question", () => {
    const summary = formatCommissionSummary({
      dealerName: "Gurukrupa Sales Mangrual",
      startDate: "2026-10-01",
      endDate: "2026-12-30",
      expected: 44625,
      actual: 21200,
    });
    assert.match(summary, /1-Oct-2026 to 30-Dec-2026/);
    assert.match(summary, /----------/);
    assert.match(summary, /Expected ₹44,625/);
    assert.match(summary, /Actual ₹21,200/);
    assert.match(summary, /Need detailed\?\n1 Yes\n2 No/);

    const detail = formatCommissionDetail({
      dealerName: "Gurukrupa Sales Mangrual",
      startDate: "2026-10-01",
      endDate: "2026-12-30",
      expected: 44625,
      actual: 21200,
      orders: 32,
      balance: 1500,
    });
    assert.match(detail, /\*Gurukrupa Sales Mangrual\*/);
    assert.match(detail, /----/);
    assert.match(detail, /\*Expected\* ₹44,625/);
    assert.match(detail, /\*Actual\* ₹21,200/);
    assert.match(detail, /\*Orders dispatched\* 32/);
    assert.match(detail, /\*Total balance\* ₹1,500/);
    assert.match(detail, /Need PDF\?\n1 Yes\n2 No/);

    assert.equal(parseCommissionChoice("1"), 1);
    assert.equal(parseCommissionChoice("2"), 2);
    assert.equal(parseCommissionChoice("yes"), 1);
    assert.equal(parseCommissionChoice("no"), 2);
  });

  it("lists dealers with the date range", () => {
    const text = formatCommissionDealerList({
      startDate: "2026-10-01",
      endDate: "2026-12-06",
      dealers: [{ name: "Gurukrupa Sales Mangrual", expectedCommission: 44625, actualCommission: 21200 }],
    });
    assert.match(text, /Commission 1-Oct-2026 to 6-Dec-2026/);
    assert.match(text, /1\) Gurukrupa Sales Mangrual/);
  });

  it("keeps list numbers in order when the dealer list is split", () => {
    const dealers = Array.from({ length: 10 }, (_, index) => ({
      name: `Dealer ${index + 1}`,
      expectedCommission: 1000 - index,
      actualCommission: 0,
    }));
    const chunks = formatCommissionDealerListChunks({
      startDate: "2026-10-01",
      endDate: "2026-12-30",
      dealers,
      chunkSize: 8,
    });
    assert.equal(chunks.length, 2);
    assert.match(chunks[0], /1\) Dealer 1/);
    assert.match(chunks[0], /8\) Dealer 8/);
    assert.match(chunks[1], /9\) Dealer 9/);
    assert.match(chunks[1], /10\) Dealer 10/);
    assert.match(chunks[1], /Reply with the number or name/);
  });

  it("puts the date range on the PDF header", () => {
    const html = buildCommissionSheetPdfHtml({
      dealerName: "Gurukrupa Sales Mangrual",
      period: { startDate: "2026-10-01", endDate: "2026-12-30" },
      rows: [],
      totals: { expectedCommission: 44625, actualCommission: 21200, orders: 32, balanceAmount: 1500 },
    });
    assert.match(html, /1-Oct-2026 to 30-Dec-2026/);
    assert.match(html, /COMMISSION EXPECTED/);
    assert.match(html, /A4 landscape/);
  });
});
