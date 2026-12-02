import {
  createFarmer,
  updateFarmer,
  deleteFarmer,
  findFarmer,
  getFarmers,
  getFarmerFilterOptions,
  suggestFarmerVillages,
  searchPlaces,
  saveVillagePoint,
  uploadFarmers,
  getFarmerOrder,
  getFarmerById,
  getInvalidPhoneFarmers,
  updateFarmerPhone,
  recordWhatsappHistory,
  getFarmerWhatsappHistory,
  stripPremiumFields,
  setFarmerPremium,
} from "../controllers/farmer.controller.js";
import { authorizeRoles } from "../middlewares/auth.middleware.js";
import { getAllFarmerContacts } from "../controllers/farmerContacts.controller.js";
import { createOrder } from "../controllers/order.controller.js";
import express from "express";
import { check } from "express-validator";
import checkErrors from "../middlewares/checkErrors.middleware.js";
import {
  createVillage,
  createTaluka,
  createDistrict,
} from "../controllers/cms.controller.js";
import multer from "multer";

const router = express.Router();

// Configure multer for file upload
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "./public/uploads/");
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + "-" + file.originalname);
  },
});

// Multer for Excel files (disk storage)
const uploadExcel = multer({
  storage: storage,
  fileFilter: function (req, file, cb) {
    // Accept only excel files
    if (
      file.mimetype ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
      file.mimetype === "application/vnd.ms-excel"
    ) {
      cb(null, true);
    } else {
      cb(new Error("Only Excel files are allowed!"));
    }
  },
});

// Multer for images (memory storage for GridFS)
const uploadImages = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (req, file, cb) => {
    const ok = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"].includes(file.mimetype);
    cb(ok ? null : new Error("Only JPG/PNG/WEBP/AVIF/GIF allowed"), ok);
  },
});

router
  .get("/getfarmer/:mobileNumber", findFarmer)
  .get("/getFarmers", getFarmers)
  .get("/all-contacts", getAllFarmerContacts)
  .get("/filter-options", getFarmerFilterOptions)
  .get("/village-suggestions", suggestFarmerVillages)
  .get("/place-search", searchPlaces)
  .post("/village-point", saveVillagePoint)
  .get("/farmers/:farmerId/orders/:orderId?", getFarmerOrder)
  .get("/get/:id", getFarmerById)
  .post("/uploadFarmers", uploadExcel.single("data"), uploadFarmers)
  .get('/invalid-phones', getInvalidPhoneFarmers)
  .put('/:id/phone', updateFarmerPhone)
  .patch(
    "/:id/premium",
    authorizeRoles(["SUPER_ADMIN", "SUPERADMIN"]),
    [check("id").isMongoId().withMessage("Please enter valid farmerId")],
    checkErrors,
    setFarmerPremium
  )
  .post('/whatsapp-history', recordWhatsappHistory)
  .get('/:id/whatsapp-history', getFarmerWhatsappHistory)

  .post(
    "/createFarmer",
    uploadImages.array('screenshots', 10), // Handle multiple screenshot uploads
    [
      check("name").notEmpty().withMessage("Please enter valid name"),
      check("village").notEmpty().withMessage("Please enter valid village"),
      check("taluka").notEmpty().withMessage("Please enter valid taluka"),
      check("district").notEmpty().withMessage("Please enter valid district"),
      check("mobileNumber")
        .notEmpty()
        .withMessage("Please enter valid mobile number"),
    ],
    checkErrors,
    stripPremiumFields,
    createVillage,
    createTaluka,
    createDistrict,
    createFarmer,
    [
      check("salesPerson")
        .isMongoId()
        .withMessage("Please provide id of sales person"),
      check("numberOfPlants")
        .notEmpty()
        .withMessage("Please provide number of plants"),
      check("rate").notEmpty().withMessage("Please provide rate"),
      check("paymentStatus")
        .notEmpty()
        .withMessage("Please provide payment status"),
    ],
    checkErrors,
    createOrder
  )
  .patch(
    "/updateFarmer",
    [check("id").isMongoId().withMessage("Please enter valid farmerId")],
    checkErrors,
    stripPremiumFields,
    updateFarmer
  )
  .delete(
    "/deleteFarmer",
    [check("id").isMongoId().withMessage("Please enter valid farmerId")],
    checkErrors,
    deleteFarmer
  );

export default router;
