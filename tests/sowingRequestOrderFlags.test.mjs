import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrderRequestLookup,
  lookupOrderRequest,
  requestIsSowingNow,
} from "../services/sowingRequestOrderFlags.js";

test("issued sowing is in progress for the linked order", () => {
  const lookup = buildOrderRequestLookup([
    {
      requestNumber: "SR202612020002",
      status: "issued",
      sowingInProgress: true,
      linkedOrderIds: ["6b0fbe3ae3a7d655a6223896"],
    },
    {
      requestNumber: "SR-PENDING",
      status: "pending",
      sowingInProgress: false,
      linkedOrderIds: ["6b0fbe3ae3a7d655a6223897"],
    },
  ]);
  const issued = lookupOrderRequest({ _id: "6b0fbe3ae3a7d655a6223896" }, lookup);
  const pending = lookupOrderRequest({ _id: "6b0fbe3ae3a7d655a6223897" }, lookup);
  assert.equal(requestIsSowingNow(issued), true);
  assert.equal(issued.requestNumber, "SR202612020002");
  assert.equal(requestIsSowingNow(pending), false);
  assert.equal(requestIsSowingNow(null), false);
});
