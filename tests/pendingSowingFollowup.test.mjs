import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPendingSowingFollowupMessage,
  pendingFollowupRequests,
  requestHasMatchingSowing,
} from "../services/pendingSowingFollowup.service.js";

const TODAY = "2026-12-22";
const YESTERDAY = "2026-12-21";

const SUPERSON = {
  _id: "r-sup",
  plantName: "Papaya",
  subtypeName: "Superson",
  packetsIssued: 11,
  tentativePlantsPerPacket: 600,
  requestedDate: "2026-12-14",
  linkedOrderIds: ["o1", "o2"],
  isExcessiveSowing: false,
};

const PANDURANG = {
  _id: "r-pan",
  plantName: "Papaya",
  subtypeName: "Pandurang",
  packetsIssued: 15,
  tentativePlantsPerPacket: 4000,
  notes: "WhatsApp excess · sow 2026-12-21 · 60000 plants",
  requestedDate: "2026-12-22",
  linkedOrderIds: [],
  isExcessiveSowing: true,
};

const VIKRAM = {
  _id: "r-vik",
  plantName: "Papaya",
  subtypeName: "Vikram 77",
  packetsIssued: 50,
  tentativePlantsPerPacket: 600,
  notes: "WhatsApp excess · sow 2026-12-21 · 30000 plants",
  linkedOrderIds: [],
  isExcessiveSowing: true,
};

test("follow-up message is day-wise, Marathi, and has no sowing ids or packets", () => {
  const text = buildPendingSowingFollowupMessage({
    requests: [VIKRAM, SUPERSON, PANDURANG],
    todayYmd: TODAY,
    yesterdayYmd: YESTERDAY,
  });

  assert.match(text, /^\*आतापर्यंतच्या pending sowings\*/);
  assert.match(text, /\*१४\/१२\/२०२६\* · ही sowing देऊन \*८ दिवस उशीर\*/);
  assert.match(text, /\*काल \(२१\/१२\/२०२६\)\* · ही sowing देऊन \*१ दिवस उशीर\*/);
  assert.match(text, /पपई सुपरसन — ~६,६०० रोपे — २ ऑर्डर/);
  assert.match(text, /पपई पांडुरंग — ~६०,००० रोपे — Excess/);
  assert.match(text, /पपई विक्रम ७७ — ~३०,००० रोपे — Excess/);
  assert.doesNotMatch(text, /SR2026/);
  assert.doesNotMatch(text, /pkt|पॅकेट/);
  assert.doesNotMatch(text, /Not sown|#5139/);
  assert.doesNotMatch(text, /नमस्कार/);
});

test("matching sowing drops that request from the follow-up", () => {
  const matched = new Set(["r-pan"]);
  assert.equal(requestHasMatchingSowing(PANDURANG, matched), true);
  assert.equal(requestHasMatchingSowing(VIKRAM, matched), false);
  const pending = pendingFollowupRequests([PANDURANG, VIKRAM, SUPERSON], matched);
  assert.deepEqual(
    pending.map((row) => row._id),
    ["r-vik", "r-sup"]
  );
  const text = buildPendingSowingFollowupMessage({
    requests: pending,
    todayYmd: TODAY,
    yesterdayYmd: YESTERDAY,
  });
  assert.doesNotMatch(text, /पांडुरंग/);
  assert.match(text, /विक्रम ७७/);
});

test("completed or already sowed requests are treated as matched", () => {
  assert.equal(requestHasMatchingSowing({ ...PANDURANG, sowingCompleted: true }), true);
  assert.equal(requestHasMatchingSowing({ ...PANDURANG, sowedQuantity: 1200 }), true);
});

test("empty pending list builds no message", () => {
  assert.equal(
    buildPendingSowingFollowupMessage({ requests: [], todayYmd: TODAY, yesterdayYmd: YESTERDAY }),
    ""
  );
});
