import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlantCountDelta,
  consumePositivePlantGap,
  formatDispatchGapFooter,
  formatPlantGapMessage,
  openPlantGap,
  parsePlantGapNotice,
  pendingDeltasOnDispatch,
} from "../services/secondaryHardeningDispatch/plantGap.js";
import {
  batchChoicesFromLoadedLines,
  billedQtyFromOrderRow,
  formatGapAddPick,
  formatGapBatchPick,
  incompleteVarietyLoadError,
  selectGapUnloadLines,
} from "../services/secondaryHardeningDispatch/logic.js";

test("order gap message tells both ways to apply the difference", () => {
  const text = formatPlantGapMessage({
    delta: 500,
    transportId: "1529",
    vehicle: "MH19CX1836",
    driver: "Amol Patil (7507692423)",
    crop: "Banana · G9",
  });
  assert.match(text, /\*रोप वाढवा\*/);
  assert.match(text, /\*वाढवा 500\*/);
  assert.match(text, /देवगिरी 1600 500/);
  assert.match(text, /सिंभा 26\/12 500/);
  assert.match(text, /D 1529/);
  assert.match(text, /2\) रोप वाढवणे/);

  const down = formatPlantGapMessage({ delta: -50, transportId: "1530" });
  assert.match(down, /\*रोप कमी करा\*/);
  assert.match(down, /\*कमी करा 50\*/);
  assert.match(down, /देवगिरी 1600 50/);
  assert.match(down, /सिंभा 26\/12 50/);
});

test("reply 1 on कमी करा knows the vehicle and lists batches when there are several", () => {
  const notice = `रोप कमी करा
TID 1530
गाडी: MH19CX4048
Banana
कमी करा 30
आधीच भरले 100
1) रोप कमी करणे`;
  assert.deepEqual(parsePlantGapNotice(notice), { transportId: "1530", gap: -30 });
  const choices = batchChoicesFromLoadedLines([
    { batchNumber: "RB 1600", pollyhouse: "देवगिरी", plants: 80 },
    { batchNumber: "RB 1601", pollyhouse: "पुरंदर", plants: 20 },
    { batchNumber: "RB 1600", pollyhouse: "देवगिरी", plants: 20 },
  ]);
  assert.equal(choices.length, 2);
  assert.equal(choices[0].plants, 100);
  assert.equal(choices[0].label, "देवगिरी 1600");
  const ask = formatGapBatchPick({ transportId: "1530", qty: 30, choices });
  assert.match(ask, /कमी करा \*30\*/);
  assert.match(ask, /सोइंग निवडा/);
  assert.match(ask, /1\) देवगिरी 1600 —> \*100\*/);
  assert.match(ask, /2\) पुरंदर 1601 —> \*20\*/);
  assert.match(ask, /\n------$/);
  const up = parsePlantGapNotice("TID 1530\nवाढवा 30\n2) रोप वाढवणे");
  assert.deepEqual(up, { transportId: "1530", gap: 30 });
  const add = formatGapAddPick({ transportId: "1530", qty: 30, choices });
  assert.match(add, /वाढवा \*30\*/);
  assert.match(add, /सोइंग निवडा/);
  assert.match(add, /1\) देवगिरी 1600 —> \*100\*/);
});

test("open gap is only office pending after shed load, not empty-vehicle need", () => {
  assert.equal(openPlantGap({ pendingPlantDelta: -50, shedLoadedQuantity: 100 }), -50);
  assert.equal(openPlantGap({ pendingPlantDelta: 160, shedLoadedQuantity: 9000 }), 160);
  assert.equal(openPlantGap({ pendingPlantDelta: 9000, shedLoadedQuantity: 0 }), 0);
  assert.equal(openPlantGap({ pendingPlantDelta: 0, dispatchQuantity: 9000, shedLoadedQuantity: 0 }), 0);
  assert.equal(openPlantGap({ pendingPlantDelta: 0, dispatchQuantity: 160, shedLoadedQuantity: 100 }), 0);
  const text = formatPlantGapMessage({
    delta: 60,
    loaded: 100,
    transportId: "1530",
    vehicle: "MH19CX4048",
    crop: "Banana · G9",
  });
  assert.match(text, /\*वाढवा 60\*/);
  assert.match(text, /आधीच भरले \*100\*/);
  assert.match(text, /देवगिरी 1600 60/);
  assert.match(text, /सिंभा 26\/12 60/);
  assert.doesNotMatch(text, /500/);
});

