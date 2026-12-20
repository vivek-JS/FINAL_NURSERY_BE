import test from "node:test";
import assert from "node:assert/strict";
import { bookedSubtypeForReadyPlants, nurseryToken } from "../controllers/adminDirectSow.controller.js";

const plant = {
  subtypes: [
    { _id: "gh", name: "GH15" },
    { _id: "pan", name: "Pandurang" },
    { _id: "tw", name: "Taiwan" },
  ],
};

test("nursery token is the short CMS name", () => {
  assert.equal(nurseryToken({ name: "GH", code: "GHATULENUSERY" }), "GH");
  assert.equal(nurseryToken({ name: "AN", code: "ANKURNUSERY" }), "AN");
  assert.equal(nurseryToken({ name: "Rambiotek", code: "RB" }), "RB");
});

test("ready plants save GH15 as Pandurang", () => {
  assert.equal(bookedSubtypeForReadyPlants(plant, plant.subtypes[0]).name, "Pandurang");
  assert.equal(bookedSubtypeForReadyPlants(plant, plant.subtypes[2]).name, "Taiwan");
});
