import test from "node:test";
import assert from "node:assert/strict";
import { batchNumbersMatch } from "../services/lagwadWhatsappSlipParser.service.js";
import { stockLabelMatches } from "../services/secondaryHardeningDispatch/logic.js";
import {
  datesMatchLoose,
  detectHardeningKind,
  extractTransportId,
  looksLikeHardeningLoadMessage,
  parseHardeningWhatsappMessage,
  parseLoadEditReply,
  extractBatchFromBlob,
  formatLoadedVehicleReply,
  withPhotoSaved,
  formatPartialVehicleStatusReply,
  formatVarietyBlock,
  formatVarietyCratesReply,
  parseCancelDispatchCommand,
  parseCrateFollowMessage,
  parseDirectDispatchLoad,
  parseDispatchCratesQuery,
  transportIdFromCrateSlip,
  parseLoadedMenuChoice,
  wantsVehicleEmpty,
  parseStockListQuery,
  isSowingListPickReply,
  parseSowingPickReply,
  isCupSowingName,
  splitPlantVariety,
  parseSpokenReturnMessage,
} from "../services/secondaryHardeningDispatch/parser.js";

const LOAD_SAMPLE = `LOAD
TID: TRN-2026-0042
पन्हाळागड मधून 1000 रोपे टरबूज प्रचंड 26/11
पन्हाळागड मधून 500 रोपे टरबूज प्रचंड 20/11
विशालगड मधून 200 रोपे पपई RB15 15/11`;

test("detects LOAD and extracts TID", () => {
  assert.equal(detectHardeningKind(LOAD_SAMPLE), "load");
  assert.equal(extractTransportId(LOAD_SAMPLE), "TRN-2026-0042");
  assert.equal(looksLikeHardeningLoadMessage(LOAD_SAMPLE), true);
});

test("parses LOAD मधून lines with DD/MM sowing dates", () => {
  const res = parseHardeningWhatsappMessage(LOAD_SAMPLE);
  assert.equal(res.kind, "load");
  assert.equal(res.transportId, "TRN-2026-0042");
  assert.equal(res.lines.length, 3);
  assert.equal(res.lines[0].shed, "पन्हाळागड");
  assert.equal(res.lines[0].qty, 1000);
  assert.equal(res.lines[0].plant, "टरबूज");
  assert.equal(res.lines[0].variety, "प्रचंड");
  assert.equal(res.lines[0].dateIso.slice(5), "11-26");
  assert.equal(res.lines[1].dateIso.slice(5), "11-20");
  assert.equal(res.lines[2].plant, "पपई");
  assert.equal(res.lines[2].variety, "RB15");
});

test("चलन synonym maps to transportId for RETURN", () => {
  const text = `RETURN
चलन: 3695
विशालगड मध्ये 120 रोपे पपई RB15 मिनीजम्बो वापस`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.kind, "return");
  assert.equal(res.transportId, "3695");
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].shed, "विशालगड");
  assert.equal(res.lines[0].qty, 120);
  assert.equal(res.lines[0].plant, "पपई");
  assert.match(res.lines[0].variety, /RB15/i);
});

test("pipe form LOAD line", () => {
  const text = `LOAD
TID: 3695
पन्हाळागड | टरबूज | प्रचंड | 1000 | 26/11`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].qty, 1000);
  assert.equal(res.lines[0].dateIso.slice(5), "11-26");
});

test("Devanagari digits in qty and challan", () => {
  const text = `वापस
TID: ३६९५
विशालगड मध्ये १२० रोपे पपई RB15 वापस`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.transportId, "3695");
  assert.equal(res.lines[0].qty, 120);
});

test("spoken return notes keep shed, crop, person, challan, and reason", () => {
  const small = parseSpokenReturnMessage(
    "देवगिरी 180 केळी रोपे वापस तनय गाडी      चलन नंबर -4020/4021\nलहान रोपे होते म्हणून"
  );
  assert.equal(small.lines[0].shed, "देवगिरी");
  assert.equal(small.lines[0].qty, 180);
  assert.equal(small.lines[0].plant, "केळी");
  assert.equal(small.lines[0].variety, "");
  assert.equal(small.person, "तनय");
  assert.deepEqual(small.transportIds, ["4020", "4021"]);
  assert.equal(small.reason, "लहान रोपे होते म्हणून");

  const extra = parseSpokenReturnMessage(
    "देवगिरी रविंद्र 300 रोप केळी वापस ID no 4820 रोप जास्त मागवली  होती"
  );
  assert.equal(extra.lines[0].shed, "देवगिरी");
  assert.equal(extra.lines[0].qty, 300);
  assert.equal(extra.lines[0].plant, "केळी");
  assert.equal(extra.person, "रविंद्र");
  assert.deepEqual(extra.transportIds, ["4820"]);
  assert.equal(extra.reason, "रोप जास्त मागवली होती");

  const taiwan = parseSpokenReturnMessage("चलन 3978. 120 रोपे पपई तैवान विनोद नेहते");
  assert.equal(taiwan.lines[0].shed, "");
  assert.equal(taiwan.lines[0].qty, 120);
  assert.equal(taiwan.lines[0].plant, "पपई");
  assert.equal(taiwan.lines[0].variety, "तैवान");
  assert.equal(taiwan.person, "विनोद");
  assert.deepEqual(taiwan.transportIds, ["3978"]);
  assert.equal(taiwan.reason, "");

  const sagar = parseSpokenReturnMessage(
    "तोरणागड सागर भाऊ 200 रोपे केळी वापस id no 3949 रोपे जास्त मागवली होती"
  );
  assert.equal(sagar.lines[0].shed, "तोरणागड");
  assert.equal(sagar.lines[0].qty, 200);
  assert.equal(sagar.lines[0].plant, "केळी");
  assert.equal(sagar.person, "सागर भाऊ");
  assert.deepEqual(sagar.transportIds, ["3949"]);
  assert.equal(sagar.reason, "रोपे जास्त मागवली होती");

  assert.equal(parseSpokenReturnMessage("return 1479 प्रचंड 2000"), null);
  assert.equal(parseSpokenReturnMessage("R 3873 केळी 32"), null);
  assert.equal(parseSpokenReturnMessage("आनंदा राठोड 2000 रोपे टरबुज प्रचंड"), null);
});

