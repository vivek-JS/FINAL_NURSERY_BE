import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildNameMaps,
  groupWalletByVariety,
  buildDealerListRow,
  countDealerOrders,
} from "../services/dealerList.service.js";

const plants = [
  {
    _id: "p1",
    name: "Banana",
    subtypes: [
      { _id: "s1", name: "G9" },
      { _id: "s2", name: "Vasai" },
    ],
  },
  { _id: "p2", name: "Watermelon", subtypes: [{ _id: "s3", name: "Simbha" }] },
];
const nameMaps = buildNameMaps(plants);

describe("dealerList", () => {
  it("adds up slots of the same variety and keeps varieties apart", () => {
    const rows = groupWalletByVariety(
      [
        { plantType: "p1", subType: "s1", bookingSlot: "a", quantity: 5000, bookedQuantity: 2000 },
        { plantType: "p1", subType: "s1", bookingSlot: "b", quantity: 3000, bookedQuantity: 3000 },
        { plantType: "p2", subType: "s3", bookingSlot: "a", quantity: 10000, bookedQuantity: 0 },
      ],
      nameMaps
    );
    assert.deepEqual(
      rows.map((r) => [r.plantName, r.variety, r.quantity, r.booked, r.remaining]),
      [
        ["Banana", "G9", 8000, 5000, 3000],
        ["Watermelon", "Simbha", 10000, 0, 10000],
      ]
    );
  });

  it("does not invent a variety name when the subtype id was not loaded", () => {
    const maps = buildNameMaps([{ _id: "p1", name: "Banana", subtypes: [{ name: "G9" }] }]);
    const [row] = groupWalletByVariety(
      [{ plantType: "p1", subType: "s1", quantity: 10, bookedQuantity: 0 }],
      maps
    );
    assert.equal(row.variety, "Unknown variety");
  });

  it("counts an order once when the dealer is both dealer and salesperson", () => {
    const counts = countDealerOrders(
      [
        { dealer: "d1", salesPerson: "d1", orderStatus: "COMPLETED" },
        { dealer: "d1", salesPerson: "staff", orderStatus: "DISPATCHED" },
        { dealer: "d1", salesPerson: "d1", orderStatus: "CANCELLED" },
        { salesPerson: "d2", orderStatus: "PARTIALLY_COMPLETED" },
      ],
      ["d1", "d2"]
    );
    assert.deepEqual(counts.get("d1"), { totalOrders: 2, deliveredOrders: 1 });
    assert.deepEqual(counts.get("d2"), { totalOrders: 1, deliveredOrders: 1 });
  });

  it("labels a variety missing from the catalogue instead of dropping its plants", () => {
    const [row] = groupWalletByVariety(
      [{ plantType: "p9", subType: "s9", quantity: 100, bookedQuantity: 0 }],
      nameMaps
    );
    assert.equal(row.plantName, "Unknown plant");
    assert.equal(row.variety, "Unknown variety");
    assert.equal(row.quantity, 100);
  });

  it("dealer row totals equal the sum of its varieties", () => {
    const row = buildDealerListRow(
      { _id: "d1", name: "Gurukrupa Sales", phoneNumber: 9999999999, defaultVillage: "Mangrul" },
      {
        availableAmount: 1500,
        entries: [
          { plantType: "p1", subType: "s1", quantity: 2800, bookedQuantity: 2800 },
          { plantType: "p1", subType: "s2", quantity: 2500, bookedQuantity: 500 },
        ],
      },
      nameMaps
    );
    assert.equal(row.totalQuantity, 5300);
    assert.equal(row.totalBooked, 3300);
    assert.equal(row.totalRemaining, 2000);
    assert.equal(row.availableAmount, 1500);
    assert.equal(row.location.village, "Mangrul");
    assert.equal(row.varieties.length, 2);
  });

  it("updated time is the later of the dealer record and the wallet", () => {
    const row = buildDealerListRow(
      { _id: "d1", name: "Sambha", updatedAt: "2026-03-28T03:47:51.502Z" },
      { availableAmount: 0, updatedAt: "2026-12-20T04:35:45.997Z", entries: [] },
      nameMaps
    );
    assert.equal(row.updatedAt, "2026-12-20T04:35:45.997Z");
  });

  it("dealer without a wallet gets zero totals and no varieties", () => {
    const row = buildDealerListRow({ _id: "d2", name: "New Dealer" }, undefined, nameMaps);
    assert.deepEqual(row.varieties, []);
    assert.equal(row.totalQuantity, 0);
    assert.equal(row.availableAmount, 0);
  });
});
