import mongoose from "mongoose";
import Merchant from "../../../models/merchant.model.js";
import escapeRegex from "../../../utility/escapeRegex.js";
import { encryptAccountNumber } from "../shared/encrypt.js";
import { toDecimal128, decToNumber } from "../shared/money.js";
import { writeAudit } from "../shared/audit.model.js";
import { HIGH_CREDIT_STAFF_THRESHOLD } from "../shared/config.js";
import { canApproveRamAgriParty } from "../shared/roles.js";
import { RamAgriError } from "../shared/errors.js";
import RamAgriIdempotency from "../shared/idempotency.model.js";
import {
  normalizeMobile,
  validateMobile,
  validateIfsc,
  validateGstin,
  parseCreditAmount,
  mapRoleToken,
} from "./party.validators.js";

function primaryPhone(doc) {
  const m = doc?.partyMobiles?.[0]?.number || doc?.phone;
  return normalizeMobile(m);
}

export async function findPartyByMobile(mobile10) {
  const m = normalizeMobile(mobile10);
  if (!m) return null;
  return Merchant.findOne({
    isRamAgriInputParty: true,
    $or: [{ phone: m }, { "partyMobiles.number": m }],
  }).lean();
}

export async function searchParties(q, { role } = {}) {
  const text = String(q || "").trim();
  if (!text) return [];
  const m = normalizeMobile(text);
  const filter = { isRamAgriInputParty: true };
  if (role === "BUYER") filter.partyRoles = "BUYER";
  if (role === "SUPPLIER") filter.partyRoles = "SUPPLIER";
  if (m.length === 10) {
    return Merchant.find({ ...filter, $or: [{ phone: m }, { "partyMobiles.number": m }] }).limit(10).lean();
  }
  const rx = new RegExp(escapeRegex(text), "i");
  return Merchant.find({
    ...filter,
    $or: [{ name: rx }, { firm: rx }, { village: rx }, { partyAliases: rx }],
  })
    .limit(10)
    .lean();
}

/** O03 similar name+village */
export async function findSimilarParties(name, village) {
  if (!name || !village) return [];
  const rx = new RegExp(`^${escapeRegex(name.trim())}$`, "i");
  return Merchant.find({
    isRamAgriInputParty: true,
    name: rx,
    village: new RegExp(`^${escapeRegex(village.trim())}$`, "i"),
  }).lean();
}

function fieldsFromDraft(draft) {
  const f = draft?.fields || draft || {};
  const get = (...keys) => {
    for (const k of keys) {
      const v = f[k] ?? f[k.replace(/\s/g, "")];
      if (v != null && String(v).trim()) return String(v).trim();
    }
    return "";
  };
  return {
    roles: mapRoleToken(get("role", "role*")) || draft.roles,
    partyType: (get("type") || "merchant").toUpperCase(),
    name: get("name", "name*"),
    firm: get("firm"),
    village: get("village", "village*"),
    taluka: get("taluka"),
    district: get("district"),
    mobile: normalizeMobile(get("mobile", "mobile*")),
    creditLimit: get("credit limit", "creditlimit"),
    creditDays: get("credit days", "creditdays"),
    accountNo: get("account no", "accountno"),
    ifsc: get("ifsc"),
    gstin: get("gstin"),
  };
}

export function onboardingMissingFields(parsed, { fromVoice } = {}) {
  const p = fieldsFromDraft(parsed);
  const miss = [];
  if (!p.roles?.length) miss.push("role");
  if (!p.name) miss.push("name");
  if (!p.village) miss.push("village");
  if (!p.mobile) miss.push("mobile");
  if (p.partyType === "FARMER") return miss.filter((x) => !["credit limit", "credit days"].includes(x));
  if (p.roles?.includes("BUYER")) {
    if (!p.creditLimit) miss.push("credit limit");
    if (!p.creditDays) miss.push("credit days");
  }
  if (fromVoice && (miss.includes("mobile") || miss.includes("account no"))) {
    miss.push("typed_confirm");
  }
  return miss;
}

/**
 * @param {object} opts
 */