test("sowing pick reply single and multi", () => {
  assert.deepEqual(parseSowingPickReply("2"), { mode: "single", index: 2 });
  const multi = parseSowingPickReply("1 4000 2 3200");
  assert.equal(multi.mode, "multi");
  assert.deepEqual(multi.picks, [
    { index: 1, qty: 4000 },
    { index: 2, qty: 3200 },
  ]);
  assert.deepEqual(parseSowingPickReply("1:4000 2:3200").picks, [
    { index: 1, qty: 4000 },
    { index: 2, qty: 3200 },
  ]);
  const list = parseSowingPickReply("1 5 4 13", { maxIndex: 20 });
  assert.deepEqual(list.picks, [
    { index: 1, qty: null },
    { index: 5, qty: null },
    { index: 4, qty: null },
    { index: 13, qty: null },
  ]);
  assert.equal(isSowingListPickReply("3-100 4-80"), true);
  assert.equal(isSowingListPickReply("impact 26/11 2400"), false);
  const vikram = parseSowingPickReply("3-100 4-80", { maxIndex: 20 });
  assert.deepEqual(vikram.picks, [
    { index: 3, qty: 100 },
    { index: 4, qty: 80 },
  ]);
  const split = parseSowingPickReply("2-3000 4-500", { maxIndex: 20 });
  assert.deepEqual(split.picks, [
    { index: 2, qty: 3000 },
    { index: 4, qty: 500 },
  ]);
  const mixed = parseSowingPickReply("2 3 4-5000", { maxIndex: 20 });
  assert.deepEqual(mixed.picks, [
    { index: 2, qty: null },
    { index: 3, qty: null },
    { index: 4, qty: 5000 },
  ]);
  const spacedQty = parseSowingPickReply("2 300", { maxIndex: 20 });
  assert.equal(spacedQty.mode, "error");
  assert.match(spacedQty.message, /2-300/);
  assert.match(parseSowingPickReply("5-14 5", { maxIndex: 20 }).message, /दोनदा/);
  assert.match(parseSowingPickReply("99", { maxIndex: 13 }).message, /यादीत नाही/);
  assert.match(parseSowingPickReply("2-", { maxIndex: 13 }).message, /चुकीचे/);
});

test("load edit reply कमी / वाजा / cancel", () => {
  assert.deepEqual(parseLoadEditReply("100 कमी करा"), {
    action: "reduce",
    qty: 100,
    hint: "",
  });
  assert.deepEqual(parseLoadEditReply("100 kami"), {
    action: "reduce",
    qty: 100,
    hint: "",
  });
  assert.equal(parseLoadEditReply("प्रचंड 26/11 100 वाजा करा").action, "increase");
  assert.equal(parseLoadEditReply("प्रचंड 26/11 100 वाजा करा").qty, 100);
  assert.equal(parseLoadEditReply("CANCEL").action, "cancel");
});

test("kami / कमी on mix line is gap unload, not a shed name", () => {
  for (const text of ["kami mix 120", "कमी mix 120", "कमी मिक्स 120", "Kami Mix 120"]) {
    const line = parseCrateFollowMessage(text).lines[0];
    assert.ok(line, text);
    assert.equal(line.shed, "", text);
    assert.equal(line.batchNumber, "RB Mix", text);
    assert.equal(line.qty, 120, text);
    assert.equal(line.gapDirection, "minus", text);
  }
  const add = parseCrateFollowMessage("वाढवा मिक्स 120").lines[0];
  assert.equal(add.shed, "");
  assert.equal(add.batchNumber, "RB Mix");
  assert.equal(add.qty, 120);
  assert.equal(add.gapDirection, "add");
  const bare = parseCrateFollowMessage("mix 120").lines[0];
  assert.equal(bare.batchNumber, "RB Mix");
  assert.equal(bare.qty, 120);
  assert.equal(bare.shed, "");
});

test("datesMatchLoose compares month-day", () => {
  assert.equal(datesMatchLoose("2026-11-26", "2025-11-26"), true);
  assert.equal(datesMatchLoose("26/11/2026", "2026-11-26"), true);
  assert.equal(datesMatchLoose("20/11", "2026-11-26"), false);
});

test("splitPlantVariety Fresh hint", () => {
  const r = splitPlantVariety("टरबूज प्रचंड Fresh");
  assert.equal(r.plant, "टरबूज");
  assert.equal(r.variety, "प्रचंड");
  assert.equal(r.hint, "fresh");
});

test("cup, old, and fresh are sowing hints", () => {
  const cup = splitPlantVariety("टरबूज प्रचंड cup");
  assert.equal(cup.variety, "प्रचंड");
  assert.equal(cup.hint, "cup");
  assert.equal(splitPlantVariety("टरबूज प्रचंड छोटा कप").hint, "cup");
  assert.equal(splitPlantVariety("टरबूज प्रचंड कप").hint, "cup");
  assert.equal(splitPlantVariety("टरबूज प्रचंड old").hint, "old");
  assert.equal(splitPlantVariety("टरबूज प्रचंड fresh").hint, "fresh");
  assert.equal(isCupSowingName("छोटा कप"), true);
  assert.equal(isCupSowingName("Old/June"), false);
  assert.equal(isCupSowingName("Fresh"), false);

  const text = `LOAD
TID: 1479
पन्हाळागड मधून 1000 रोपे टरबूज प्रचंड cup`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.lines[0].nameHint, "cup");
  assert.equal(res.lines[0].variety, "प्रचंड");
  assert.equal(res.lines[0].qty, 1000);
});

