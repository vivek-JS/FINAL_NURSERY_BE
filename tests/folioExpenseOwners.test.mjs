import assert from "node:assert/strict";
import test from "node:test";
import { folioOwnerByKey, folioOwnerByPhone } from "../services/folioExpenseOwners.js";

test("vivek and shruti are separate ledgers on the same category list", () => {
  assert.equal(folioOwnerByPhone("7588686453")?.key, "vivek");
  assert.equal(folioOwnerByPhone("917588686453")?.name, "Vivek");
  assert.equal(folioOwnerByPhone("9405679107")?.key, "shruti");
  assert.equal(folioOwnerByPhone("919405679107")?.name, "Shruti");
  assert.equal(folioOwnerByPhone("9999999999"), null);
  assert.equal(folioOwnerByKey("shruti").phone, "9405679107");
  assert.equal(folioOwnerByKey("someone").key, "vivek");
});
