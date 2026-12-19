import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AT_SHED_LOAD_SHADE,
  isRealMongoObjectId,
  resolveQuickAddShadeInput,
} from "../utility/quickAddShade.js";

describe("quick add shade", () => {
  it("does not treat AT_SHED_LOAD as a Mongo ObjectId", () => {
    assert.equal(AT_SHED_LOAD_SHADE.length, 12);
    assert.equal(isRealMongoObjectId("AT_SHED_LOAD"), false);
    assert.equal(isRealMongoObjectId("699acb76779cdf7c42175829"), true);
  });

  it("treats missing, empty, and AT_SHED_LOAD as shed-load placeholder", () => {
    for (const raw of [undefined, null, "", "  ", "AT_SHED_LOAD"]) {
      const resolved = resolveQuickAddShadeInput(raw);
      assert.equal(resolved.kind, "placeholder");
      assert.equal(resolved.shadeId, "AT_SHED_LOAD");
      assert.equal(resolved.shadeName, "Assigned at secondary shed");
    }
  });

  it("looks up a real shade ObjectId", () => {
    const resolved = resolveQuickAddShadeInput("699acb76779cdf7c42175829");
    assert.equal(resolved.kind, "lookup");
    assert.equal(resolved.shadeId, "699acb76779cdf7c42175829");
  });
});