test("banana line extracts Batch number", () => {
  const text = `LOAD
TID: 3695
पन्हाळागड मधून 5000 रोपे केळी G9 Batch RB_1601`;
  const res = parseHardeningWhatsappMessage(text);
  assert.equal(res.lines.length, 1);
  assert.equal(res.lines[0].plant, "केळी");
  assert.match(res.lines[0].batchNumber, /RB_?1601/i);
  const pulled = extractBatchFromBlob("केळी G9 Batch RB_1601");
  assert.match(pulled.batchNumber, /RB_?1601/i);
});

test("D 1215 is a transport id, not a load", () => {
  assert.deepEqual(parseDispatchCratesQuery("D 1215"), { transportId: "1215" });
  assert.deepEqual(parseDispatchCratesQuery("d:1215"), { transportId: "1215" });
  assert.deepEqual(parseDispatchCratesQuery("D1215"), { transportId: "1215" });
  assert.deepEqual(parseDispatchCratesQuery("dispatch 1215"), { transportId: "1215" });
  assert.deepEqual(parseDispatchCratesQuery("डी १२१५"), { transportId: "1215" });
  assert.equal(parseDispatchCratesQuery("Done"), null);
  assert.equal(parseDispatchCratesQuery(LOAD_SAMPLE), null);
});

test("D 1482 with the shed line under it is a direct load", () => {
  const direct = parseDirectDispatchLoad("d 1482\nपुरंदर RB1601 4200");
  assert.equal(direct.kind, "load");
  assert.equal(direct.transportId, "1482");
  assert.equal(direct.lines[0].shed, "पुरंदर");
  assert.equal(direct.lines[0].qty, 4200);
  assert.equal(batchNumbersMatch(direct.lines[0].batchNumber, "RB 1601"), true);
  assert.equal(parseDirectDispatchLoad("D 1482"), null);
  assert.equal(parseDirectDispatchLoad("D 1482\nSowing").kind, "sowing_list");
});

test("shed plant variety date or qty loads one or two varieties", () => {
  const one = parseCrateFollowMessage("पन्हाळगड टरबुज प्रचंड 7/11");
  assert.equal(one.lines.length, 1);
  assert.equal(one.lines[0].shed, "पन्हाळगड");
  assert.equal(one.lines[0].plant, "टरबुज");
  assert.equal(one.lines[0].variety, "प्रचंड");
  assert.equal(one.lines[0].picks[0].kind, "date");
  assert.equal(one.lines[0].picks[0].dateIso.slice(5), "11-07");
  assert.equal(one.lines[0].picks[0].qty, 0);

  const qty = parseCrateFollowMessage("विशाळगड पपई 15-नंबर Regular 1250");
  assert.equal(qty.lines[0].shed, "विशाळगड");
  assert.equal(qty.lines[0].plant, "पपई");
  assert.equal(qty.lines[0].picks[0].kind, "fifo");
  assert.equal(qty.lines[0].picks[0].qty, 1250);
  assert.match(qty.lines[0].variety, /Pandurang/i);
  assert.match(qty.lines[0].nameHint || qty.lines[0].variety, /regular/i);

  const named = parseCrateFollowMessage("विशाळगड पपई 15-नंबर Regular RB 9/10");
  assert.equal(named.lines[0].picks[0].kind, "date");
  assert.equal(named.lines[0].picks[0].dateIso.slice(5), "10-09");
  assert.equal(named.lines[0].batchNumber, "");

  const two = parseCrateFollowMessage(
    "पन्हाळगड टरबुज प्रचंड 7/11 , विशाळगड पपई 15-नंबर Regular RB 1250"
  );
  assert.equal(two.lines.length, 2);
  assert.equal(two.lines[0].shed, "पन्हाळगड");
  assert.equal(two.lines[0].picks[0].dateIso.slice(5), "11-07");
  assert.equal(two.lines[1].shed, "विशाळगड");
  assert.equal(two.lines[1].picks[0].qty, 1250);

  const stacked = parseCrateFollowMessage(
    "पन्हाळगड टरबुज प्रचंड 7/11\nविशाळगड पपई 15-नंबर Regular RB 1250"
  );
  assert.equal(stacked.lines.length, 2);
  assert.equal(stacked.lines[1].picks[0].qty, 1250);
});

test("any stock label between the batch and the quantity still reads the shed load", () => {
  const cases = [
    ["सिंहगड 1811गटुटू   1800", "गटुटू"],
    ["सिंहगड 1811 गटुटू 1800", "गटुटू"],
    ["सिंहगड RB 1811 10 cav gattu 1800", "10 cav gattu"],
    ["शिवनेरी 1811 जुने Fresh 2000", "जुने Fresh"],
    ["सिंहगड 1811 खुप जुने 500", "खुप जुने"],
  ];
  for (const [text, stockLabel] of cases) {
    const line = parseCrateFollowMessage(text).lines[0];
    assert.equal(line.shed, text.startsWith("शिवनेरी") ? "शिवनेरी" : "सिंहगड", text);
    assert.equal(line.batchNumber, "RB 1811", text);
    assert.equal(line.qty, text.includes("2000") ? 2000 : text.includes("500") ? 500 : 1800, text);
    assert.equal(line.stockLabel, stockLabel, text);
  }
  const follow = parseCrateFollowMessage("सिंहगड 1601 100\n1811 cocopeat 1800");
  assert.equal(follow.lines[1].shed, "सिंहगड");
  assert.equal(follow.lines[1].batchNumber, "RB 1811");
  assert.equal(follow.lines[1].stockLabel, "cocopeat");
  assert.equal(follow.lines[1].qty, 1800);
  assert.equal(parseCrateFollowMessage("राजगड SB जुने 3800").lines[0].batchNumber, "SB Old");
  assert.equal(parseCrateFollowMessage("सिंहगड 1811 1800").lines[0].stockLabel, "");
});

