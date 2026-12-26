import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeMobile,
  validateMobile,
  parseCreditAmount,
  mapRoleToken,
} from "../party/party.validators.js";

test("O07 credit 2 लाख", () => {
  assert.equal(parseCreditAmount("2 लाख"), "200000");
});

test("O05 invalid mobile", () => {
  assert.equal(validateMobile("123"), "mobile");
  assert.equal(validateMobile(normalizeMobile("919876543210")), null);
});

test("O01 role tokens", () => {
  assert.deepEqual(mapRoleToken("खरेदीदार"), ["BUYER"]);
  assert.deepEqual(mapRoleToken("both"), ["BUYER", "SUPPLIER"]);
});