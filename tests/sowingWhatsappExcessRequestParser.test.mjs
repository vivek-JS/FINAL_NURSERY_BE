import test from "node:test";
import assert from "node:assert/strict";
import {
  looksLikeSowingExcessCancelMessage,
  looksLikeSowingExcessRequestMessage,
  parseSowingExcessCancel,
  parseSowingExcessRequest,
  parseSowingExcessRequestWithCatalog,
} from "../services/sowingWhatsappExcessRequestParser.service.js";
import { isSowingExcessRequestSource } from "../services/whatsappSowingExcessRequestInbound.service.js";
import { parseKombWhatsappMessage } from "../services/kombWhatsappSlipParser.service.js";
import {
  looksLikeSowingSlipMessage,
  parseSowingSlipWithCatalog,
} from "../services/sowingWhatsappSlipParser.service.js";

const PAPAYA = {
  _id: "p-pap",
  name: "Papaya",
  subtypes: [
    { _id: "s-w46", name: "W-46", plantReadyDays: 30 },
    { _id: "s-pan", name: "Pandurang", plantReadyDays: 30 },
    { _id: "s-vik", name: "Vikram 77", plantReadyDays: 30 },
    { _id: "s-red", name: "Red Lady", plantReadyDays: 45 },
  ],
};

const USER_EXAMPLE = "excess २१/१२/२६ १५ नंबर ६०००० , विक्रम ७७ ३००००";

test("Marathi compact line parses date, Pandurang, and Vikram 77", async () => {
  assert.equal(looksLikeSowingExcessRequestMessage(USER_EXAMPLE), true);
  const parsed = parseSowingExcessRequest(USER_EXAMPLE);
  assert.equal(parsed.sowDate, "2026-12-21");
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].rawVariety, "Pandurang");
  assert.equal(parsed.items[0].plants, 60000);
  assert.equal(parsed.items[1].rawVariety, "Vikram 77");
  assert.equal(parsed.items[1].plants, 30000);

  const resolved = parseSowingExcessRequestWithCatalog(USER_EXAMPLE, [PAPAYA]);
  assert.equal(resolved.items[0].subtypeId, "s-pan");
  assert.equal(resolved.items[0].subtypeName, "Pandurang");
  assert.equal(resolved.items[1].subtypeId, "s-vik");
  assert.equal(resolved.items[1].subtypeName, "Vikram 77");
});

test("excess lead is required, and one date can carry several varieties", () => {
  assert.equal(looksLikeSowingExcessRequestMessage("28/12/26 W-46 30000"), false);
  assert.equal(parseSowingExcessRequest("28/12/26 W-46 30000"), null);
  assert.equal(looksLikeSowingExcessRequestMessage("२१/१२/२६ १५ नंबर ६०००० , विक्रम ७७ ३००००"), false);

  const single = parseSowingExcessRequest("excess 28/12/26 W-46 30000");
  assert.equal(looksLikeSowingExcessRequestMessage("excess 28/12/26 W-46 30000"), true);
  assert.equal(single.sowDate, "2026-12-28");
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].rawVariety, "W-46");
  assert.equal(single.items[0].plants, 30000);

  const multi = parseSowingExcessRequest("excess 28/12/26 W-46 30000, Vikram 77 30000");
  assert.equal(multi.sowDate, "2026-12-28");
  assert.equal(multi.items.length, 2);
  assert.equal(multi.items[0].rawVariety, "W-46");
  assert.equal(multi.items[1].rawVariety, "Vikram 77");
  assert.equal(multi.items[1].plants, 30000);

  const dotted = parseSowingExcessRequest("excess 28.12.26 W-46 30000");
  assert.equal(dotted.sowDate, "2026-12-28");
  assert.equal(dotted.items[0].rawVariety, "W-46");
});

test("English, mixed, and no-space variety names parse the same quantities", () => {
  const english = parseSowingExcessRequest("excess 21/12/26 15 number 60000, Vikram 77 30000");
  assert.equal(english.sowDate, "2026-12-21");
  assert.equal(english.items[0].rawVariety, "Pandurang");
  assert.equal(english.items[0].plants, 60000);
  assert.equal(english.items[1].rawVariety, "Vikram 77");
  assert.equal(english.items[1].plants, 30000);

  const noSpace = parseSowingExcessRequest("excess २१/१२/२६ १५नंबर ६००००, विक्रम७७ ३००००");
  assert.equal(noSpace.items[0].rawVariety, "Pandurang");
  assert.equal(noSpace.items[1].rawVariety, "Vikram 77");

  const mixed = parseSowingExcessRequest("excess 21/12/26 15 नंबर 60,000, विक्रम 77 30000");
  assert.equal(mixed.items[0].plants, 60000);
  assert.equal(mixed.items[1].rawVariety, "Vikram 77");

  const single = parseSowingExcessRequest("excess 21/12/26 15 number 60000");
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].rawVariety, "Pandurang");
  assert.equal(single.items[0].plants, 60000);

  const w46 = parseSowingExcessRequest("excess 23/12/26 W-46 15000");
  assert.equal(w46.sowDate, "2026-12-23");
  assert.equal(w46.items.length, 1);
  assert.equal(w46.items[0].rawVariety, "W-46");
  assert.equal(w46.items[0].plants, 15000);

  const prefixed = parseSowingExcessRequest("excess 23/12/26 W-46 15000");
  assert.equal(looksLikeSowingExcessRequestMessage("excess 23/12/26 W-46 15000"), true);
  assert.equal(prefixed.sowDate, "2026-12-23");
  assert.equal(prefixed.items[0].rawVariety, "W-46");
  assert.equal(prefixed.items[0].plants, 15000);
  assert.equal(parseSowingExcessRequest("Excess: 23/12/26 W-46 15000").items[0].plants, 15000);
  assert.equal(parseSowingExcessRequest("एक्सेस 23/12/26 W-46 15000").items[0].rawVariety, "W-46");
  assert.equal(parseSowingExcessRequest("excess sowing 23/12/26 W-46 15000").items[0].plants, 15000);

  const redLady = parseSowingExcessRequestWithCatalog("excess 03/01/27 Red lady 30000", [PAPAYA]);
  assert.equal(redLady.items[0].rawVariety, "Red Lady");
  assert.equal(redLady.items[0].subtypeId, "s-red");
  assert.equal(parseSowingExcessRequest("excess 03/01/27 redlady 30000").items[0].rawVariety, "Red Lady");
});

