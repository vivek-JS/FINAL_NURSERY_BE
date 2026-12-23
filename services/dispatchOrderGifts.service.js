import AppError from "../utility/appError.js";
import { listGiftProductsInStock } from "./giftProductResolve.service.js";

export async function createLinkedGiftOrderForNursery() {
  throw new AppError(
    "Linked Ram Agri gift orders are disabled on this server",
    400
  );
}

export async function syncDispatchOrderGiftLines({ lines = [] } = {}) {
  if (!Array.isArray(lines) || !lines.length) {
    return { created: [], skipped: [] };
  }
  return {
    created: [],
    skipped: lines.map((row) => ({
      nurseryOrderId: row?.nurseryOrderId || row?.linkedNurseryOrderId || row?.orderId,
      productId: row?.productId,
      reason: "ram_agri_removed",
    })),
  };
}

export { listGiftProductsInStock };
