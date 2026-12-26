import test from "node:test";
import assert from "node:assert/strict";
import { parseDirectDispatchLoad, splitSowingMenuReply } from "../services/secondaryHardeningDispatch/parser.js";
import { formatActiveSowingsStockReply } from "../services/secondaryHardeningDispatch/logic.js";
import {
  formatCavitySowingList,
  formatGhSowingTitle,
  formatPandurangSowingLine,
  formatSowingChangeLine,
  formatSowingChangeList,
  formatStockSowingLine,
  formatSlipFillPaste,
  formatVarietyChangeAsk,
  slipChoiceVarieties,
  slipChoiceFooter,
  SLIP_SOWING_CHOICE_FOOTER,
} from "../services/secondaryHardeningDispatch/slipText.js";

test("sowing change list highlights the date and the quantity", () => {
  const text = formatSowingChangeList("1520", [
    { name: "", date: "19/11", available: 64000 },
    { name: "Old as on 09/12", date: "9/12", available: 21500 },
    { name: "Fresh as on 10/12", date: "10/12", available: 11000 },
  ]);
  assert.equal(
    text,
    [
      "TID 1520",
      "सोइंग निवडा",
      "1) *19/11* —> *64,000*",
      "2) *Old as on 09/12* —> *21,500*",
      "3) *Fresh as on 10/12* —> *11,000*",
      "",
      "26/11 1000  06/12 4000",
    ].join("\n")
  );
  assert.equal(formatSowingChangeLine(4, { name: "", date: "1/12", available: 10000 }), "4) *1/12* —> *10,000*");
  assert.doesNotMatch(text, /Watermelon|left/);
});

test("two varieties are asked before the sowing list", () => {
  const text = formatVarietyChangeAsk("INSTANT-5121", [
    { plant: "Papaya", variety: "Taiwan" },
    { plant: "Watermelon", variety: "SImbha" },
  ]);
  assert.match(text, /कोणती variety\?/);
  assert.match(text, /1\) Papaya · Taiwan/);
  assert.match(text, /2\) Watermelon · SImbha/);
  assert.equal(
    SLIP_SOWING_CHOICE_FOOTER,
    "1 वरील sowing ने गाडी भरा\n2 sowing निवडा\n3 copy paste"
  );
  assert.match(slipChoiceFooter({ canEmpty: true }), /4 गाडी खाली करणे/);
});

