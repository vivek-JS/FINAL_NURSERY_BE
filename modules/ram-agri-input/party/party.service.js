import mongoose from "mongoose";
import Merchant from "../../../models/merchant.model.js";
import escapeRegex from "../../../utility/escapeRegex.js";
import { encryptAccountNumber } from "../shared/encrypt.js";
import { toDecimal128, decToNumber } from "../shared/money.js";
import { writeAudit } from "../shared/audit.model.js";
import { HIGH_CREDIT_STAFF_THRESHOLD } from "../shared/config.js";
import { canApproveRamAgriParty, isRamAgriStaff, isSuperAdmin } from "../shared/roles.js";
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
  const { rows } = await listParties({ q, role, limit: 10, page: 1 });
  return rows;
}

export async function listParties({ q, role, status, village, page = 1, limit = 50 } = {}) {
  const filter = { isRamAgriInputParty: true };
  if (role === "BUYER" || role === "SUPPLIER") filter.partyRoles = role;
  if (status) filter.partyStatus = status;
  if (village) filter.village = new RegExp(escapeRegex(String(village).trim()), "i");
  const text = String(q || "").trim();
  if (text) {
    const m = normalizeMobile(text);
    if (m.length === 10) filter.$or = [{ phone: m }, { "partyMobiles.number": m }];
    else {
      const rx = new RegExp(escapeRegex(text), "i");
      filter.$or = [{ name: rx }, { firm: rx }, { village: rx }, { partyAliases: rx }, { code: rx }];
    }
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const pg = Math.max(Number(page) || 1, 1);
  const [rows, total] = await Promise.all([
    Merchant.find(filter).sort({ name: 1 }).skip((pg - 1) * lim).limit(lim).lean(),
    Merchant.countDocuments(filter),
  ]);
  return { rows, total, page: pg, limit: lim };
}

export async function getPartyById(id) {
  const m = await Merchant.findOne({ _id: id, isRamAgriInputParty: true }).lean();
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  return m;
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
    const approver = canApproveRamAgriParty(user);
    if (approver && isSuperAdmin(user)) {
      raiCredit.approved = requested;
      partyStatus = "ACTIVE";
    } else if (reqN > HIGH_CREDIT_STAFF_THRESHOLD || staffEnteredCredit) {
      partyStatus = "PENDING";
    } else if (approver) {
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

export async function approveParty(partyId, user, { approvedLimit, creditDays } = {}) {
  if (!canApproveRamAgriParty(user)) throw new RamAgriError("auth", "Not allowed", 403);
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  if (m.raiCredit?.requested) {
    m.raiCredit.approved = approvedLimit != null ? toDecimal128(approvedLimit) : m.raiCredit.requested;
    if (creditDays != null) m.raiCredit.days = Number(creditDays);
  }
  m.partyStatus = "ACTIVE";
  m.partyRejectReason = "";
  m.isActive = true;
  await m.save();
  await writeAudit({ who: user?._id, action: "party.approve", refType: "Merchant", refId: m._id });
  return m.toObject();
}

export async function rejectParty(partyId, user, reason) {
  if (!canApproveRamAgriParty(user)) throw new RamAgriError("auth", "Not allowed", 403);
  if (!String(reason || "").trim()) throw new RamAgriError("O05", "Reason required", 400);
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  m.partyStatus = "REJECTED";
  m.partyRejectReason = String(reason).trim();
  m.isActive = false;
  await m.save();
  await writeAudit({ who: user?._id, action: "party.reject", refType: "Merchant", refId: m._id });
  return m.toObject();
}

export async function blockParty(partyId, user, reason) {
  if (!canApproveRamAgriParty(user)) throw new RamAgriError("auth", "Not allowed", 403);
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  m.partyStatus = "BLOCKED";
  m.partyRejectReason = String(reason || "").trim() || "Blocked";
  m.isActive = false;
  await m.save();
  await writeAudit({ who: user?._id, action: "party.block", refType: "Merchant", refId: m._id });
  return m.toObject();
}

export async function addPartyRoles(partyId, roles, user) {
  if (!canApproveRamAgriParty(user) && !isRamAgriStaff(user)) {
    throw new RamAgriError("auth", "Not allowed", 403);
  }
  const want = (roles || []).map((r) => String(r).toUpperCase()).filter((r) => r === "BUYER" || r === "SUPPLIER");
  if (!want.length) throw new RamAgriError("O05", "roles required", 400);
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  if (m.partyStatus === "BLOCKED") throw new RamAgriError("O12", "Party blocked", 403);
  const merged = [...new Set([...(m.partyRoles || []), ...want])];
  m.partyRoles = merged;
  if (merged.includes("SUPPLIER") && merged.includes("BUYER")) m.category = "both";
  else if (merged.includes("SUPPLIER")) m.category = "supplier";
  else m.category = "buyer";
  await m.save();
  return m.toObject();
}

export async function patchParty(partyId, user, body) {
  const m = await Merchant.findOne({ _id: partyId, isRamAgriInputParty: true });
  if (!m) throw new RamAgriError("not_found", "Party not found", 404);
  if (m.partyStatus === "BLOCKED") throw new RamAgriError("O12", "Party blocked", 403);
  for (const k of ["firm", "taluka", "district", "village", "gstin", "licences"]) {
    if (body[k] !== undefined) m[k] = body[k];
  }
  if (body.gstin) {
    const gstErr = validateGstin(body.gstin);
    if (gstErr) throw new RamAgriError("O05", "Invalid GSTIN", 400);
  }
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