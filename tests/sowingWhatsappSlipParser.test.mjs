import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikeSowingSlipMessage,
  parseSowingSlipRegex,
  parseSowingSlipWithCatalog,
} from "../services/sowingWhatsappSlipParser.service.js";

const SAMPLE_WITH_TOTAL = `दिनांक 23/11/26
1) टरबूज- 8820 गणराज (8.5 pkt)
2) टरबूज- 10710 भुजंग (10 pkt)
3) खरबूज -34272 हनी
   (18.5 pkt

लेडीज़- 8
Gents-03
स्टार्ट टाइम-2:10
स्टॉप टाइम -2:45
आज टोटल 19530सोईंग झाली`;

const SAMPLE_WITHOUT_SOWING_WORD = `दिनांक 11/11/26
1) टरबूज - 18900 शेरशहा (18पाकिट)
2)टरबूज - 12600 भुजंग (12 पाकिट)
3)टरबूज - 10080 सिंभा ( 20000सीड्स चे अर्धे  पाकीट
4) टरबूज -65520 प्रचंड (60पाकीट
 
लेडिज -11
Gents- 2
स्टार्ट टाईम -11:50
स्टाॅप टाईम -2:50`;

const CATALOG = [
  {
    _id: "p-wm",
    name: "Watermelon",
    subtypes: [
      { _id: "s-ganraj", name: "Ganraj", plantReadyDays: 18 },
      { _id: "s-bhujang", name: "Bhujang", plantReadyDays: 18 },
      { _id: "s-shershah", name: "Shershah", plantReadyDays: 18 },
      { _id: "s-simbha", name: "Simbha", plantReadyDays: 18 },
      { _id: "s-prachand", name: "Prachand", plantReadyDays: 18 },
    ],
  },
  {
    _id: "p-mm",
    name: "Muskmelon",
    subtypes: [{ _id: "s-honey", name: "Honey", plantReadyDays: 18 }],
  },
];

test("looksLikeSowingSlipMessage identifies both slips and ignores chat", () => {
  assert.equal(looksLikeSowingSlipMessage(SAMPLE_WITH_TOTAL), true);
  assert.equal(looksLikeSowingSlipMessage(SAMPLE_WITHOUT_SOWING_WORD), true);
  assert.equal(looksLikeSowingSlipMessage("ok sir"), false);
  assert.equal(looksLikeSowingSlipMessage("आज टरबूज लावायचे का?"), false);
});

test("parseSowingSlipRegex parses wrapped packets, labour, times, and total", () => {
  const res = parseSowingSlipRegex(SAMPLE_WITH_TOTAL);
  assert.equal(res.sowDate, "2026-11-23");
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].plantsSowed, 8820);
  assert.equal(res.items[0].packetsUsed, 8.5);
  assert.equal(res.items[2].plantsSowed, 34272);
  assert.equal(res.items[2].packetsUsed, 18.5);
  assert.equal(res.laboursLadies, 8);
  assert.equal(res.laboursGents, 3);
  assert.equal(res.machineStartTime, "14:10");
  assert.equal(res.machineEndTime, "14:45");
  assert.equal(res.reportedTotal, 19530);
  assert.equal(res.calculatedTotal, 53802);
});

test("parseSowingSlipWithCatalog handles slip without सोईंग केली and अर्धे पाकीट", async () => {
  const res = await parseSowingSlipWithCatalog(SAMPLE_WITHOUT_SOWING_WORD, CATALOG, {
    useAiFallback: false,
  });
  assert.equal(res.sowDate, "2026-11-11");
  assert.equal(res.items.length, 4);
  assert.equal(res.items[0].subtypeId, "s-shershah");
  assert.equal(res.items[0].packetsUsed, 18);
  assert.equal(res.items[1].subtypeId, "s-bhujang");
  assert.equal(res.items[1].packetsUsed, 12);
  assert.equal(res.items[2].subtypeId, "s-simbha");
  assert.equal(res.items[2].packetsUsed, 0.5);
  assert.equal(res.items[3].subtypeId, "s-prachand");
  assert.equal(res.items[3].packetsUsed, 60);
  assert.equal(res.laboursLadies, 11);
  assert.equal(res.laboursGents, 2);
  assert.equal(res.machineStartTime, "11:50");
  assert.equal(res.machineEndTime, "14:50");
  assert.equal(res.calculatedTotal, 107100);
});

const DEC1_SAMPLE = `दिनांक 1/12/26
1) टरबूज- 51282 मॅक्स (20000 सीड्स चे 1व 10000 सीड्स चे 3 pkt)
2) टरबूज- 11844 भुजंग (11 pkt)
3) टरबूज - 11340 सिंभा 
    (20000 सिड्स चे अर्धे पाकिट 
4) खरबूज -19908 लायलपुर
   (10000 सीड्स चे 2 pkt

लेडीज़- 8
Gents-02
स्टार्ट टाइम-2:30
स्टॉप टाइम -4:45.
आज टोटल टरबूज - 74466
खरबूज - 19908 सोईंग झाली`;

const PAPAYA = {
  _id: "p-pap",
  name: "Papaya",
  subtypes: [
    { _id: "s-w46", name: "W-46", plantReadyDays: 30 },
    { _id: "s-pan", name: "Pandurang", plantReadyDays: 30 },
    { _id: "s-vik", name: "Vikram 77", plantReadyDays: 30 },
    { _id: "s-sup", name: "Superson", plantReadyDays: 30 },
  ],
};

