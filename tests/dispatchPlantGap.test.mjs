import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlantCountDelta,
  consumePositivePlantGap,
  formatDispatchGapFooter,
  formatPlantGapMessage,
  openPlantGap,
} from "../services/dispatchPlantGap.service.js";
import { incompleteVarietyLoadError } from "../services/whatsappHardeningLoadApply.service.js";

test("order gap message tells both ways to apply the difference", () => {
  const text = formatPlantGapMessage({
    delta: 500,
    transportId: "1529",
    vehicle: "MH19CX1836",
    driver: "Amol Patil (7507692423)",
    crop: "Banana · G9",
  });
  assert.match(text, /\*रोप वाढवा\*/);
  assert.match(text, /फरक \*500\*/);
  assert.match(text, /देवगिरी 1600 500/);
  assert.match(text, /सिंभा 26\/12 500/);
  assert.match(text, /D 1529/);
  assert.match(text, /2\) रोप वाढवणे/);

  const down = formatPlantGapMessage({ delta: -500, transportId: "1529" });
  assert.match(down, /\*रोप कमी करा\*/);
  assert.match(down, /फरक \*500\*/);
});

test("plants already loaded are taken out of the difference", () => {
  assert.equal(openPlantGap({ pendingPlantDelta: 160, shedLoadedQuantity: 100 }), 60);
  assert.equal(openPlantGap({ pendingPlantDelta: 160, shedLoadedQuantity: 0 }), 160);
  assert.equal(openPlantGap({ pendingPlantDelta: 160, shedLoadedQuantity: 200 }), 0);
  const text = formatPlantGapMessage({
    delta: 60,
    loaded: 100,
    transportId: "1530",
    vehicle: "MH19CX4048",
    crop: "Banana · G9",
  });
  assert.match(text, /फरक \*60\*/);
  assert.match(text, /आधीच भरले \*100\*/);
  assert.match(text, /देवगिरी 1600 60/);
  assert.match(text, /सिंभा 26\/12 60/);
  assert.doesNotMatch(text, /500/);
});

test("D slip footer keeps the 1 2 3 menu for a banana vehicle", () => {
  const text = formatDispatchGapFooter([500], { withMenu: true });
  assert.match(text, /\*रोप वाढवा\*/);
  assert.match(text, /1\) रोप कमी करणे/);
  assert.match(text, /3\) पूर्ण गाडी खाली करणे/);
});

test("adding the gap keeps the crate size and the new plant total", () => {
  const plant = {
    quantity: 100,
    totalPlants: 100,
    crates: [
      {
        cavityName: "8",
        crateCount: 4,
        plantCount: 96,
        crateDetails: [{ crateCount: 4, plantCount: 96 }],
      },
      {
        cavityName: "8",
        crateCount: 1,
        plantCount: 4,
        crateDetails: [{ crateCount: 1, plantCount: 4 }],
      },
    ],
  };
  applyPlantCountDelta(plant, 500);
  const plants = plant.crates.reduce((sum, crate) => {
    const detail = crate.crateDetails?.[0];
    return sum + (Number(detail?.plantCount) || 0);
  }, 0);
  assert.equal(plants, 600);
  assert.equal(plant.quantity, 600);
  assert.equal(plant.totalPlants, 600);
});

test("a dispatch quantity change is not added again when the gap is loaded", async () => {
  const doc = {
    orderDispatchDetails: [
      {
        orderId: "order-1",
        dispatchQuantity: 150,
        pendingPlantDelta: 50,
        plantGapOnLine: true,
        shedLoadedQuantity: 0,
      },
    ],
    plantsDetails: [{ quantity: 150, totalPlants: 150, crates: [] }],
    markModified() {},
    async save() {},
  };
  const applied = await consumePositivePlantGap(
    doc,
    { orderId: "order-1", plantRowIndex: 0 },
    { batchNumber: "1600", qty: 50 }
  );
  assert.equal(applied, true);
  assert.equal(doc.orderDispatchDetails[0].dispatchQuantity, 150);
  assert.equal(doc.orderDispatchDetails[0].pendingPlantDelta, 0);
  assert.equal(doc.plantsDetails[0].quantity, 150);
});

test("a short variety load is rejected and a full one is kept", () => {
  const short = incompleteVarietyLoadError("Banana · G9", 100, 90);
  assert.match(short, /Banana · G9/);
  assert.match(short, /\*100\* भरायचे होते/);
  assert.match(short, /तुम्ही \*90\* च भरले/);
  assert.equal(incompleteVarietyLoadError("Banana · G9", 100, 100), "");
  assert.equal(incompleteVarietyLoadError("Banana · G9", 100, 90, 90), "");
});
