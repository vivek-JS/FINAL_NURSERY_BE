import { mixSowingRemainder } from "./mixRemainder.service.js";

const ALLOWED = new Set([
  "SUPER_ADMIN",
  "SUPERADMIN",
  "OFFICE_ADMIN",
  "OFFICEADMIN",
  "SECONDARY",
  "SECONDARY_ADMIN",
  "SHED",
  "SHED_OPS",
]);

function allowed(user) {
  const role = String(user?.jobTitle || user?.role || "").toUpperCase();
  return ALLOWED.has(role);
}

/** POST /sowing/entries/:id/mix-remainder — { plants } */
export async function postMixSowingRemainder(req, res) {
  try {
    if (!allowed(req.user)) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to move sowing plants",
      });
    }
    const data = await mixSowingRemainder(req.params.id, req.body?.plants);
    return res.json({
      success: true,
      message: data.created ? "Mix sowing ready" : "Added to Mix sowing",
      ...data,
    });
  } catch (err) {
    const code = Number(err?.status) || 500;
    return res.status(code >= 400 && code < 600 ? code : 500).json({
      success: false,
      message: err?.message || "Could not save",
    });
  }
}
