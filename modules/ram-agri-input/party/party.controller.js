import { approveParty, savePartyFromDraft, searchParties } from "./party.service.js";
import { canApproveRamAgriParty } from "../shared/roles.js";

export async function listParties(req, res) {
  const q = req.query.q || "";
  const role = req.query.role;
  const rows = await searchParties(q, { role });
  return res.status(200).json({ success: true, data: rows });
}

export async function postApproveParty(req, res) {
  if (!canApproveRamAgriParty(req.user)) {
    return res.status(403).json({ success: false, message: "Not allowed" });
  }
  try {
    const party = await approveParty(req.params.id, req.user);
    return res.status(200).json({ success: true, data: party });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.message });
  }
}

export async function postPartyDraft(req, res) {
  try {
    const { draft, idempotencyKey } = req.body || {};
    const saved = await savePartyFromDraft(draft, { user: req.user, idempotencyKey });
    return res.status(200).json({ success: true, data: saved });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.message });
  }
}