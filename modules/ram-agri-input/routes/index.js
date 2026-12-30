import express from "express";
import multer from "multer";
import { postChat } from "../channels/web/controller.js";
import { postAndroidChat } from "../channels/android/controller.js";
import {
  listPartiesHandler,
  getPartyHandler,
  postApproveParty,
  postPartyDraft,
  patchPartyHandler,
  postRejectParty,
  postBlockParty,
  postAddPartyRoles,
  checkMobileHandler,
  checkSimilarHandler,
} from "../party/party.controller.js";
import {
  postBatchQty,
  postItem,
  postPrice,
  listItemsHandler,
  getItemHandler,
} from "../item/item.controller.js";
import { postOpeningStockDryRun, postOpeningStockPost } from "../openingStock/openingStock.controller.js";
import { listMovementsHandler, listStockHandler } from "../stock/stock.controller.js";
import {
  listPurchaseOrdersHandler,
  getPurchaseOrderHandler,
  postPurchasePreview,
  postPurchaseOrder,
  postReceivePurchaseOrder,
  patchPurchaseOrder,
  postReadInvoice,
} from "../purchase/purchase.controller.js";
import { isRamAgriInputEnabled } from "../shared/config.js";

const router = express.Router();

function gate(req, res, next) {
  if (!isRamAgriInputEnabled()) {
    return res.status(503).json({ success: false, message: "Ram Agri Input module disabled" });
  }
  return next();
}

router.use(gate);

const invoiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = ["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"].includes(file.mimetype);
    cb(ok ? null : new Error("Only JPG/PNG/WEBP/PDF allowed for supplier invoice"), ok);
  },
});

function invoiceUploadSingle(req, res, next) {
  invoiceUpload.single("invoice")(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message || "Invoice upload failed" });
    return next();
  });
}

router.post("/chat/web", postChat);
router.post("/chat/android", postAndroidChat);

router.get("/parties", listPartiesHandler);
router.get("/parties/check-mobile", checkMobileHandler);
router.get("/parties/check-similar", checkSimilarHandler);
router.get("/parties/:id", getPartyHandler);
router.post("/parties/draft", postPartyDraft);
router.patch("/parties/:id", patchPartyHandler);
router.post("/parties/:id/approve", postApproveParty);
router.post("/parties/:id/reject", postRejectParty);
router.post("/parties/:id/block", postBlockParty);
router.post("/parties/:id/add-roles", postAddPartyRoles);

router.get("/items", listItemsHandler);
router.get("/items/:id", getItemHandler);
router.post("/items", postItem);
router.post("/price-lists", postPrice);
router.post("/batches", postBatchQty);

router.post("/opening-stock/dry-run", postOpeningStockDryRun);
router.post("/opening-stock/post", postOpeningStockPost);

router.get("/stock", listStockHandler);
router.get("/stock/movements", listMovementsHandler);

router.get("/purchase-orders", listPurchaseOrdersHandler);
router.post("/purchase-orders/read-invoice", invoiceUploadSingle, postReadInvoice);
router.post("/purchase-orders/preview", postPurchasePreview);
router.post("/purchase-orders", postPurchaseOrder);
router.post("/purchase-orders/:id/receive", postReceivePurchaseOrder);
router.patch("/purchase-orders/:id", patchPurchaseOrder);
router.get("/purchase-orders/:id", getPurchaseOrderHandler);

export default router;