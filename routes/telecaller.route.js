import express from "express";
import { exportDoses } from "../services/telecaller/exportDoses.js";
import generateResponse from "../utility/responseFormat.js";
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
router.get("/export", writers, async (req, res) => {
  try {
    const data = await exportDoses({
      from: req.query.from,
      to: req.query.to,
      dateType: req.query.dateType,
      crop: req.query.crop,
    });
    return res.json(generateResponse("Success", "Dosage export", data));
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json(
      generateResponse(status >= 500 ? "error" : "fail", error.message || "Request failed", null, error.message)
    );
  }
});
router.get("/crop-plans/planted", getPlantedFarmers);
router.put("/crop-plans/:id/lagwad-date", putLagwadDate);
router.post("/calls/:id/outcome", postCallOutcome);
router.post("/doses/:id/send", postSendDose);
router.post("/doses/:id/unmark", postUnmarkDose);

export default router;
