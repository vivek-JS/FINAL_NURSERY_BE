import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTotalVehiclePlantNeed,
  plantRowVehicleNeed,
} from "./vehicleLoadTarget.js";

test("plant row vehicle need uses packed crate totals when free plants are included", () => {
  const row = {
    quantity: 19000,
    crates: [
      {
        plantCount: 19150,
        crateDetails: [
          { crateCount: 151, plantCount: 19026 },
          { crateCount: 1, plantCount: 124 },
        ],
      },
    ],
  };

  assert.equal(plantRowVehicleNeed(row), 19150);
  assert.equal(computeTotalVehiclePlantNeed({ plantsDetails: [row] }), 19150);
});

test("vehicle need falls back to packed order-dispatch rows without plant rows", () => {
  const dispatch = {
    plantsDetails: [],
    orderDispatchDetails: [
      {
        dispatchQuantity: 1500,
        crates: [
          {
            plantCount: 1511,
            crateDetails: [
              { crateCount: 11, plantCount: 1386 },
              { crateCount: 1, plantCount: 125 },
            ],
          },
        ],
      },
    ],
  };

  assert.equal(computeTotalVehiclePlantNeed(dispatch), 1511);
});