test("a period after the batch number still loads each shed line", () => {
  const parsed = parseCrateFollowMessage(`तोरणागड 1601.  1128
देवगिरी 1601.     1536
राजगड 12.           1968
देवगिरी 12.             868
 Total.     =5500`);
  assert.equal(parsed?.kind, "load");
  assert.deepEqual(
    parsed.lines.map((line) => [line.shed, line.batchNumber, line.qty]),
    [
      ["तोरणागड", "RB 1601", 1128],
      ["देवगिरी", "RB 1601", 1536],
      ["राजगड", "RB 12", 1968],
      ["देवगिरी", "RB 12", 868],
    ]
  );
  assert.equal(
    parsed.lines.reduce((sum, line) => sum + line.qty, 0),
    5500
  );
});

test("mix batch word and a total line still read both sheds", () => {
  const parsed = parseCrateFollowMessage(`पुरंदर मिक्स batch   1656
शिवनेरी 1811    2344
  टोटल   =4000`);
  assert.deepEqual(
    parsed.lines.map((line) => [line.shed, line.batchNumber, line.qty]),
    [
      ["पुरंदर", "RB Mix", 1656],
      ["शिवनेरी", "RB 1811", 2344],
    ]
  );
});

test("follow-up batch lines keep the shed named on the first line", () => {
  const parsed = parseCrateFollowMessage(`पुरंदर 1601  10572
           312    3504
        मिक्स     624`);
  assert.equal(parsed.lines.length, 3);
  assert.deepEqual(
    parsed.lines.map((line) => [line.shed, line.batchNumber, line.qty]),
    [
      ["पुरंदर", "RB 1601", 10572],
      ["पुरंदर", "RB 312", 3504],
      ["पुरंदर", "RB Mix", 624],
    ]
  );
  const direct = parseDirectDispatchLoad(`D 1482
पुरंदर 1601  10572
312    3504
मिक्स     624`);
  assert.equal(direct.kind, "load");
  assert.deepEqual(
    direct.lines.map((line) => [line.shed, line.batchNumber, line.qty]),
    [
      ["पुरंदर", "RB 1601", 10572],
      ["पुरंदर", "RB 312", 3504],
      ["पुरंदर", "RB Mix", 624],
    ]
  );
});

test("variety-wise crates reply groups full and partial crates", () => {
  const text = formatVarietyCratesReply("1215", [
    {
      plant: "टरबूज",
      variety: "प्रचंड",
      pieces: [
        { cavityName: "126 Cavity", crates: 10, plants: 1260 },
        { cavityName: "126 Cavity", crates: 1, plants: 40 },
      ],
    },
    {
      plant: "पपई",
      variety: "RB15",
      pieces: [{ cavityName: "120 Cavity", crates: 4, plants: 480 }],
    },
  ]);
  assert.match(text, /^TID 1215/);
  assert.match(text, /\*टरबूज · प्रचंड\*/);
  assert.match(text, /\*10 crates\*/);
  assert.match(text, /40 loose plants/);
  assert.match(text, /\*Total 11 crates\*/);
  assert.match(text, /\*1,300 plants\*/);
  assert.match(text, /\*1,300 plants\*\n\n------\n\n\*पपई · RB15\*/);
  assert.match(text, /\*4 crates\*/);
  assert.match(text, /0 loose plants/);
  assert.match(text, /\*Total 4 crates\*/);
  assert.match(text, /\*480 plants\*/);
  assert.match(text, /\*Total 15 crates\*/);
  assert.match(text, /\*1,780 plants\*/);
});

test("after crates: banana batch, sowing dates, ready, and Sowing", () => {
  const banana = parseCrateFollowMessage("केळी R123");
  assert.equal(banana.kind, "load");
  assert.equal(banana.lines[0].plant, "केळी");
  assert.equal(banana.lines[0].batchNumber, "R123");

  const mixed = parseCrateFollowMessage("टरबूज प्रचंड 26/11 1200 12/12 1300 ready 1200");
  assert.equal(mixed.lines.length, 1);
  assert.equal(mixed.lines[0].plant, "टरबूज");
  assert.equal(mixed.lines[0].variety, "प्रचंड");
  assert.equal(mixed.lines[0].picks[0].kind, "date");
  assert.equal(mixed.lines[0].picks[0].dateIso.slice(5), "11-26");
  assert.equal(mixed.lines[0].picks[0].qty, 1200);
  assert.equal(mixed.lines[0].picks[1].dateIso.slice(5), "12-12");
  assert.equal(mixed.lines[0].picks[1].qty, 1300);
  assert.deepEqual(mixed.lines[0].picks[2], { kind: "ready", qty: 1200 });

  const papaya = parseCrateFollowMessage("papay RB15 26/11 800");
  assert.equal(papaya.lines[0].plant, "papay");
  assert.equal(papaya.lines[0].variety, "Pandurang");
  assert.equal(papaya.lines[0].picks[0].qty, 800);

  assert.deepEqual(parseCrateFollowMessage("Sowing"), {
    kind: "sowing_list",
    plant: "",
    variety: "",
  });
  assert.equal(parseCrateFollowMessage("Sowing प्रचंड").variety, "प्रचंड");
  assert.equal(parseCrateFollowMessage("1 1200 2 1000"), null);
  assert.equal(parseCrateFollowMessage("D 1215"), null);
});

test("partial vehicle reply lists only the varieties still left", () => {
  const text = formatPartialVehicleStatusReply({
    transportId: "1479",
    vehicleNumber: "MH19CY4382",
    driverName: "Ananda Rathod (8080504160)",
    loadedGroups: [{ plant: "Papaya / Pandurang", sources: [{ label: "ready", plants: 1250 }] }],
    loadedTotal: 1250,
    remainingRows: [
      {
        plant: "Watermelon",
        variety: "Prachand",
        pieces: [
          { cavityName: "126 Cavity", crates: 83, plants: 10458 },
          { cavityName: "126 Cavity", crates: 1, plants: 42 },
        ],
      },
    ],
  });
  assert.match(text, /^TID 1479/);
  assert.match(text, /MH19CY4382/);
  assert.match(text, /\*Watermelon · Prachand\*/);
  assert.match(text, /\*10,500 plants\*/);
  assert.doesNotMatch(text, /Pandurang|लोड झालेले|लोड बाकी|ready/);
});