test("sowing list is cavity-wise, numbered, and a single banana format sits at the bottom", () => {
  const text = formatCavitySowingList(
    "1524",
    [
      {
        cavity: "45 Cavity",
        crop: "Papaya · W-46",
        label: "1) W-46 *28/11* — बाकी *6,960*",
      },
      {
        cavity: "45 Cavity",
        crop: "Papaya · Vikram 77",
        label: "2) *30/11* — बाकी *4,896*",
      },
      {
        cavity: "126 Cavity",
        crop: "Watermelon · Impact",
        label: "3) *27/11* — बाकी *73,530*",
      },
    ],
    { bananaQty: 7700 }
  );
  assert.equal(
    text,
    [
      "TID 1524",
      "सोइंग निवडा",
      "",
      "*45 Cavity*",
      "Papaya · W-46",
      "1) W-46 *28/11* — बाकी *6,960*",
      "------",
      "",
      "*45 Cavity*",
      "Papaya · Vikram 77",
      "2) *30/11* — बाकी *4,896*",
      "------",
      "",
      "*126 Cavity*",
      "Watermelon · Impact",
      "3) *27/11* — बाकी *73,530*",
      "",
      "------",
      "पुरंदर 1233 11999",
    ].join("\n")
  );
  const pandurang = formatCavitySowingList("1524", [
    {
      index: 11,
      cavity: "45 Cavity",
      crop: "Papaya · Pandurang",
      displayName: "Fresh",
      displayDate: "24/11",
      available: 14000,
      pieces: [{ cavityName: "45 Cavity", crates: 6, plants: 270 }],
      label: "ignored",
    },
  ]);
  assert.match(pandurang, /^[\s\S]*Pandurang$/m);
  assert.doesNotMatch(pandurang, /Papaya · Pandurang/);
  assert.match(
    pandurang,
    /Pandurang\n\*6 crates\*\n0 loose plants\n------\n\*Total 6 crates\*\n------\n\*270 plants\*\n------\n11\) Fresh \*24\/11\* —> \*14,000\*/
  );
  assert.doesNotMatch(pandurang, /Pandurang-/);
  assert.doesNotMatch(pandurang, /14,000\*\n\*/);
  assert.equal(formatGhSowingTitle("26/11"), "GH-26/11");
  assert.equal(formatGhSowingTitle(""), "GH");
  assert.equal(
    formatPandurangSowingLine(12, { name: "GH-26/11", date: "26/11", available: 18120 }),
    "12) *GH-26/11* —> *18,120*"
  );
  const gh15Vehicle = formatCavitySowingList("1540", [
    {
      index: 3,
      cavity: "45 Cavity",
      crop: "Papaya · GH15",
      displayName: "GH ready",
      displayDate: "",
      available: 13000,
      pieces: [{ cavityName: "45 Cavity", crates: 10, plants: 450 }],
    },
    {
      index: 4,
      cavity: "45 Cavity",
      crop: "Papaya · GH15",
      displayName: "GH-4/12",
      displayDate: "4/12",
      available: 8000,
    },
  ]);
  assert.match(gh15Vehicle, /^[\s\S]*Pandurang$/m);
  assert.doesNotMatch(gh15Vehicle, /Papaya · GH15/);
  assert.match(gh15Vehicle, /3\) \*GH ready\* —> \*13,000\*/);
  assert.match(gh15Vehicle, /4\) \*GH-4\/12\* —> \*8,000\*/);
  assert.equal(
    formatPandurangSowingLine(12, { name: "", date: "4/12", available: 214 }),
    "12) *4/12* —> *214*"
  );
  assert.equal(
    formatPandurangSowingLine(14, { name: "Regular RB", date: "24/11", available: 10499 }),
    "14) Regular RB *24/11* —> *10,499*"
  );
  const w46 = formatCavitySowingList("1524", [
    {
      cavity: "60 Cavity",
      crop: "Papaya · W-46",
      label: "1) *28/11* —> *6,960*",
      pieces: [
        { cavityName: "60 Cavity", crates: 21, plants: 1260 },
        { cavityName: "60 Cavity", crates: 1, plants: 10 },
      ],
    },
    {
      cavity: "60 Cavity",
      crop: "Papaya · W-46",
      label: "2) *28/11* —> *9,180*",
      pieces: [
        { cavityName: "60 Cavity", crates: 21, plants: 1260 },
        { cavityName: "60 Cavity", crates: 1, plants: 10 },
      ],
    },
  ]);
  assert.match(
    w46,
    /Papaya · W-46\n\*21 crates\*\n10 loose plants\n------\n\*Total 22 crates\*\n------\n\*1,270 plants\*\n------\n1\) \*28\/11\* —> \*6,960\*\n2\) \*28\/11\* —> \*9,180\*/
  );
  assert.doesNotMatch(w46, /6,960\*\n\*/);
  const done = formatCavitySowingList("1524", [
    { cavity: "60 Cavity", crop: "Papaya · W-46", label: "1) *28/11* —> *6,960*" },
    { filled: true, cavity: "126 Cavity", crop: "Watermelon · Impact" },
  ]);
  assert.match(done, /Papaya · W-46\n1\) \*28\/11\* —> \*6,960\*/);
  assert.match(done, /Watermelon · Impact\nभरले/);
  const partialImpact = formatCavitySowingList("1524", [
    {
      cavity: "126 Cavity",
      crop: "Watermelon · Impact",
      label: "3) *27/11* —> *91,530*",
      loaded: 2400,
    },
  ]);
  assert.match(partialImpact, /Watermelon · Impact\nभरले \*2,400\*\n3\) \*27\/11\*/);
  const plain = formatCavitySowingList("1524", [{ cavity: "45 Cavity", crop: "Papaya · W-46", label: "1) *28/11* — बाकी *1,270*" }]);
  assert.match(plain, /\n------$/);
  assert.doesNotMatch(plain, /2-3000 4-500/);
  assert.doesNotMatch(plain, /2 3 4-5000/);
  assert.doesNotMatch(plain, /1 5 4 13/);
  assert.doesNotMatch(plain, /पुरंदर 1233/);
  const withNeed = formatCavitySowingList(
    "1536",
    [{ cavity: "60 Cavity", crop: "Papaya · Pandurang", label: "1) *3/11* —> *34,416*" }],
    { needLine: "Papaya · Pandurang — *4,300*" }
  );
  assert.match(withNeed, /^TID 1536\nPapaya · Pandurang — \*4,300\*\nसोइंग निवडा/);
});

test("number reply and the banana line fill together", () => {
  const split = splitSowingMenuReply("2-3000 4-500\nपुरंदर 1233 11999", { maxIndex: 20 });
  assert.deepEqual(split.pick.picks, [
    { index: 2, qty: 3000 },
    { index: 4, qty: 500 },
  ]);
  assert.equal(split.loadLines.length, 1);
  assert.equal(split.loadLines[0].shed, "पुरंदर");
  assert.equal(split.loadLines[0].batchNumber, "RB 1233");
  assert.equal(split.loadLines[0].qty, 11999);

  const sameLine = splitSowingMenuReply("2 3 4-5000 पुरंदर 1233 11999", { maxIndex: 20 });
  assert.deepEqual(sameLine.pick.picks, [
    { index: 2, qty: null },
    { index: 3, qty: null },
    { index: 4, qty: 5000 },
  ]);
  assert.equal(sameLine.loadLines[0].batchNumber, "RB 1233");
});