export async function savePartyFromDraft(parsed, { user, idempotencyKey, staffEnteredCredit }) {
  if (!idempotencyKey) throw new RamAgriError("idempotency", "idempotencyKey required", 400);
  const prior = await RamAgriIdempotency.findOne({ key: idempotencyKey }).lean();
  if (prior?.refId) {
    const existing = await Merchant.findById(prior.refId).lean();
    if (existing) return { party: existing, created: false };
  }

  const p = fieldsFromDraft(parsed);
  const mobileErr = validateMobile(p.mobile);
  if (mobileErr) throw new RamAgriError("O05", "Invalid mobile", 400);

  const dup = await findPartyByMobile(p.mobile);
  if (dup?.partyStatus === "BLOCKED") throw new RamAgriError("O12", "Party blocked", 403);
  if (dup) {
    const sameRole =
      p.roles?.every((r) => dup.partyRoles?.includes(r)) && p.roles?.length === dup.partyRoles?.length;
    if (sameRole) return { party: dup, created: false, duplicate: "O02" };
    return { party: dup, created: false, duplicate: "O01", offerAddRole: p.roles };
  }

  const similar = await findSimilarParties(p.name, p.village);
  if (similar.length && !parsed.confirmedSameParty) {
    return { warn: "O03", similar };
  }

  const gstErr = validateGstin(p.gstin);
  if (gstErr) throw new RamAgriError("O05", "Invalid GSTIN", 400);

  let raiBank = {};
  if (p.accountNo) {
    if (!p.ifsc || validateIfsc(p.ifsc)) throw new RamAgriError("O05", "Invalid IFSC", 400);
    const enc = encryptAccountNumber(p.accountNo);
    raiBank = { ...enc, ifsc: p.ifsc.toUpperCase(), verified: false };
  }

  let raiCredit = {};
  let partyStatus = "ACTIVE";
  if (p.partyType !== "FARMER" && p.roles?.includes("BUYER")) {
    const amt = parseCreditAmount(p.creditLimit) || p.creditLimit;
    const requested = toDecimal128(amt || "0");
    const days = Number(p.creditDays) || 0;
    raiCredit = { requested, approved: toDecimal128("0"), days };
    const reqN = decToNumber(requested);
    if (reqN > HIGH_CREDIT_STAFF_THRESHOLD || staffEnteredCredit) {
      partyStatus = "PENDING";
    } else if (canApproveRamAgriParty(user)) {
      raiCredit.approved = requested;
    } else {
      partyStatus = "PENDING";
    }
  }

  const code = await Merchant.generateCode();
  const createdBy = user?._id || new mongoose.Types.ObjectId();

  const doc = await Merchant.create({
    code,
    name: p.name,
    phone: p.mobile,
    isRamAgriInputParty: true,
    partyRoles: p.roles,
    partyType: p.partyType === "FARMER" ? "FARMER" : p.partyType === "COMPANY" ? "COMPANY" : "MERCHANT",
    firm: p.firm,
    village: p.village,
    taluka: p.taluka,
    district: p.district,
    gstin: p.gstin || undefined,
    partyMobiles: [{ number: p.mobile, verified: false }],
    raiCredit: Object.keys(raiCredit).length ? raiCredit : undefined,
    raiBank: raiBank.enc ? raiBank : undefined,
    partyStatus,
    isActive: partyStatus === "ACTIVE",
    createdBy,
    category: p.roles?.includes("SUPPLIER") && p.roles?.includes("BUYER") ? "both" : p.roles?.includes("SUPPLIER") ? "supplier" : "buyer",
  });

  await RamAgriIdempotency.create({ key: idempotencyKey, refType: "Merchant", refId: doc._id });

  await writeAudit({
    who: user?._id,
    action: "party.create",
    refType: "Merchant",
    refId: doc._id,
    after: { code: doc.code, partyStatus },
  });

  return { party: doc.toObject(), created: true, partyStatus };
}

export async function approveParty(partyId, user) {
  if (!canApproveRamAgriParty(user)) throw new RamAgriError("auth", "Not allowed", 403);
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  if (m.raiCredit?.requested) {
    m.raiCredit.approved = m.raiCredit.requested;
  }
  m.partyStatus = "ACTIVE";
  m.isActive = true;
  await m.save();
  return m.toObject();
}

export function partyCanBuy(party) {
  if (!party?.partyRoles?.includes("BUYER")) return { ok: false, code: "S03" };
  if (["PENDING", "BLOCKED", "REJECTED"].includes(party.partyStatus)) return { ok: false, code: "S04" };
  return { ok: true };
}

export function partyCanSupply(party) {
  if (!party?.partyRoles?.includes("SUPPLIER")) return { ok: false, code: "P02" };
  if (["BLOCKED", "REJECTED"].includes(party.partyStatus)) return { ok: false, code: "P01" };
  return { ok: true };
}

export { primaryPhone };