test("loaded vehicle slip and menu choices", () => {
  const text = formatLoadedVehicleReply({
    transportId: "1215",
    mode: "menu",
    total: 2500,
    groups: [
      {
        plant: "टरबूज · प्रचंड",
        sources: [
          { label: "26/11", plants: 1200 },
          { label: "ready", plants: 1300 },
        ],
      },
    ],
  });
  assert.match(text, /गाडी लोड झाली आहे/);
  assert.match(text, /26\/11 — 1,200/);
  assert.match(text, /एकूण 2,500 रोपे/);
  assert.match(text, /1\) रोप कमी करणे/);
  assert.match(text, /2\) रोप वाढवणे/);
  assert.match(text, /3\) पूर्ण गाडी खाली करणे/);
  const photoSlip = formatLoadedVehicleReply({ transportId: "1215", mode: "photo", total: 100, groups: [] });
  assert.match(photoSlip, /फोटो सेव्ह झाला/);
  assert.doesNotMatch(photoSlip, /1\) रोप कमी करणे/);
  assert.equal(withPhotoSaved("TID 1524\n✅ W-46 — 1,270\nफोटो पाठवा"), "TID 1524\n✅ W-46 — 1,270\nफोटो सेव्ह झाला");
  assert.equal(parseLoadedMenuChoice("2"), 2);
  assert.equal(parseLoadedMenuChoice("1 500"), null);
  assert.equal(wantsVehicleEmpty("गाडी खाली करा"), true);
  assert.equal(wantsVehicleEmpty("3"), false);
});

test("bare SB on a shed line stays the prefix for a batch pick list", async () => {
  for (const text of ["राजगड SB 3800", "Rajgad sb 3800"]) {
    const line = parseCrateFollowMessage(text).lines[0];
    assert.ok(line, text);
    assert.match(line.shed, /राजगड|Rajgad/i);
    assert.equal(line.qty, 3800);
    assert.equal(line.batchNumber, "SB");
  }
  const mix = parseCrateFollowMessage("राजगड SB Mix 3800").lines[0];
  assert.equal(batchNumbersMatch(mix.batchNumber, "SB Mix"), true);
  const numbered = parseCrateFollowMessage("राजगड SB 128 3800").lines[0];
  assert.equal(numbered.qty, 3800);
  assert.equal(batchNumbersMatch(numbered.batchNumber, "SB 128"), true);
  const apply = await import("../services/secondaryHardeningDispatch/logic.js");
  const { isBareBatchPrefix } = await import("../services/secondaryHardeningDispatch/parser.js");
  assert.equal(isBareBatchPrefix("SB"), true);
  assert.equal(isBareBatchPrefix("SB Mix"), false);
  const choices = [
    { batchNumber: "SB Mix", plants: 5000, label: "SB Mix" },
    { batchNumber: "SB 249", plants: 41448, label: "SB 249" },
    { batchNumber: "SB 179", plants: 38280, label: "SB 179" },
  ];
  const ask = apply.formatBatchPrefixPickReply({
    shed: "राजगड",
    prefix: "SB",
    qty: 3800,
    choices,
  });
  assert.match(ask, /राजगड SB 3,800/);
  assert.match(ask, /कोणता बॅच\?/);
  assert.match(ask, /1\) SB Mix — \*5,000\*/);
  assert.match(ask, /1 किंवा Mix/);
  assert.equal(apply.resolveBatchPrefixPick("1", choices, "SB")?.batchNumber, "SB Mix");
  assert.equal(apply.resolveBatchPrefixPick("Mix", choices, "SB")?.batchNumber, "SB Mix");
  assert.equal(apply.resolveBatchPrefixPick("मिक्स", choices, "SB")?.batchNumber, "SB Mix");
  assert.equal(apply.resolveBatchPrefixPick("SB Mix", choices, "SB")?.batchNumber, "SB Mix");
  assert.equal(apply.resolveBatchPrefixPick("249", choices, "SB")?.batchNumber, "SB 249");
  assert.equal(apply.resolveBatchPrefixPick("SB 179", choices, "SB")?.batchNumber, "SB 179");
  assert.equal(
    apply.resolveBatchPrefixPick("Mix", [{ batchNumber: "SB 249", label: "SB 249" }], "SB")
      ?.batchNumber,
    "SB Mix"
  );
  assert.equal(apply.resolveBatchPrefixPick("nope", choices, "SB"), null);

  const vehicles = [
    {
      transportId: "1536",
      vehicleNumber: "MH12AB1234",
      driverName: "Kiran Barela (7558391080)",
      plantName: "Papaya",
      subtypeName: "Pandurang",
      remaining: 4300,
    },
    { transportId: "1540", plantName: "Papaya", subtypeName: "Pandurang", remaining: 4300 },
  ];
  const vehicleAsk = apply.formatDispatchQtyPickList("Pandurang", "", 4300, vehicles);
  assert.match(vehicleAsk, /Pandurang — \*4,300\*/);
  assert.match(vehicleAsk, /कोणती गाडी\?/);
  assert.match(vehicleAsk, /1\) TID 1536 \*MH12AB1234\* · Kiran Barela — Papaya/);
  assert.match(vehicleAsk, /2\) TID 1540 —/);
  assert.match(vehicleAsk, /1 किंवा TID 1536/);
  assert.equal(apply.resolveDispatchQtyPick("1", vehicles)?.transportId, "1536");
  assert.equal(apply.resolveDispatchQtyPick("1540", vehicles)?.transportId, "1540");
  assert.equal(apply.resolveDispatchQtyPick("TID 1536", vehicles)?.transportId, "1536");
  assert.equal(apply.resolveDispatchQtyPick("nope", vehicles), null);
});

