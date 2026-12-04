import { fetchOpsHome } from "../services/opsHome.service.js";
import { createShortTtlCache } from "../utility/shortTtlCache.js";

const cache = createShortTtlCache(60_000);

export function rememberOpsHome(startDate, endDate, data) {
  cache.set(`${startDate}|${endDate}`, data);
}

/** GET /api/v1/order/ops-home?startDate&endDate — Ram Live dashboard. */
export const getOpsHome = async (req, res) => {
  try {
    const startDate = String(req.query.startDate || "");
    const endDate = String(req.query.endDate || "");
    const force = String(req.headers["x-cache-bust"] || "") === "1";
    const key = `${startDate}|${endDate}`;
    if (!force) {
      const hit = cache.get(key);
      if (hit) {
        res.setHeader("X-Cache", "HIT");
        return res.status(200).json({ success: true, ...hit, cached: true });
      }
    }
    const result = await fetchOpsHome({ startDate, endDate });
    if (result.error) {
      return res.status(result.statusCode || 400).json({ success: false, message: result.error });
    }
    cache.set(key, result.data);
    res.setHeader("X-Cache", "MISS");
    res.setHeader("Cache-Control", "private, max-age=15");
    return res.status(200).json({ success: true, ...result.data, cached: false });
  } catch (error) {
    console.error("[ops-home]", error);
    return res.status(500).json({ success: false, message: error.message || "Could not load the dashboard" });
  }
};
