/**
 * Records a WhatsApp sowing line that has no open SowingRequest, using the same
 * admin direct-sow flow the ERP uses (plant + subtype, no orders). That flow creates
 * a completed SowingRequest, so the line shows up in the sowing completions listing.
 */
import { submitDirectSow } from "../controllers/adminDirectSow.controller.js";

export async function recordUnmatchedSowingItem({ item, sowDate, shedName, laboursLadies, laboursGents, user }) {
  let statusCode = 200;
  let payload = null;
  const mockReq = {
    body: {
      plantId: String(item.plantId),
      subtypeId: String(item.subtypeId),
      plantsSowed: item.plantsSowed,
      packetsUsed: item.packetsUsed,
      sowDate,
      shedName,
      laboursLadies,
      laboursGents,
      notes: "Approved from WhatsApp sowing slip (no request)",
    },
    user,
  };
  const mockRes = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      payload = data;
      return this;
    },
  };
  await submitDirectSow(mockReq, mockRes);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    statusCode,
    requestNumber: payload?.data?.requestNumber || "",
    message: payload?.message || `Save failed (HTTP ${statusCode})`,
  };
}