test("an order line the office cut to 0 leaves nothing to load", async () => {
  const { billedQtyFromOrderRow } = await import("../services/secondaryHardeningDispatch/logic.js");
  const line = { dispatchQuantity: 0, originalDispatchQuantity: 2800, crates: [] };
  assert.equal(billedQtyFromOrderRow({ ...line, lastOfficeEditedAt: "2026-12-29T08:37:36.198Z" }), 0);
  assert.equal(billedQtyFromOrderRow(line), 2800);
  assert.equal(
    billedQtyFromOrderRow({ dispatchQuantity: 2500, originalDispatchQuantity: 2800, lastOfficeEditedAt: "2026-12-29T08:37:36.198Z" }),
    2500
  );
});

test("RB मिक्स is the shed batch RB Mix, with the plants in front", () => {
  const line = parseCrateFollowMessage("3000 रोपे केळी RB मिक्स").lines[0];
  assert.equal(line.plant, "केळी");
  assert.equal(line.qty, 3000);
  assert.equal(batchNumbersMatch(line.batchNumber, "RB Mix"), true);
  assert.equal(batchNumbersMatch("RB मिक्स", "RB Mix"), true);
  assert.equal(batchNumbersMatch("RB मिक्स", "CB Mix"), false);
  for (const text of ["3000 रोपे केळी rb mix", "3000 रोपे केळी RB MIX", "3000 रोपे केळी Rb Mix"]) {
    const mixed = parseCrateFollowMessage(text).lines[0];
    assert.equal(mixed.qty, 3000);
    assert.equal(batchNumbersMatch(mixed.batchNumber, "RB Mix"), true);
    assert.equal(batchNumbersMatch(mixed.batchNumber, "CB Mix"), false);
  }
  const papaya = parseCrateFollowMessage("papay RB15 26/11 800").lines[0];
  assert.equal(papaya.batchNumber, "");
  assert.equal(papaya.variety, "Pandurang");
});

test("RB 15 नंबर qty is Papaya Pandurang, not a banana batch", () => {
  for (const text of [
    "RB १५ नंबर 1150",
    "RB 15 नंबर 1150",
    "RB15 नंबर 1150",
    "15 नंबर 1150",
    "15-नंबर 1150",
    "RB15 1150",
    "RB 15 1150",
  ]) {
    const parsed = parseCrateFollowMessage(text);
    assert.equal(parsed?.kind, "load", text);
    assert.equal(parsed.lines.length, 1, text);
    assert.match(String(parsed.lines[0].variety || ""), /Pandurang/i, text);
    assert.equal(parsed.lines[0].batchNumber, "", text);
    assert.equal(parsed.lines[0].picks?.[0]?.kind, "fifo", text);
    assert.equal(parsed.lines[0].picks?.[0]?.qty, 1150, text);
  }
  const gh = parseCrateFollowMessage("GH15 1150");
  assert.equal(gh?.kind, "load");
  assert.match(String(gh.lines[0].variety || ""), /GH15/i);
});

test("15 number Old RB and RB_old load the RB_old sowing, not a hardening batch", () => {
  for (const text of [
    "15 नंबर Old RB  1700",
    "15 नंबर RB_old 1700",
    "15 नंबर RB old 1700",
    "पांडुरंग Old RB 1700",
    "पपई पांडुरंग RB_old 1700",
  ]) {
    const line = parseCrateFollowMessage(text)?.lines?.[0];
    assert.ok(line, text);
    assert.equal(line.batchNumber, "", text);
    assert.equal(line.shed, "", text);
    assert.match(String(line.variety || line.plant || ""), /pandurang|पांडुरंग/i, text);
    assert.equal(line.nameHint, "RB_old", text);
    assert.equal(line.picks?.[0]?.qty, 1700, text);
  }
  assert.equal(parseCrateFollowMessage("15 नंबर RB_Fresh 800").lines[0].nameHint, "RB_Fresh");
  assert.equal(parseCrateFollowMessage("15 नंबर RB_Komb 500").lines[0].nameHint, "RB_Komb");
  assert.equal(parseCrateFollowMessage("15 नंबर old 1700").lines[0].nameHint, "old");
  assert.equal(parseCrateFollowMessage("राजगड SB जुने 3800").lines[0].batchNumber, "SB Old");
});

test("comma thousands in a sowing load stay one plant count", () => {
  const line = parseCrateFollowMessage("Simbha 4/12 12,000").lines[0];
  assert.equal(line.variety, "Simbha");
  assert.equal(line.batchNumber, "");
  assert.equal(line.picks?.[0]?.kind, "date");
  assert.equal(line.picks?.[0]?.dateIso, "2026-12-04");
  assert.equal(line.picks?.[0]?.qty, 12000);
  const plain = parseCrateFollowMessage("Simbha 4/12 12000").lines[0];
  assert.equal(plain.picks?.[0]?.qty, 12000);
  const two = parseCrateFollowMessage("Pandurang 1700, Simbha 2000");
  assert.equal(two.lines.length, 2);
  assert.equal(two.lines[0].picks?.[0]?.qty, 1700);
  assert.equal(two.lines[1].picks?.[0]?.qty, 2000);
  assert.equal(parseCrateFollowMessage("पुरंदर RB1811 10,572").lines[0].qty, 10572);
  assert.equal(parseLoadEditReply("1,000 कमी").qty, 1000);
  assert.equal(parseSowingPickReply("2-3,000", { maxIndex: 4 }).picks[0].qty, 3000);
});

test("pandurang Mj / MJ means Mini Jumbo sowing hint", () => {
  for (const text of ["pandurang Mj 2300", "pandurang MJ 2300", "पांडुरंग mj 2300"]) {
    const line = parseCrateFollowMessage(text).lines[0];
    assert.match(String(line.variety || ""), /pandurang|पांडुरंग/i);
    assert.equal(String(line.nameHint || "").toLowerCase(), "mini jumbo");
    assert.equal(line.picks?.[0]?.qty, 2300);
  }
  const full = parseCrateFollowMessage("pandurang mini jumbo 2300").lines[0];
  assert.equal(full.variety, "pandurang");
  assert.equal(String(full.nameHint || "").toLowerCase(), "mini jumbo");
});

