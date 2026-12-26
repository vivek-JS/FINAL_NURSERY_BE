import {
  approveParty,
  savePartyFromDraft,
  listParties,
  getPartyById,
  patchParty,
  rejectParty,
  blockParty,
  addPartyRoles,
  findPartyByMobile,
  findSimilarParties,
} from "./party.service.js";
import { isRamAgriStaff } from "../shared/roles.js";
import { toApiError } from "../shared/errors.js";
import { sanitizeParty } from "../shared/sanitize.js";
import { idempotencyKeyFromRequest } from "../shared/idempotencyFromRequest.js";

const mapList = (rows) => rows.map(sanitizeParty);

export async function listPartiesHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const data = await listParties(req.query || {});
    return res.status(200).json({
      success: true,
      data: { parties: mapList(data.rows), total: data.total, page: data.page, limit: data.limit },
    });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function getPartyHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    return res.status(200).json({ success: true, data: sanitizeParty(await getPartyById(req.params.id)) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postPartyDraft(req, res) {
  try {
    const idempotencyKey = idempotencyKeyFromRequest(req);
    if (!idempotencyKey) {
      return res.status(400).json({ success: false, code: "VALIDATION", message: "Idempotency-Key required" });
    }
    const { draft, confirmedSameParty, staffEnteredCredit } = req.body || {};
    const saved = await savePartyFromDraft(
      { ...draft, ...(confirmedSameParty ? { confirmedSameParty: true } : {}) },
      { user: req.user, idempotencyKey, staffEnteredCredit }
    );
    if (saved.warn === "O03") {
      return res.status(200).json({ success: true, warn: "O03", data: { similar: mapList(saved.similar) } });
    }
    if (saved.duplicate === "O01") {
      return res.status(200).json({
        success: true,
        duplicate: "O01",
        data: { party: sanitizeParty(saved.party), offerAddRole: saved.offerAddRole },
      });
    }
    if (saved.duplicate === "O02") {
      return res.status(200).json({ success: true, duplicate: "O02", data: { party: sanitizeParty(saved.party) } });
    }
    return res.status(200).json({
      success: true,
      data: { party: sanitizeParty(saved.party), created: saved.created, partyStatus: saved.partyStatus },
    });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function patchPartyHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const party = await patchParty(req.params.id, req.user, req.body || {});
    return res.status(200).json({ success: true, data: sanitizeParty(party) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postApproveParty(req, res) {
  try {
    const party = await approveParty(req.params.id, req.user, req.body || {});
    return res.status(200).json({ success: true, data: sanitizeParty(party) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postRejectParty(req, res) {
  try {
    const party = await rejectParty(req.params.id, req.user, req.body?.reason);
    return res.status(200).json({ success: true, data: sanitizeParty(party) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postBlockParty(req, res) {
  try {
    const party = await blockParty(req.params.id, req.user, req.body?.reason);
    return res.status(200).json({ success: true, data: sanitizeParty(party) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postAddPartyRoles(req, res) {
  try {
    const party = await addPartyRoles(req.params.id, req.body?.roles, req.user);
    return res.status(200).json({ success: true, data: sanitizeParty(party) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function checkMobileHandler(req, res) {
  try {
    const mobile = req.query.mobile;
    const existing = await findPartyByMobile(mobile);
    return res.status(200).json({ success: true, data: existing ? sanitizeParty(existing) : null });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function checkSimilarHandler(req, res) {
  try {
    const { name, village } = req.query || {};
    return res.status(200).json({ success: true, data: mapList(await findSimilarParties(name, village)) });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}