test("cancel sowing reads date and optional variety", () => {
  assert.deepEqual(parseSowingExcessCancel("cancel sowin 12/12/26"), {
    sowDate: "2026-12-12",
    rawVariety: "",
  });
  assert.deepEqual(parseSowingExcessCancel("cancel sowing 23-12-2026 w46"), {
    sowDate: "2026-12-23",
    rawVariety: "w46",
  });
  assert.equal(looksLikeSowingExcessCancelMessage("cancel sowing 23/12/26 W-46"), true);
  assert.equal(parseSowingExcessCancel("cancel D"), null);
  assert.equal(parseSowingExcessCancel("23-12-2026 w46"), null);
  assert.deepEqual(
    parseSowingExcessCancel("23-12-2026 w46", {
      quotedBody: "*आतापर्यंतच्या pending sowings*\n\n*२३/१२/२०२६*",
    }),
    { sowDate: "2026-12-23", rawVariety: "w46" }
  );
  const pendingQuote = "*आतापर्यंतच्या pending sowings*\n\n*२३/१२/२०२६*\n• पपई W-46";
  assert.deepEqual(parseSowingExcessCancel("cancel", { quotedBody: pendingQuote }), {
    sowDate: "2026-12-23",
    rawVariety: "",
  });
  assert.deepEqual(parseSowingExcessCancel("cancel W-46", { quotedBody: pendingQuote }), {
    sowDate: "2026-12-23",
    rawVariety: "W-46",
  });
  assert.equal(parseSowingExcessCancel("ok", { quotedBody: pendingQuote }), null);
});

test("papaya sowing slips with qty before Vikram 77 stay on the Enter-sow parser", async () => {
  const text = `दिनाक - 24/12/26
पपई सोविंग - 28,740 विक्रम 77`;
  assert.equal(looksLikeSowingExcessRequestMessage(text), false);
  assert.equal(parseSowingExcessRequest(text), null);
  assert.equal(looksLikeSowingSlipMessage(text), true);

  const resolved = parseSowingExcessRequestWithCatalog(text, [PAPAYA]);
  assert.equal(resolved, null);

  const slip = await parseSowingSlipWithCatalog(text, [PAPAYA], { useAiFallback: false });
  assert.equal(slip.sowDate, "2026-12-24");
  assert.equal(slip.items.length, 1);
  assert.equal(slip.items[0].subtypeName, "Vikram 77");
  assert.equal(slip.items[0].subtypeId, "s-vik");
  assert.equal(slip.items[0].plantsSowed, 28740);

  const withoutSowingWord = `दिनाक - 24/12/26
पपई - 28,740 विक्रम 77`;
  assert.equal(looksLikeSowingExcessRequestMessage(withoutSowingWord), false);
  assert.equal(looksLikeSowingSlipMessage(withoutSowingWord), true);
});

test("dashed sowing slips and komb messages are not compact excess requests", () => {
  const dashed = `दिनाक - 16/12/26
15 नंबर - 61,200
W46  - 7800`;
  assert.equal(looksLikeSowingExcessRequestMessage(dashed), false);
  assert.equal(parseSowingExcessRequest(dashed), null);
  assert.equal(looksLikeSowingSlipMessage(dashed), true);

  const numbered = `दिनांक 23/11/26
1) टरबूज- 8820 गणराज (8.5 pkt)
आज टोटल 8820 सोईंग झाली`;
  assert.equal(looksLikeSowingExcessRequestMessage(numbered), false);

  assert.equal(looksLikeSowingExcessRequestMessage("komb pandurang 1270"), false);
  assert.equal(parseKombWhatsappMessage("komb pandurang 1270")?.lines?.[0]?.plants, 1270);
  assert.equal(looksLikeSowingExcessRequestMessage("ok sir"), false);
});

test("personal chats and the sowing group are allowed sources", () => {
  const sowingGroup = "120363111@g.us";
  const otherGroup = "120363999@g.us";
  assert.equal(
    isSowingExcessRequestSource({ chatJid: "919876543210@s.whatsapp.net", from: "919876543210@s.whatsapp.net" }, [
      sowingGroup,
    ]),
    true
  );
  assert.equal(
    isSowingExcessRequestSource({ chatJid: sowingGroup, from: "919876543210@s.whatsapp.net" }, [sowingGroup]),
    true
  );
  assert.equal(
    isSowingExcessRequestSource({ chatJid: otherGroup, from: "919876543210@s.whatsapp.net" }, [sowingGroup]),
    false
  );
});
