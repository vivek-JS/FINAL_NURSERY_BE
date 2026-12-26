import express from "express";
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
import { postOpeningStockDryRun } from "../openingStock/openingStock.controller.js";
import { isRamAgriInputEnabled } from "../shared/config.js";

const router = express.Router();

function gate(req, res, next) {
  if (!isRamAgriInputEnabled()) {
    return res.status(503).json({ success: false, message: "Ram Agri Input module disabled" });
  }
  return next();
}

router.use(gate);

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

export default router;