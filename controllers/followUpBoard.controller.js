import { fetchFollowUpBoard } from "../services/followUpBoard.service.js";
import { createShortTtlCache } from "../utility/shortTtlCache.js";

const cache = createShortTtlCache(45_000);

/** GET /api/v1/order/follow-up — Ram Live follow-up buckets by original delivery date. */
export const getFollowUpBoard = async (req, res) => {
  try {
    const force = String(req.headers["x-cache-bust"] || "") === "1";
    if (!force) {
      const hit = cache.get("board");
      if (hit) {
        res.setHeader("X-Cache", "HIT");
        return res.status(200).json({ success: true, ...hit, cached: true });
      }
    }
    const data = await fetchFollowUpBoard();
    cache.set("board", data);
    res.setHeader("X-Cache", "MISS");
    res.setHeader("Cache-Control", "private, max-age=15");
    return res.status(200).json({ success: true, ...data, cached: false });
  } catch (error) {
    console.error("[follow-up]", error);
    return res.status(500).json({ success: false, message: error.message || "Could not load follow-up" });
  }
};
