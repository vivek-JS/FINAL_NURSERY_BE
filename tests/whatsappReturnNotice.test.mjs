import assert from "node:assert/strict";
import test from "node:test";
import {
  qualifiesForReturnNotice,
  returnNoticeFromLine,
} from "../services/secondaryHardeningDispatch/returnNotice.js";

test("a return notice starts at 2000 plants", () => {
  assert.equal(qualifiesForReturnNotice(1999), false);
  assert.equal(qualifiesForReturnNotice(2000), true);
  assert.equal(qualifiesForReturnNotice("2,500"), false);
  assert.equal(qualifiesForReturnNotice(2500), true);
});

test("sowing-choice lines use qty and the vehicle id", () => {
  const notice = returnNoticeFromLine(
    { qty: 2000, plant: "Papaya", variety: "Taiwan", orderId: "abc", restoredTo: "sowing" },
    { transportId: "1479", dispatchId: "disp", rawMessage: "1" }
  );
  assert.equal(notice.qty, 2000);
  assert.equal(notice.plant, "Papaya");
  assert.equal(notice.variety, "Taiwan");
  assert.equal(notice.transportId, "1479");
  assert.equal(notice.dispatchId, "disp");
  assert.equal(notice.restoredTo, "sowing");
  assert.equal(notice.rawMessage, "1");
});

test("direct apply lines use plants", () => {
  const notice = returnNoticeFromLine({ plants: 5000, plantName: "Watermelon", subtypeName: "Prachand" });
  assert.equal(notice.qty, 5000);
  assert.equal(notice.plant, "Watermelon");
  assert.equal(notice.variety, "Prachand");
});
