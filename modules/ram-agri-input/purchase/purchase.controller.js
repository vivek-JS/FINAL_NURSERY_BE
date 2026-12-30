import { isRamAgriStaff } from "../shared/roles.js";
import { toApiError } from "../shared/errors.js";
import { idempotencyKeyFromRequest } from "../shared/idempotencyFromRequest.js";
import {
  buildPurchasePreview,
  confirmPurchaseOrder,
  getPurchaseOrderById,
  listPurchaseOrders,
  normalizePurchaseDraft,
  purchaseErrorReply,
  receivePurchaseOrderGoods,
  updatePurchaseOrder,
} from "./purchase.service.js";
import { readPurchaseInvoice } from "./invoiceOcr.service.js";

function staffOnly(req, res) {
  if (!isRamAgriStaff(req.user)) {
    res.status(403).json({ success: false, message: "Not allowed" });
    return false;
  }
  return true;
}

export async function listPurchaseOrdersHandler(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const data = await listPurchaseOrders(req.query || {});
    return res.status(200).json({ success: true, data });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function getPurchaseOrderHandler(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const data = await getPurchaseOrderById(req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postReadInvoice(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ success: false, message: "Invoice photo or PDF required" });
    }
    const data = await readPurchaseInvoice(req.file.buffer, req.file.mimetype);
    return res.status(200).json({ success: true, data });
  } catch (e) {
    return res.status(e.status || 400).json(toApiError(e));
  }
}

export async function postPurchasePreview(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const preview = await buildPurchasePreview(normalizePurchaseDraft(req.body || {}));
    if (preview.status !== "ok") {
      return res.status(400).json({
        success: false,
        code: preview.status,
        message: purchaseErrorReply(preview),
        data: preview,
      });
    }
    return res.status(200).json({ success: true, data: preview });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postPurchaseOrder(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const idempotencyKey = idempotencyKeyFromRequest(req);
    if (!idempotencyKey) {
      return res.status(400).json({ success: false, code: "VALIDATION", message: "Idempotency-Key required" });
    }
    const result = await confirmPurchaseOrder({
      draft: normalizePurchaseDraft(req.body || {}),
      user: req.user,
      idempotencyKey,
      source: "web",
    });
    if (!result.order) {
      return res.status(400).json({
        success: false,
        code: result.status,
        message: purchaseErrorReply(result),
        data: result,
      });
    }
    return res.status(result.created ? 201 : 200).json({ success: true, data: result });
  } catch (e) {
    if (e?.code === 11000) {
      return res.status(409).json({ success: false, message: "Duplicate invoice or purchase order" });
    }
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function patchPurchaseOrder(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const result = await updatePurchaseOrder({
      orderId: req.params.id,
      draft: normalizePurchaseDraft(req.body || {}),
      user: req.user,
    });
    if (!result.order) {
      return res.status(400).json({
        success: false,
        code: result.status,
        message: purchaseErrorReply(result),
        data: result,
      });
    }
    return res.status(200).json({ success: true, data: result });
  } catch (e) {
    if (e?.code === 11000) {
      return res.status(409).json({ success: false, message: "Duplicate invoice or purchase order" });
    }
    return res.status(e.status || 500).json(toApiError(e));
  }
}

export async function postReceivePurchaseOrder(req, res) {
  try {
    if (!staffOnly(req, res)) return;
    const idempotencyKey = idempotencyKeyFromRequest(req);
    if (!idempotencyKey) {
      return res.status(400).json({ success: false, code: "VALIDATION", message: "Idempotency-Key required" });
    }
    const data = await receivePurchaseOrderGoods({
      orderId: req.params.id,
      user: req.user,
      idempotencyKey,
    });
    return res.status(200).json({ success: true, data });
  } catch (e) {
    return res.status(e.status || 500).json(toApiError(e));
  }
}
