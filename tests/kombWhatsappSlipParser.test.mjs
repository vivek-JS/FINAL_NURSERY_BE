import test from "node:test";
import assert from "node:assert/strict";
import {
  formatKombOfficeSlip,
  matchPapayaSubtype,
  parseKombWhatsappMessage,
} from "../services/kombWhatsappSlipParser.service.js";

const papaya = {
  name: "Papaya",
  subtypes: [
    { _id: "tw", name: "Taiwan" },
    { _id: "gh", name: "GH Taiwan" },
    { _id: "noor", name: "15 Noor" },
    { _id: "pan", name: "Pandurang" },
    { _id: "w", name: "W-46" },
  ],
};

test("komb accepts English or Marathi, variety then quantity, and optional ready days", () => {
  const w46 = parseKombWhatsappMessage("komb w46 5000");
  assert.equal(w46.kind, "short");
  assert.equal(w46.lines[0].varietyKey, "w46");
  assert.equal(w46.lines[0].plants, 5000);
  assert.equal(w46.lines[0].readyDays, 30);
  assert.equal(w46.lines[0].readyDaysGiven, false);

  const dashed = parseKombWhatsappMessage("komb w-46 5,000 5");
  assert.equal(dashed.lines[0].varietyKey, "w46");
  assert.equal(dashed.lines[0].plants, 5000);
  assert.equal(dashed.lines[0].readyDays, 5);
  assert.equal(dashed.lines[0].readyDaysGiven, true);

  const marathi = parseKombWhatsappMessage("कोंब 15 noor 2000");
  assert.equal(marathi.lines[0].varietyKey, "15noor");
  assert.equal(marathi.lines[0].plants, 2000);
  assert.equal(marathi.lines[0].readyDays, 30);

  const qtyFirst = parseKombWhatsappMessage("komb 5000 taiwan");
  assert.equal(qtyFirst.lines[0].varietyKey, "taiwan");
  assert.equal(qtyFirst.lines[0].plants, 5000);

  const qtyThenDays = parseKombWhatsappMessage("komb 5000 w-46 5");
  assert.equal(qtyThenDays.lines[0].varietyKey, "w46");
  assert.equal(qtyThenDays.lines[0].plants, 5000);
  assert.equal(qtyThenDays.lines[0].readyDays, 5);

  const marathiVariety = parseKombWhatsappMessage("कोंब तायवान ५०००\nkomb पांडुरंग 800 5");
  assert.equal(marathiVariety.lines[0].varietyKey, "taiwan");
  assert.equal(parseKombWhatsappMessage("कोंब तैवान 5000").lines[0].varietyKey, "taiwan");
  assert.equal(marathiVariety.lines[0].plants, 5000);
  assert.equal(marathiVariety.lines[1].varietyKey, "pandurang");
  assert.equal(marathiVariety.lines[1].readyDays, 5);

  const daysWord = parseKombWhatsappMessage("komb pandurang 1270 30 days");
  assert.equal(daysWord.lines[0].varietyKey, "pandurang");
  assert.equal(daysWord.lines[0].plants, 1270);
  assert.equal(daysWord.lines[0].readyDays, 30);

  const spelled = parseKombWhatsappMessage("KOMB W 46 1,270 0");
  assert.equal(spelled.lines[0].plants, 1270);
  assert.equal(spelled.lines[0].readyDays, 0);
});

test("a komb line without a papaya variety is not a sowing", () => {
  const parsed = parseKombWhatsappMessage("komb 500 4");
  assert.equal(parsed.kind, "short");
  assert.equal(parsed.lines[0].error, "variety");
  assert.equal(parseKombWhatsappMessage("komb").lines.length, 0);
});

test("several varieties can share one message", () => {
  const parsed = parseKombWhatsappMessage("komb w46 5000\nkomb taiwan 2000 5\nकोंब pandurang 1270");
  assert.equal(parsed.lines.length, 3);
  assert.equal(parsed.lines[0].varietyKey, "w46");
  assert.equal(parsed.lines[1].varietyKey, "taiwan");
  assert.equal(parsed.lines[1].readyDays, 5);
  assert.equal(parsed.lines[2].varietyKey, "pandurang");
});

test("the office slip is one block per variety", () => {
  const parsed = parseKombWhatsappMessage(`दिनांक –11/12/26
कोंब निघाली - 1,270 Papaya W-46
तयार दिवस - 30

दिनांक –11/12/26
कोंब निघाली - 5,000 Papaya Taiwan
तयार दिवस - 5`);
  assert.equal(parsed.kind, "slip");
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].sowDate, "2026-12-11");
  assert.equal(parsed.lines[0].plants, 1270);
  assert.equal(parsed.lines[0].varietyKey, "w46");
  assert.equal(parsed.lines[0].readyDays, 30);
  assert.equal(parsed.lines[1].varietyKey, "taiwan");
  assert.equal(parsed.lines[1].plants, 5000);
  assert.equal(parsed.lines[1].readyDays, 5);
});

test("a slip with no ready-day line is 30 days", () => {
  const parsed = parseKombWhatsappMessage("कोंब निघाली - 800 Papaya 15 Noor");
  assert.equal(parsed.kind, "slip");
  assert.equal(parsed.lines[0].varietyKey, "15noor");
  assert.equal(parsed.lines[0].plants, 800);
  assert.equal(parsed.lines[0].readyDays, 30);
  assert.equal(parsed.lines[0].sowDate, null);
});

test("sowing-group papaya lines are not komb", () => {
  assert.equal(
    parseKombWhatsappMessage(`दिनाक - 17/12/26
Vikram 77 - 23400`),
    null
  );
  assert.equal(
    parseKombWhatsappMessage(`दिनाक - 16/12/26
15 नंबर - 61,200
W46  - 7800`),
    null
  );
});

test("vehicle load text is left alone", () => {
  assert.equal(parseKombWhatsappMessage("return 1479 प्रचंड 2000"), null);
  assert.equal(parseKombWhatsappMessage("W-46 28/11 1270"), null);
  assert.equal(parseKombWhatsappMessage("load 1524 Pandurang 270"), null);
});

test("the copied slip uses d/m/yy, the count, and ready days", () => {
  const text = formatKombOfficeSlip({
    sowDate: "2026-12-11",
    plantName: "Papaya",
    subtypeName: "W-46",
    plants: 1270,
    readyDays: 30,
  });
  assert.equal(text, "दिनांक –11/12/26\nकोंब निघाली - 1,270 Papaya W-46\nतयार दिवस - 30");
});

test("komb matches papaya varieties and prefers Taiwan over GH Taiwan", () => {
  assert.equal(matchPapayaSubtype([papaya], "taiwan").subtype.name, "Taiwan");
  assert.equal(matchPapayaSubtype([papaya], "w46").subtype.name, "W-46");
  assert.equal(matchPapayaSubtype([papaya], "15noor").subtype.name, "15 Noor");
  assert.equal(matchPapayaSubtype([papaya], "pandurang").subtype.name, "Pandurang");
  assert.equal(matchPapayaSubtype([{ name: "Watermelon", subtypes: [{ name: "Taiwan" }] }], "taiwan"), null);
});
