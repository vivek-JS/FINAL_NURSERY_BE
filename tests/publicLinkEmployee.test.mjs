import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublicLinkEmployees } from "../services/publicLinkEmployee.service.js";

const users = [
  { _id: "u1", name: "Amol Pathak", jobTitle: "SALES" },
  { _id: "u2", name: "Prashant Shinde", jobTitle: "SALES" },
  { _id: "u3", name: "Barde Sir (Hiralal Barde)", jobTitle: "SALES" },
  { _id: "u4", name: "Gajanan P (Gajanan Patil)", jobTitle: "SALES" },
  { _id: "u5", name: "Sandip Patil ", jobTitle: "SALES" },
  { _id: "u6", name: "Chhtrapati Agro Sales (Sandip Patil)", jobTitle: "DEALER" },
];
const byId = new Map(users.map((user) => [user._id, user]));

test("link names and slugs resolve to the sales employee", () => {
  assert.equal(resolvePublicLinkEmployees({ _id: "a", name: "Mr. Amol Pathak", slug: "newfarmers" }, byId, users)[0].id, "u1");
  assert.equal(resolvePublicLinkEmployees({ _id: "b", name: "Amol PathakSir", slug: "nandurbar" }, byId, users)[0].id, "u1");
  assert.equal(resolvePublicLinkEmployees({ _id: "c", name: "Prashant Shinde", slug: "watermelon" }, byId, users)[0].id, "u2");
  assert.equal(resolvePublicLinkEmployees({ _id: "d", name: "Mr Hiralal Barde", slug: "raver-jamner" }, byId, users)[0].name, "Hiralal Barde");
  assert.equal(resolvePublicLinkEmployees({ _id: "e", name: "Shirpur", slug: "gajanan-patil" }, byId, users)[0].name, "Gajanan Patil");
  assert.equal(resolvePublicLinkEmployees({ _id: "f", name: "Mr Sandip Patil", slug: "gramin" }, byId, users)[0].name, "Sandip Patil");
});

test("unmatched links stay on the link name", () => {
  const owners = resolvePublicLinkEmployees({ _id: "g", name: "Jalgaon", slug: "jamner-watermelon" }, byId, users);
  assert.equal(owners[0].name, "Jalgaon");
});

test("assigned users win over name matching", () => {
  const owners = resolvePublicLinkEmployees(
    { _id: "h", name: "Jalgaon", slug: "jamner-watermelon", assignedUserIds: ["u2"] },
    byId,
    users
  );
  assert.equal(owners[0].id, "u2");
});
