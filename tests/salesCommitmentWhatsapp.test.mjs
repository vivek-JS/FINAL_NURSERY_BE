import assert from "node:assert/strict";
import {
  looksLikeCommitmentSheet,
  parseCommitmentSheetItems,
} from "../services/salesCommitmentWhatsapp.service.js";
import { looksLikeFarmerVisitCaption } from "../services/farmerVisitWhatsappParser.service.js";

assert.equal(looksLikeCommitmentSheet("★My Commitment Sheet★\n1) आज 05 कॉल"), true);
assert.equal(looksLikeCommitmentSheet("शरद पटेल"), false);

const items = parseCommitmentSheetItems(
  ".★My Commitment Sheet★\n\n1)~आज 05 कॉल करणे.\n2)~आज ,पाचोरा, भडगाव, पिचडे,जाणे\n\nGood Morning sir ."
);
assert.equal(items.length, 2);
assert.match(items[0], /कॉल/);
assert.match(items[1], /पाचोरा/);

assert.equal(looksLikeFarmerVisitCaption("ओ के सरजी", { hasMedia: false }), false);
assert.equal(looksLikeFarmerVisitCaption("ओ के\nसरजी", { hasMedia: false }), false);
assert.equal(looksLikeFarmerVisitCaption("सरजी", { hasMedia: false }), false);
assert.equal(
  looksLikeFarmerVisitCaption(
    ".★My Commitment Sheet★\n1)~आज 05 कॉल करणे.\n2)~आज पाचोरा",
    { hasMedia: false }
  ),
  false
);

console.log("salesCommitmentWhatsapp.test.mjs ok");