test("two variety lines stay separate; MJ and fresh keep their hints", () => {
  const parsed = parseCrateFollowMessage("Pandurang  MJ 1850\nBhujang fresh 2000");
  assert.equal(parsed?.kind, "load");
  assert.equal(parsed.lines.length, 2);
  assert.match(String(parsed.lines[0].variety || ""), /pandurang/i);
  assert.equal(String(parsed.lines[0].nameHint || "").toLowerCase(), "mini jumbo");
  assert.equal(parsed.lines[0].picks?.[0]?.qty, 1850);
  assert.match(String(parsed.lines[1].variety || ""), /bhujang/i);
  assert.equal(String(parsed.lines[1].nameHint || "").toLowerCase(), "fresh");
  assert.equal(parsed.lines[1].picks?.[0]?.qty, 2000);
});

test("a bare batch number is RB, while CB and SB must be written", () => {
  const bare = parseCrateFollowMessage("3000 रोपे केळी 1600").lines[0];
  assert.equal(bare.qty, 3000);
  assert.equal(batchNumbersMatch(bare.batchNumber, "RB 1600"), true);
  assert.equal(batchNumbersMatch(bare.batchNumber, "RB_1600"), true);
  assert.equal(batchNumbersMatch(bare.batchNumber, "CB 1600"), false);
  assert.equal(batchNumbersMatch(bare.batchNumber, "SB 1600"), false);
  assert.equal(batchNumbersMatch("1600", "RB 1600"), true);
  assert.equal(batchNumbersMatch("1600", "CB 1600"), false);

  const cb = parseCrateFollowMessage("3000 रोपे केळी CB 1600").lines[0];
  assert.equal(cb.qty, 3000);
  assert.equal(batchNumbersMatch(cb.batchNumber, "CB 1600"), true);
  assert.equal(batchNumbersMatch(cb.batchNumber, "RB 1600"), false);

  const sb = parseCrateFollowMessage("केळी SB 12").lines[0];
  assert.equal(batchNumbersMatch(sb.batchNumber, "SB 12"), true);
  assert.equal(batchNumbersMatch(sb.batchNumber, "RB 12"), false);

  const sowing = parseCrateFollowMessage("टरबूज प्रचंड 26/11 1200").lines[0];
  assert.equal(sowing.batchNumber, "");
  assert.equal(sowing.picks[0].qty, 1200);
});

test("partial load names what is still left", async () => {
  const { buildLoadSlipMessage } = await import("../utility/adminLoadWhatsApp.js");
  const partial = buildLoadSlipMessage(
    { transportId: "1485", vehicleNumber: "MH19CX2721" },
    { plants: 3300, detail: "Banana · G9 · Purandar (पुरंदर) (6)/RB 1811:3300", remaining: "*Watermelon · Navkiran*\n*19 crates*" }
  );
  assert.match(partial, /^या गाडीत भरायचे बाकी/);
  assert.match(partial, /टोकन: 1485/);
  assert.match(partial, /गाडी: MH19CX2721/);
  assert.match(partial, /------\n\*Watermelon · Navkiran\*/);
  assert.match(partial, /1 वरील sowing ने गाडी भरा\n2 sowing निवडा\n3 copy paste/);
  assert.doesNotMatch(partial, /एकूण 3300 रोपे/);
  assert.doesNotMatch(partial, /RB 1811/);
  assert.doesNotMatch(partial, /गाडी भरली/);
  const full = buildLoadSlipMessage(
    { transportId: "1485" },
    { plants: 5800, detail: "Banana · G9 · Purandar/RB 1811:3300" }
  );
  assert.match(full, /^गाडी भरली/);
  const sowing = buildLoadSlipMessage(
    { transportId: "1521" },
    { plants: 23500, detail: "Watermelon · Navkiran · Office/SOWREADY-8d57b3-1c5edf:23500" }
  );
  assert.match(sowing, /23500 रोपे टरबुज Navkiran/);
  assert.doesNotMatch(sowing, /Office/);
  assert.doesNotMatch(sowing, /SOWREADY/);
  assert.doesNotMatch(sowing, /मधून/);
  const dated = buildLoadSlipMessage(
    { transportId: "1524" },
    {
      plants: 180,
      detail:
        "Papaya · Vikram 77 · 1/9/SOWREADY-abc:100\nPapaya · Vikram 77 · Mini Jumbo 7/9/SOWREADY-abc:80",
    }
  );
  assert.match(dated, /1\/9 मधून 100 रोपे पपई Vikram 77\n------\nMini Jumbo 7\/9 मधून 80 रोपे पपई Vikram 77/);
  assert.doesNotMatch(dated, /SowReady/);
});

test("variety date qty is a sowing load without the plant name", () => {
  const line = parseCrateFollowMessage("impact 26/11 2400").lines[0];
  assert.equal(line.plant, "");
  assert.equal(line.variety.toLowerCase(), "impact");
  assert.equal(line.picks.length, 1);
  assert.equal(line.picks[0].kind, "date");
  assert.equal(line.picks[0].dateIso, "2026-11-26");
  assert.equal(line.picks[0].qty, 2400);
});

test("variety label does not keep the arrow", () => {
  const block = formatVarietyBlock("Papaya -> W-46", "", [
    { crates: 21, plants: 1260 },
    { crates: 1, plants: 10 },
  ]);
  assert.match(block, /\*Papaya · W-46\*/);
  assert.doesNotMatch(block, /->/);
});

test("crates plus loose plants is a variety load", () => {
  const line = parseCrateFollowMessage("1 19 krate + 106").lines[0];
  assert.equal(line.varietyIndex, 1);
  assert.equal(line.crateCount, 19);
  assert.equal(line.loosePlants, 106);
  assert.equal(line.qty, 0);

  const marathi = parseCrateFollowMessage("1 19 क्रेट + 106").lines[0];
  assert.equal(marathi.varietyIndex, 1);
  assert.equal(marathi.crateCount, 19);
  assert.equal(marathi.loosePlants, 106);

  const plain = parseCrateFollowMessage("19 crates + 106").lines[0];
  assert.equal(plain.varietyIndex, 0);
  assert.equal(plain.crateCount, 19);
  assert.equal(plain.loosePlants, 106);
  assert.equal(parseCrateFollowMessage("1 1200 2 1000"), null);
});

