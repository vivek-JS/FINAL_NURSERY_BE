import { closeSowingStock, finishSowingAfterLoad } from "./closeSowingStock.service.js";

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

/** POST /sowing/entries/:id/close-stock — { plantsLeft } */
export async function postCloseSowingStock(req, res) {
  try {
    if (!allowed(req.user)) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to close sowing stock",
      });
    }
    const data = await closeSowingStock(req.params.id, req.body?.plantsLeft);
    return res.json({
      success: true,
      message: data.markedOld ? "Sowing marked old" : "Sowing stock updated",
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

/** POST /sowing/entries/:id/finish-after-load — { plantsLeft } */
export async function postFinishSowingAfterLoad(req, res) {
  try {
    if (!allowed(req.user)) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to close sowing stock",
      });
    }
    const data = await finishSowingAfterLoad(
      req.params.id,
      req.body?.plantsLeft,
      req.user?._id || req.user?.id
    );
    return res.json({
      success: true,
      message: "Sowing marked old",
      ...data,
    });
  } catch (err) {
    const code = Number(err?.statusCode) || Number(err?.status) || 500;
    return res.status(code >= 400 && code < 600 ? code : 500).json({
      success: false,
      message: err?.message || "Could not save",
    });
  }
}
