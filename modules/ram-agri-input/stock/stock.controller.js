import { isRamAgriStaff } from "../shared/roles.js";
import { toApiError } from "../shared/errors.js";
import { listMovements, listStock } from "./stock.service.js";

export async function listStockHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const data = await listStock(req.query || {});
    return res.status(200).json({ success: true, data: { rows: data } });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function listMovementsHandler(req, res) {
  try {
    if (!isRamAgriStaff(req.user)) return res.status(403).json({ success: false, message: "Not allowed" });
    const data = await listMovements(req.query || {});
    return res.status(200).json({ success: true, data: { rows: data } });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}