test("a quoted crate slip keeps that transport", () => {
  const slip = [
    "TID 1485",
    "MH19CX2721",
    "Banana · G9",
    "137 crates",
    "Watermelon · Navkiran",
    "19 crates",
    "Total 158 crates",
  ].join("\n");
  assert.equal(transportIdFromCrateSlip(slip), "1485");
  assert.equal(transportIdFromCrateSlip("पुरंदर RB1811 3300"), "");
});

test("bare shed digits become RB batch", () => {
  const parsed = parseCrateFollowMessage("पुरंदर 1600 200");
  assert.equal(parsed?.kind, "load");
  assert.equal(parsed.lines[0].shed, "पुरंदर");
  assert.match(parsed.lines[0].batchNumber, /RB\s*1600/i);
  assert.equal(parsed.lines[0].qty, 200);
});

test("shed then batch then plant count loads that shed", () => {
  const line = parseCrateFollowMessage("पुरंदर RB1811 3300 रोपे केळी").lines[0];
  assert.equal(line.plant, "केळी");
  assert.equal(line.shed, "पुरंदर");
  assert.equal(line.qty, 3300);
  assert.equal(line.variety, "");
  assert.equal(batchNumbersMatch(line.batchNumber, "RB 1811"), true);
  assert.equal(batchNumbersMatch(line.batchNumber, "RB_1811"), true);

  const spaced = parseCrateFollowMessage("पुरंदर RB 1811 3300 रोपे केळी").lines[0];
  assert.equal(spaced.shed, "पुरंदर");
  assert.equal(spaced.qty, 3300);
  assert.equal(batchNumbersMatch(spaced.batchNumber, "RB 1811"), true);

  const front = parseCrateFollowMessage("3000 रोपे केळी RB मिक्स").lines[0];
  assert.equal(front.shed, "");
  assert.equal(front.qty, 3000);

  const noPlant = parseCrateFollowMessage("पुरंदर RB1811 3300").lines[0];
  assert.equal(noPlant.plant, "");
  assert.equal(noPlant.shed, "पुरंदर");
  assert.equal(noPlant.qty, 3300);
  assert.equal(noPlant.variety, "");
  assert.equal(batchNumbersMatch(noPlant.batchNumber, "RB 1811"), true);
  assert.equal(parseCrateFollowMessage("1 1200 2 1000"), null);
});

test("primary lagwad slip is not a crate load", () => {
  const text = `Lagad
Primary 9
Total plants 34020
R1 10,710
R2. 10,080
R3.  13,230
Bottle tray. 113/3390
Batch number. 233
Ladies. 21
Gents  0
Prati vyakti rope. 1620`;
  assert.equal(parseCrateFollowMessage(text), null);
});

test("cancel D names the transport and bare cancel does not", () => {
  assert.deepEqual(parseCancelDispatchCommand("cancel D"), { transportId: "" });
  assert.deepEqual(parseCancelDispatchCommand("cancel D 1215"), { transportId: "1215" });
  assert.deepEqual(parseCancelDispatchCommand("cancel 1215"), { transportId: "1215" });
  assert.equal(parseCancelDispatchCommand("CANCEL"), null);
  assert.equal(parseCancelDispatchCommand("D 1215"), null);
});

test("parseStockListQuery list stock प्रचंड", () => {
  assert.deepEqual(parseStockListQuery("list stock प्रचंड"), {
    plant: "",
    variety: "प्रचंड",
    nameHint: "",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("stock टरबूज प्रचंड"), {
    plant: "टरबूज",
    variety: "प्रचंड",
    nameHint: "",
    dateIso: "",
  });
  assert.equal(parseStockListQuery("stock prachand").variety.toLowerCase(), "prachand");
  assert.deepEqual(parseStockListQuery("stock impact"), {
    plant: "",
    variety: "impact",
    nameHint: "",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("impact stock"), {
    plant: "",
    variety: "impact",
    nameHint: "",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("stock wm"), {
    plant: "wm",
    variety: "",
    nameHint: "",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("wm stock"), {
    plant: "wm",
    variety: "",
    nameHint: "",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("stock impact fresh"), {
    plant: "",
    variety: "impact",
    nameHint: "fresh",
    dateIso: "",
  });
  assert.deepEqual(parseStockListQuery("stock fresh impact"), {
    plant: "",
    variety: "impact",
    nameHint: "fresh",
    dateIso: "",
  });
  assert.equal(parseStockListQuery("hello"), null);
});

test("Pratapgad SB or CB ellepot keeps the shed label and the plant count", () => {
  for (const text of [
    "प्रतापगड SB ellipot 8000",
    "प्रतापगड CB ellepot 15000",
    "प्रतापगड SB ellepot 15000",
    "प्रतापगड SB_ellepot 8000",
    "प्रतापगड SB_ellipot 8000",
    "प्रतापगड CB_ellepot 15000",
  ]) {
    const line = parseCrateFollowMessage(text).lines[0];
    assert.equal(line.shed, "प्रतापगड", text);
    assert.equal(line.batchNumber, /CB/i.test(text) ? "CB" : "SB", text);
    assert.equal(line.stockLabel, "ellepot", text);
    assert.equal(line.qty, text.includes("8000") ? 8000 : 15000, text);
  }
  assert.equal(stockLabelMatches("ellipot", "Ellepot"), true);
  assert.equal(stockLabelMatches("ellepot", "Ellepot"), true);
});

test("sowing slips and compact excess lines are not crate loads", () => {
  assert.equal(
    parseCrateFollowMessage(`दिनाक - 23/12/26
पपई सोविंग - 17,100 सुपरसन`),
    null
  );
  assert.equal(parseCrateFollowMessage("23/12/26 W-46 15000"), null);
});

