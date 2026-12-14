import express from "express";
import {
  getWhatsAppOrderPending,
  listWhatsAppOrderPending,
  markWhatsAppOrderPendingPlaced,
  parseWhatsAppOrderMessageToPending,
  rejectWhatsAppOrderPending,
} from "../controllers/whatsappOrderPending.controller.js";

const router = express.Router();

router.get("/", listWhatsAppOrderPending);
router.post("/parse-message", parseWhatsAppOrderMessageToPending);
router.get("/:id", getWhatsAppOrderPending);
router.post("/:id/reject", rejectWhatsAppOrderPending);
router.post("/:id/placed", markWhatsAppOrderPendingPlaced);

export default router;
