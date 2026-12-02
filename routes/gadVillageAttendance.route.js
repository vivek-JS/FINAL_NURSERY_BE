import express from "express";
import {
  approveVillageAttendance,
  getPendingVillageAttendance,
  getVillageAttendanceSummary,
  parseVillageAttendanceToPending,
  rejectVillageAttendance,
} from "../controllers/gadVillageAttendance.controller.js";

const router = express.Router();

router.get("/pending", getPendingVillageAttendance);
router.get("/summary", getVillageAttendanceSummary);
router.post("/parse-message", parseVillageAttendanceToPending);
router.post("/:id/approve", approveVillageAttendance);
router.post("/:id/reject", rejectVillageAttendance);

export default router;
