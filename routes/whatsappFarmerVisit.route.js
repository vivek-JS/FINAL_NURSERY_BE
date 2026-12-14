import express from "express";
import {
  createFarmerVisitManual,
  getFarmerVisitBoardToday,
  getFarmerVisitHistorySummary,
  getTodayFarmerVisitSummary,
  listFarmerVisits,
  syncFarmerVisitHistoryFromWhatsApp,
} from "../controllers/whatsappFarmerVisit.controller.js";

const router = express.Router();

router.get("/today", getTodayFarmerVisitSummary);
router.get("/board", getFarmerVisitBoardToday);
router.get("/history", getFarmerVisitHistorySummary);
router.post("/sync-whatsapp-history", syncFarmerVisitHistoryFromWhatsApp);
router.get("/", listFarmerVisits);
router.post("/", createFarmerVisitManual);

export default router;
