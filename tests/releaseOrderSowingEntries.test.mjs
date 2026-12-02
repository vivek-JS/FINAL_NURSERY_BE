import assert from "node:assert/strict";
import test from "node:test";
import { entryAfterOrderRelease } from "../modules/sowingEntries/releaseOrderSowingEntries.js";

test("releasing an order puts its plants back on that sowing and leaves other orders", () => {
  const next = entryAfterOrderRelease(
    {
      sourceBatchId: "batch-shershah",
      excessPlants: 500,
      orderCoveredPlants: 8500,
      linkedOrderIds: ["order-4265", "order-9"],
      orderCovers: [
        { orderId: "order-4265", plants: 8000 },
        { orderId: "order-9", plants: 500 },
      ],
    },
    "order-4265",
    [{ batchId: "batch-shershah", plants: 8000, requestNumber: "SHERSHAH" }]
  );
  assert.equal(next.restored, 8000);
  assert.equal(next.excessPlants, 8500);
  assert.equal(next.orderCoveredPlants, 500);
  assert.deepEqual(next.linkedOrderIds, ["order-9"]);
  assert.deepEqual(next.orderCovers, [{ orderId: "order-9", plants: 500 }]);
});

test("a slot-synced batch is left for the batch copy", () => {
  const next = entryAfterOrderRelease(
    {
      sourceBatchId: "batch-1",
      excessPlants: 100,
      orderCoveredPlants: 1000,
      linkedOrderIds: ["order-1"],
      orderCovers: [{ orderId: "order-1", plants: 1000 }],
    },
    "order-1",
    [],
    [],
    ["batch-1"]
  );
  assert.equal(next, null);
});

test("a linked sowing with no cover row restores from the order source", () => {
  const next = entryAfterOrderRelease(
    {
      sourceBatchId: "batch-shershah",
      sowingRequestId: "req-1",
      excessPlants: 0,
      orderCoveredPlants: 4000,
      linkedOrderIds: ["order-4265"],
      orderCovers: [],
    },
    "order-4265",
    [{ batchId: "batch-shershah", plants: 4000 }]
  );
  assert.equal(next.restored, 4000);
  assert.equal(next.excessPlants, 4000);
  assert.equal(next.orderCoveredPlants, 0);
  assert.deepEqual(next.linkedOrderIds, []);
});