test("empty vehicle pending is ignored; loaded vehicle keeps edit delta only", () => {
  assert.equal(formatDispatchGapFooter([0, 0], { withMenu: true }), "");
  assert.deepEqual(
    pendingDeltasOnDispatch({
      orderDispatchDetails: [
        { dispatchQuantity: 9000, shedLoadedQuantity: 0, pendingPlantDelta: 9000 },
      ],
    }),
    []
  );
  assert.deepEqual(
    pendingDeltasOnDispatch({
      orderDispatchDetails: [
        { dispatchQuantity: 10000, shedLoadedQuantity: 9000, pendingPlantDelta: 1000 },
      ],
    }),
    [1000]
  );
});

test("D slip footer keeps the 1 2 3 menu for a banana vehicle", () => {
  const text = formatDispatchGapFooter([500], { withMenu: true });
  assert.match(text, /\*वाढवा 500\*/);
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

test("a normal full load does not double the vehicle qty", async () => {
  const doc = {
    orderDispatchDetails: [
      {
        orderId: "order-1",
        dispatchQuantity: 3700,
        originalDispatchQuantity: 3700,
        pendingPlantDelta: 0,
        plantGapOnLine: false,
        shedLoadedQuantity: 0,
      },
    ],
    plantsDetails: [{ quantity: 3700, totalPlants: 3700, crates: [] }],
    markModified() {},
    async save() {},
  };
  const applied = await consumePositivePlantGap(
    doc,
    { orderId: "order-1", plantRowIndex: 0 },
    { batchNumber: "RB Mix", qty: 3700 }
  );
  assert.equal(applied, false);
  assert.equal(doc.orderDispatchDetails[0].dispatchQuantity, 3700);
  assert.equal(doc.plantsDetails[0].quantity, 3700);
});

test("a named batch minus takes only that batch off the vehicle", () => {
  const lines = [
    { batchNumber: "RB 1601", batchId: "a", secondaryOutwardId: "o1", plants: 80, pollyhouse: "Purandar" },
    { batchNumber: "RB 1600", batchId: "b", secondaryOutwardId: "o2", plants: 40, pollyhouse: "Devgiri" },
  ];
  const picked = selectGapUnloadLines(lines, { batchNumber: "1601", shed: "पुरंदर" }, 50);
  assert.equal(picked.ok, true);
  assert.equal(picked.selections.length, 1);
  assert.equal(picked.selections[0].plants, 50);
  assert.equal(picked.selections[0].secondaryOutwardId, "o1");
  const missing = selectGapUnloadLines(lines, { batchNumber: "9999" }, 50);
  assert.equal(missing.ok, false);
});

test("a short variety load is rejected and a full one is kept", () => {
  const short = incompleteVarietyLoadError("Banana · G9", 100, 90);
  assert.match(short, /Banana · G9/);
  assert.match(short, /\*100\* भरायचे होते/);
  assert.match(short, /तुम्ही \*90\* च भरले/);
  assert.equal(incompleteVarietyLoadError("Banana · G9", 100, 100), "");
  assert.equal(incompleteVarietyLoadError("Banana · G9", 100, 90, 90), "");
  assert.equal(incompleteVarietyLoadError("Banana · G9", 200, 50, -50), "");
});

test("a doubled dispatchQuantity falls back to the original billed qty", () => {
  assert.equal(
    billedQtyFromOrderRow({
      dispatchQuantity: 7400,
      originalDispatchQuantity: 3700,
      crates: [{ plantCount: 3700, crateDetails: [{ crateCount: 155, plantCount: 3700 }] }],
    }),
    3700
  );
  assert.equal(
    billedQtyFromOrderRow({
      dispatchQuantity: 3700,
      originalDispatchQuantity: 3700,
      crates: [{ plantCount: 3700 }],
    }),
    3700
  );
});
