import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dcLabelsOnOrder, partitionDcLabels } from "../services/voidDeliveryChallan.service.js";

describe("voidDeliveryChallan", () => {
  it("reads official, non-billable, and shared labels", () => {
    const labels = dcLabelsOnOrder({
      officialDeliveryChallanNumber: "R3660",
      officialNonBillableDeliveryChallanNumber: "",
      deliveryChallanInvoiceNumber: "R3660",
    });
    assert.deepEqual(
      labels.map((label) => label.kind),
      ["official", "shared"]
    );
  });

  it("cancels a number that no other dispatched order still uses", () => {
    const labels = [{ kind: "official", number: "R3660" }];
    const { cancel, release } = partitionDcLabels(labels, []);
    assert.equal(cancel.length, 1);
    assert.equal(release.length, 0);
  });

  it("keeps a number that another dispatched order still prints", () => {
    const labels = [{ kind: "official", number: "R3660" }];
    const { cancel, release } = partitionDcLabels(labels, ["R3660"]);
    assert.equal(cancel.length, 0);
    assert.equal(release[0].number, "R3660");
  });
});
