import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultCodeFromName,
  matchCategories,
  parseAmountOnly,
  parseChoiceIndex,
  parseBareCategory,
  parseCreateCategory,
  parseExpenseLine,
  parseListCategories,
  parseReport,
  parseZeroExpense,
} from "../services/folioExpenseParser.service.js";

const categories = [
  { name: "Petrol", code: "P" },
  { name: "Cab", code: "C" },
  { name: "Communications", code: "CM" },
  { name: "House", code: "H" },
];

test("create cat takes a name and an optional short code", () => {
  assert.deepEqual(parseCreateCategory("create cat Petrol P"), { name: "Petrol", code: "P" });
  assert.deepEqual(parseCreateCategory("create category Communications CM"), {
    name: "Communications",
    code: "CM",
  });
  assert.deepEqual(parseCreateCategory("create cat Petrol"), { name: "Petrol", code: "" });
  assert.deepEqual(parseCreateCategory("cat Vivek"), { name: "Vivek", code: "" });
  assert.deepEqual(parseCreateCategory("cat Vivek V"), { name: "Vivek", code: "V" });
  assert.equal(defaultCodeFromName("Petrol"), "P");
  assert.equal(parseCreateCategory("P 400"), null);
  assert.equal(parseCreateCategory("F 300 blinkit"), null);
  assert.equal(parseBareCategory("Cat"), true);
  assert.equal(parseBareCategory("create cat"), true);
  assert.equal(parseBareCategory("cat Gadgets"), false);
  assert.deepEqual(parseZeroExpense("G 0 test"), { token: "G", note: "test" });
  assert.deepEqual(parseZeroExpense("G 0 viv"), { token: "G", note: "viv" });
  assert.equal(parseExpenseLine("G 0 test"), null);
});

test("expense line is a short code, an amount, and an optional note", () => {
  assert.deepEqual(parseExpenseLine("P 400"), { token: "P", amount: 400, note: "" });
  assert.deepEqual(parseExpenseLine("F 300 blinkit"), {
    token: "F",
    amount: 300,
    note: "blinkit",
  });
  assert.deepEqual(parseExpenseLine("p 400 shrutin petrol"), {
    token: "p",
    amount: 400,
    note: "shrutin petrol",
  });
  assert.deepEqual(parseReport("report"), { pdf: false, month: "" });
  assert.deepEqual(parseReport("pdf"), { pdf: true, month: "" });
  assert.deepEqual(parseReport("report pdf"), { pdf: true, month: "" });
  assert.deepEqual(parseReport("report december"), { pdf: false, monthIndex: 11 });
  assert.deepEqual(parseReport("report pdf december"), { pdf: true, monthIndex: 11 });
  assert.equal(parseReport("F 300 blinkit"), null);
  assert.equal(parseListCategories("all"), true);
  assert.equal(parseListCategories("list cat"), true);
  assert.equal(parseListCategories("list"), true);
  assert.equal(parseListCategories("F 300 blinkit"), false);
  assert.equal(parseExpenseLine("hello there"), null);
  assert.equal(parseAmountOnly("300"), 300);
  assert.equal(parseAmountOnly("P 300"), null);
  assert.equal(parseChoiceIndex("1"), 1);
  assert.equal(parseChoiceIndex("300"), null);
});

test("exact short code wins over a longer prefix", () => {
  assert.deepEqual(
    matchCategories("P", categories).map((row) => row.code),
    ["P"]
  );
  assert.deepEqual(
    matchCategories("c", categories).map((row) => row.code),
    ["C"]
  );
  assert.deepEqual(
    matchCategories("Co", categories).map((row) => row.name),
    ["Communications"]
  );
  const ambiguous = [
    { name: "Cab", code: "CA" },
    { name: "Communications", code: "CM" },
  ];
  assert.deepEqual(
    matchCategories("C", ambiguous).map((row) => row.code),
    ["CA", "CM"]
  );
  assert.deepEqual(matchCategories("D", categories), []);
});