test("papaya sowing line with crop, qty, then 15 नंबर is a slip", async () => {
  const text = `दिनाक - 22/12/26
पपई सोविंग - 60,720  15 नंबर`;
  assert.equal(looksLikeSowingSlipMessage(text), true);
  const parsed = parseSowingSlipRegex(text);
  assert.equal(parsed.sowDate, "2026-12-22");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].rawCrop, "papaya");
  assert.equal(parsed.items[0].rawVariety, "Pandurang");
  assert.equal(parsed.items[0].plantsSowed, 60720);

  const resolved = await parseSowingSlipWithCatalog(text, [PAPAYA], { useAiFallback: false });
  assert.equal(resolved.items[0].plantName, "Papaya");
  assert.equal(resolved.items[0].subtypeName, "Pandurang");
  assert.equal(resolved.items[0].subtypeId, "s-pan");
  assert.equal(resolved.items[0].plantsSowed, 60720);
});

test("papaya sowing line विक्रम 77 maps to Vikram 77", async () => {
  const text = `दिनाक - 24/12/26
पपई सोविंग - 28,740 विक्रम 77`;
  assert.equal(looksLikeSowingSlipMessage(text), true);
  const parsed = parseSowingSlipRegex(text);
  assert.equal(parsed.sowDate, "2026-12-24");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].rawCrop, "papaya");
  assert.equal(parsed.items[0].rawVariety, "Vikram 77");
  assert.equal(parsed.items[0].plantsSowed, 28740);

  const resolved = await parseSowingSlipWithCatalog(text, [PAPAYA], { useAiFallback: false });
  assert.equal(resolved.items[0].plantName, "Papaya");
  assert.equal(resolved.items[0].subtypeName, "Vikram 77");
  assert.equal(resolved.items[0].subtypeId, "s-vik");
  assert.equal(resolved.items[0].plantsSowed, 28740);
});

test("papaya sowing line सुपरसन maps to Superson", async () => {
  const text = `दिनाक - 23/12/26
पपई सोविंग - 17,100 सुपरसन`;
  assert.equal(looksLikeSowingSlipMessage(text), true);
  const parsed = parseSowingSlipRegex(text);
  assert.equal(parsed.sowDate, "2026-12-23");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].rawCrop, "papaya");
  assert.equal(parsed.items[0].rawVariety, "Superson");
  assert.equal(parsed.items[0].plantsSowed, 17100);

  const resolved = await parseSowingSlipWithCatalog(text, [PAPAYA], { useAiFallback: false });
  assert.equal(resolved.items[0].plantName, "Papaya");
  assert.equal(resolved.items[0].subtypeName, "Superson");
  assert.equal(resolved.items[0].subtypeId, "s-sup");
  assert.equal(resolved.items[0].plantsSowed, 17100);
});

test("sowing-group papaya lines take Vikram 77, 15 नंबर as Pandurang, and W46", async () => {
  const vikram = await parseSowingSlipWithCatalog(
    `दिनाक - 17/12/26
Vikram 77 - 23400`,
    [PAPAYA],
    { useAiFallback: false }
  );
  assert.equal(vikram.sowDate, "2026-12-17");
  assert.equal(vikram.items.length, 1);
  assert.equal(vikram.items[0].plantName, "Papaya");
  assert.equal(vikram.items[0].subtypeName, "Vikram 77");
  assert.equal(vikram.items[0].subtypeId, "s-vik");
  assert.equal(vikram.items[0].plantsSowed, 23400);

  const both = await parseSowingSlipWithCatalog(
    `दिनाक - 16/12/26
15 नंबर - 61,200
W46  - 7800`,
    [PAPAYA],
    { useAiFallback: false }
  );
  assert.equal(both.sowDate, "2026-12-16");
  assert.equal(both.items[0].subtypeName, "Pandurang");
  assert.equal(both.items[0].plantsSowed, 61200);
  assert.equal(both.items[1].subtypeName, "W-46");
  assert.equal(both.items[1].plantsSowed, 7800);

  const spaced = await parseSowingSlipWithCatalog(
    `दिनाक - 18/12/26
W 46 - 13440`,
    [PAPAYA],
    { useAiFallback: false }
  );
  assert.equal(spaced.sowDate, "2026-12-18");
  assert.equal(spaced.items[0].subtypeId, "s-w46");
  assert.equal(spaced.items[0].plantsSowed, 13440);
});

test("1 Dec slip counts the packet before व and keeps half a packet", () => {
  const res = parseSowingSlipRegex(DEC1_SAMPLE);
  assert.equal(res.sowDate, "2026-12-01");
  assert.equal(res.items.length, 4);
  assert.equal(res.items[0].plantsSowed, 51282);
  assert.equal(res.items[0].packetsUsed, 4);
  assert.equal(res.items[0].rawVariety, "मॅक्स");
  assert.equal(res.items[1].packetsUsed, 11);
  assert.equal(res.items[2].packetsUsed, 0.5);
  assert.equal(res.items[3].plantsSowed, 19908);
  assert.equal(res.items[3].packetsUsed, 2);
  assert.equal(res.laboursLadies, 8);
  assert.equal(res.laboursGents, 2);
  assert.equal(res.machineStartTime, "14:30");
  assert.equal(res.machineEndTime, "16:45");
  assert.equal(res.calculatedTotal, 94374);
});