test("reply 1 keeps a linked sowing and still pre-fills varieties with none", () => {
  const sowings = new Map([["p1\0w46", [{ label: "28/11", plants: 1270 }]]]);
  const rows = slipChoiceVarieties(
    [
      { plantId: "p1", subTypeId: "w46", name: "Papaya -> W-46", quantity: 1270, crates: [{ plantCount: 1270, crateDetails: [{ crateCount: 21, plantCount: 1260 }] }] },
      { plantId: "p2", subTypeId: "impact", name: "Watermelon -> Impact", quantity: 18000 },
      { name: "Banana -> G9", quantity: 7700 },
    ],
    sowings
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dateIso, "2026-11-28");
  assert.equal(rows[1].variety, "Impact");
  assert.equal(rows[1].dateIso, "");
  assert.equal(rows[1].qty, 18000);
});

test("copy-paste fill keeps a linked sowing and leaves the rest for the system to add", () => {
  const text = formatSlipFillPaste("1524", [
    { plant: "Papaya", variety: "W-46", qty: 1270, dateIso: "2026-11-28" },
    { plant: "Watermelon", variety: "Impact", qty: 18000, dateIso: "" },
    { plant: "Papaya", variety: "Vikram 77", qty: 180, dateIso: "" },
    { plant: "Papaya", variety: "Pandurang", qty: 270, dateIso: "" },
    { plant: "Banana", variety: "G9", qty: 7700, dateIso: "" },
  ]);
  assert.equal(
    text,
    [
      "D 1524",
      "W-46 28/11 1270",
      "------",
      "Impact 18000",
      "------",
      "Vikram-77 180",
      "------",
      "Pandurang 270",
    ].join("\n")
  );
  const parsed = parseDirectDispatchLoad(text);
  assert.equal(parsed.kind, "load");
  assert.equal(parsed.transportId, "1524");
  assert.equal(parsed.lines.length, 4);
  assert.equal(parsed.lines[0].variety, "W-46");
  assert.equal(parsed.lines[0].picks[0].kind, "date");
  assert.equal(parsed.lines[0].picks[0].dateIso, "2026-11-28");
  assert.equal(parsed.lines[0].picks[0].qty, 1270);
  assert.equal(parsed.lines[1].variety, "Impact");
  assert.equal(parsed.lines[1].picks[0].kind, "fifo");
  assert.equal(parsed.lines[2].variety, "Vikram-77");
  assert.equal(parsed.lines[1].picks[0].qty, 18000);
  assert.equal(parsed.lines[2].picks[0].kind, "fifo");
  assert.equal(parsed.lines[2].picks[0].qty, 180);
  assert.equal(parsed.lines[3].variety, "Pandurang");
  assert.equal(parsed.lines[3].picks[0].qty, 270);
});

test("stock list: dated unnamed row is sowing, shows sowed + remaining", () => {
  assert.equal(
    formatStockSowingLine(2, { name: "", date: "23/11", available: 9425, sowed: 12000 }),
    "2) sowing *23/11* —> sowed *12,000* · उरले *9,425*"
  );
  assert.equal(
    formatStockSowingLine(3, { name: "Fresh", date: "12/12", available: 47500, sowed: 50000 }),
    "3) Fresh *12/12* —> sowed *50,000* · उरले *47,500*"
  );
  assert.equal(
    formatStockSowingLine(1, { name: "Old/June", date: "12/12", available: 3375 }),
    "1) Old/June *12/12* —> उरले *3,375*"
  );
});

test("standalone Sowing <variety> stock list matches TID sowing format", () => {
  const text = formatActiveSowingsStockReply(
    { plant: "", variety: "15no" },
    [
      { plantName: "Papaya", subtypeName: "GH15", sowingName: "Fresh", sowingDate: "24-11-2026", available: 18120, sowed: 20000 },
      { plantName: "Papaya", subtypeName: "GH15", sowingName: "", sowingDate: "04-12-2026", available: 13000, sowed: 13000 },
      { plantName: "Papaya", subtypeName: "GH15", sowingName: "Upcoming", sowingDate: "08-12-2026", available: 0, sowed: 5000 },
      { plantName: "Papaya", subtypeName: "GH15", sowingName: "", sowingDate: "10-12-2026", available: 17000, sowed: 18000 },
    ]
  );
  assert.equal(
    text,
    [
      "Papaya · GH15",
      "1) *GH-24/11* —> sowed *20,000* · उरले *18,120*",
      "2) *GH-4/12* —> sowed *13,000* · उरले *13,000*",
      "3) *GH-10/12* —> sowed *18,000* · उरले *17,000*",
      "",
      "एकूण sowed *51,000* · उरले *48,120*",
      "set: 2-8000",
    ].join("\n")
  );
  assert.doesNotMatch(text, /📦|SR2026|left/);
});
