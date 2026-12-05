import express from "express";
import {
  acknowledgeWhatsAppWorkOf,
  getWhatsAppWorkOf,
  parseWorkOfMessage,
  rejectWhatsAppWorkOf,
} from "../controllers/whatsappWorkOf.controller.js";

const router = express.Router();

router.get("/pending", getWhatsAppWorkOf);
router.post("/parse-message", parseWorkOfMessage);
router.post("/:id/acknowledge", acknowledgeWhatsAppWorkOf);
router.post("/:id/reject", rejectWhatsAppWorkOf);

export default router;
