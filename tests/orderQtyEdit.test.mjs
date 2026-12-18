import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bookingSlotId, sameBookingSlot } from "../utils/bookingSlotId.js";
import { singleLinePlantQtySet } from "../utils/plantLineItemsOrder.js";
import errorHandler from "../controllers/error.controller.js";

describe("order quantity edit helpers", () => {
  it("treats a missing stored slot as not the same slot", () => {
    assert.equal(bookingSlotId(null), "");
    assert.equal(sameBookingSlot("abc", null), false);
    assert.equal(sameBookingSlot({ _id: "slot-1" }, "slot-1"), true);
  });

  it("mirrors a 3000 → 3300 edit onto a one-line order", () => {
    assert.deepEqual(singleLinePlantQtySet([{ numberOfPlants: 3000 }], 3300), {
      "plantLineItems.0.numberOfPlants": 3300,
    });
    assert.equal(singleLinePlantQtySet([{ numberOfPlants: 3300 }], 3300), null);
    assert.equal(
      singleLinePlantQtySet([{ numberOfPlants: 1000 }, { numberOfPlants: 2000 }], 3300),
      null
    );
  });

  it("returns the error message even when the error object is circular", () => {
    const err = new Error("Plant quantity could not be saved");
    err.self = err;
    const res = {
      statusCode: 0,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
    errorHandler(err, { method: "PATCH", originalUrl: "/order/updateOrder" }, res, () => {});
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.message, "Plant quantity could not be saved");
    assert.equal(res.body.error, undefined);
  });
});
