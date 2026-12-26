import express from "express";
import { postChat } from "../channels/web/controller.js";
import { postAndroidChat } from "../channels/android/controller.js";
import { listParties, postApproveParty, postPartyDraft } from "../party/party.controller.js";
import { postBatchQty, postItem, postPrice } from "../item/item.controller.js";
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

router.get("/parties", listParties);
router.post("/parties/draft", postPartyDraft);
router.post("/parties/:id/approve", postApproveParty);

router.post("/items", postItem);
router.post("/price-lists", postPrice);
router.post("/batches", postBatchQty);

export default router;