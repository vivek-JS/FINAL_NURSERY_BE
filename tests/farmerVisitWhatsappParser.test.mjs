import assert from "node:assert/strict";
import {
  buildVisitUniqueKey,
  isCountableFarmerVisit,
  looksLikeFarmerVisitCaption,
  parseFarmerVisitCaption,
  parseFarmerVisitCaptions,
} from "../services/farmerVisitWhatsappParser.service.js";
import {
  buildFarmerVisitBoard,
  formatTodayFarmerVisitSummary,
  shortEmployeeName,
} from "../services/farmerVisitSummary.service.js";
import { inboundSenderPhone10 } from "../services/whatsappFarmerVisitInbound.service.js";

assert.equal(looksLikeFarmerVisitCaption("संतोष कोळी तोरखेडा", { hasMedia: true }), true);
assert.equal(looksLikeFarmerVisitCaption("RB_1601 500", { hasMedia: true }), false);
assert.equal(
  looksLikeFarmerVisitCaption(
    "गजाननजी, पपईच्या जोरात बुकिंग चालू झालेली आहे, पंधरा नंबरच्या सगळीकडे तुमचा भाग सोडून. पूर्ण ताकद लावा.",
    { hasMedia: false }
  ),
  false
);
assert.equal(
  looksLikeFarmerVisitCaption("Welcome, शेजय. शे, तुमच्यासाठी planning कधी आणि किती रोपांचे करावे", {
    hasMedia: false,
  }),
  false
);
assert.equal(looksLikeFarmerVisitCaption("विवेक चौधरी भेट", { hasMedia: false }), true);
assert.equal(looksLikeFarmerVisitCaption("शरद पटेल", { hasMedia: true }), true);
assert.equal(looksLikeFarmerVisitCaption("ओ के सरजी", { hasMedia: false }), false);
assert.equal(
  looksLikeFarmerVisitCaption("Best Plot kunacha aahe ya gavat aapla?", { hasMedia: false }),
  false
);
assert.equal(
  isCountableFarmerVisit({
    rawMessage: "Best Plot kunacha aahe ya gavat aapla?",
    hasPhoto: false,
  }),
  false
);
assert.equal(
  looksLikeFarmerVisitCaption("Today plot Visit at Padalada\nVilas Patil", { hasMedia: true }),
  true
);

const bhet = parseFarmerVisitCaption("विवेक चौधरी भेट");
assert.equal(bhet.farmerName, "विवेक चौधरी");
assert.equal(bhet.villageName, "");

const a = parseFarmerVisitCaption("संतोष कोळी तोरखेडा");
assert.equal(a.farmerName, "संतोष कोळी");
assert.equal(a.villageName, "तोरखेडा");

const b = parseFarmerVisitCaption("जितेंद्र कोळी तोरखेडा");
assert.equal(b.farmerName, "जितेंद्र कोळी");
assert.equal(b.villageName, "तोरखेडा");

const c = parseFarmerVisitCaption("Padsthal, ( Indapur)\nMahesh Kolekar & Dealer Prakash Madakar");
assert.equal(c.villageName, "Padsthal");
assert.equal(c.talukaName, "Indapur");
assert.equal(c.farmerName, "Mahesh Kolekar");
assert.equal(c.dealerName, "Prakash Madakar");

const multi = parseFarmerVisitCaptions("संतोष कोळी & जितेंद्र कोळी तोरखेडा");
assert.equal(multi.length, 2);
assert.equal(multi[0].farmerName, "संतोष कोळी");
assert.equal(multi[1].farmerName, "जितेंद्र कोळी");
assert.equal(multi[0].villageName, "तोरखेडा");

const dash = parseFarmerVisitCaption("Santosh Koli - Torkheda");
assert.equal(dash.farmerName, "Santosh Koli");
assert.equal(dash.villageName, "Torkheda");

const key = buildVisitUniqueKey({
  visitDate: "2026-12-11",
  employeePhone10: "917447766452",
  farmerName: "संतोष कोळी",
  villageName: "तोरखेडा",
});
assert.match(key, /^2026-12-11\|7447766452\|/);

const summary = formatTodayFarmerVisitSummary([
  { farmerName: "संतोष कोळी", villageName: "तोरखेडा", talukaName: "", dealerName: "" },
  { farmerName: "जितेंद्र कोळी", villageName: "तोरखेडा", talukaName: "", dealerName: "" },
]);
assert.equal(summary.uniqueFarmers, 2);
assert.match(summary.text, /Today Farmer visit at/);
assert.match(summary.text, /तोरखेडा/);

const pad = formatTodayFarmerVisitSummary([
  {
    farmerName: "Mahesh Kolekar",
    villageName: "Padsthal",
    talukaName: "Indapur",
    dealerName: "Prakash Madakar",
  },
]);
assert.match(pad.text, /Padsthal, \( Indapur\)/);
assert.match(pad.text, /Mahesh Kolekar & Dealer Prakash Madakar/);

assert.equal(shortEmployeeName("Gajanan P (Gajanan Patil)", "7447766452"), "Gajanan");

const board = buildFarmerVisitBoard([
  {
    _id: "1",
    employeePhone10: "7447766452",
    employeeName: "Gajanan P (Gajanan Patil)",
    farmerName: "संतोष कोळी",
    villageName: "तोरखेडा",
  },
  {
    _id: "2",
    employeePhone10: "7447766452",
    employeeName: "Gajanan P (Gajanan Patil)",
    farmerName: "जितेंद्र कोळी",
    villageName: "तोरखेडा",
  },
  {
    _id: "3",
    employeePhone10: "9876543210",
    employeeName: "Amol Pathak",
    farmerName: "Ramesh",
    villageName: "Shirpur",
  },
]);
assert.equal(board.employeeCount, 2);
assert.equal(board.employees[0].name, "Gajanan");
assert.equal(board.employees[0].uniqueFarmers, 2);
assert.equal(board.employees[1].name, "Amol");
assert.equal(board.employees[1].uniqueFarmers, 1);

const group = "917588686452-1482121299@g.us";
assert.equal(
  inboundSenderPhone10({ chatJid: group, from: group, senderPhone: "919011076452" }),
  "9011076452"
);
assert.equal(inboundSenderPhone10({ chatJid: group, from: group, senderPhone: "" }), "");
assert.equal(
  inboundSenderPhone10({ chatJid: "919011076452@s.whatsapp.net", from: "919011076452@s.whatsapp.net" }),
  "9011076452"
);

console.log("farmerVisitWhatsappParser.test.mjs ok");
