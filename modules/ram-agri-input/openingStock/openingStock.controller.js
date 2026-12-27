import { parseOpeningStockCsv, dryRunOpeningStock, postOpeningStock } from "./openingStock.service.js";
import { toApiError } from "../shared/errors.js";

export async function postOpeningStockDryRun(req, res) {
  try {
    const { csv, rows } = req.body || {};
    let parsed = rows;
    if (!parsed?.length && csv) parsed = parseOpeningStockCsv(csv);
    if (!parsed?.length) {
      return res.status(400).json({ success: false, code: "VALIDATION", message: "csv or rows required" });
    }
    const result = await dryRunOpeningStock(parsed, req.user);
    return res.status(200).json({ success: true, data: result });
  } catch (e) {
    const err = toApiError(e);
    return res.status(e.status || 500).json(err);
  }
}

export async function postOpeningStockPost(req, res) {
  try {
    const { csv, rows } = req.body || {};
    let parsed = rows;
    if (!parsed?.length && csv) parsed = parseOpeningStockCsv(csv);
    if (!parsed?.length) {
      return res.status(400).json({ success: false, code: "VALIDATION", message: "csv or rows required" });
    }
    const result = await postOpeningStock(parsed, req.user);
    return res.status(200).json({ success: true, data: result });
  } catch (e) {
    const err = toApiError(e);
    return res.status(e.status || 500).json(err);
  }
}