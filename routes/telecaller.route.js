import express from "express";
import { authenticateToken, authorizeRoles } from "../middlewares/auth.middleware.js";
import {
  getCallsToday,
  getDoseSchedules,
  getPlantedFarmers,
  postCallOutcome,
  postDoseSchedule,
  postPublishSchedule,
  postSendDose,
  postUnmarkDose,
  putDoseSchedule,
  putLagwadDate,
} from "../controllers/telecaller.controller.js";

const router = express.Router();
const writers = authorizeRoles([
  "SUPER_ADMIN",
  "SUPERADMIN",
  "ADMIN",
  "OFFICE_ADMIN",
  "OFFICEADMIN",
]);

router.use(authenticateToken);

router.get("/dose-schedules", getDoseSchedules);
router.post("/dose-schedules", writers, postDoseSchedule);
router.put("/dose-schedules/:id", writers, putDoseSchedule);
router.post("/dose-schedules/:id/publish", writers, postPublishSchedule);

router.get("/calls/today", getCallsToday);
router.get("/crop-plans/planted", getPlantedFarmers);
router.put("/crop-plans/:id/lagwad-date", putLagwadDate);
router.post("/calls/:id/outcome", postCallOutcome);
router.post("/doses/:id/send", postSendDose);
router.post("/doses/:id/unmark", postUnmarkDose);

export default router;
