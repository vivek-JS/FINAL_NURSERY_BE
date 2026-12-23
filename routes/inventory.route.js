import express from "express";
import { check } from "express-validator";
import mongoose from "mongoose";
import checkErrors from "../middlewares/checkErrors.middleware.js";
import { restrictRamAgriSalesManager } from "../middlewares/auth.middleware.js";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs/promises";
import { createReadStream } from "fs";
import {
  // Product controllers (legacy / PATCH only; list/detail/CRUD at /inventory/products → app.js + product.route)
  createProduct,
  updateProduct,
  toggleProductStatus,
  
  // Batch controllers
  createBatch,
  getAllBatches,
  
  // Inward controllers
  createInward,
  getAllInwards,
  
  // Outward controllers
  createOutward,
  getAllOutwards,
  
  // Stock adjustment controllers
  createStockAdjustment,
  
  // Dashboard
  getInventoryDashboard,
} from "../controllers/inventory.controller.js";
import {
  getBiotechSeedMaster,
  getSeedDualInventoryLinks,
  postAssignSubtypeSeed,
  postRemoveSubtypeSeedLink,
  getSubtypeInventoryLinksHandler,
} from "../controllers/biotechSeedMaster.controller.js";
import {
  createBiotechPlant,
  getAllBiotechPlants,
  getBiotechPlantById,
  updateBiotechPlant,
  deleteBiotechPlant,
  addBiotechVariety,
  updateBiotechVariety,
  deleteBiotechVariety,
} from "../controllers/ramBiotechSeedProduct.controller.js";

const router = express.Router();

const validateObjectId = (value) => {
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw new Error("Invalid ID format");
  }
  return true;
};

// ==================== PUBLIC VIDEO FILE SERVING ====================
// Serve generated video files (public access for video playback - must be before auth middleware)
router.get("/videos/:filename", async (req, res) => {
  try {
    const filename = req.params.filename;
    // Sanitize filename to prevent directory traversal
    const sanitizedFilename = path.basename(filename);
    const videoPath = path.join(process.cwd(), "temp", "videos", sanitizedFilename);
    
    // Check if file exists
    try {
      await fs.access(videoPath);
    } catch (error) {
      return res.status(404).json({
        status: "Error",
        message: "Video file not found",
      });
    }
    
    // Set appropriate headers for video streaming
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `inline; filename="${sanitizedFilename}"`);
    res.setHeader("Accept-Ranges", "bytes");
    
    // Stream the video file
    const videoStream = createReadStream(videoPath);
    videoStream.pipe(res);
    
    videoStream.on("error", (error) => {
      console.error("Error streaming video:", error);
      if (!res.headersSent) {
        res.status(500).json({
          status: "Error",
          message: "Error streaming video file",
        });
      }
    });
  } catch (error) {
    console.error("Error serving video:", error);
    if (!res.headersSent) {
      res.status(500).json({
        status: "Error",
        message: "Error serving video file",
      });
    }
  }
});

// ==================== PRODUCT ROUTES ====================

// Apply RAM_AGRI_SALES_MANAGER restriction — block biotech-only inventory modules only
router.use(restrictRamAgriSalesManager);

// POST /products, GET list/detail, PUT/DELETE — mounted in app.js at /api/v1/inventory/products
// via product.route.js (product.controller, Product model).

// POST /products/create - Create product using InventoryProduct model (legacy route)
router
  .post(
    "/products/create",
    [
      check("name").notEmpty().withMessage("Product name is required"),
      check("category").notEmpty().withMessage("Product category is required"),
      check("unit").notEmpty().withMessage("Product unit is required"),
      check("costPrice").isNumeric().withMessage("Cost price must be a number"),
      check("minStockLevel").optional().isNumeric().withMessage("Min stock level must be a number"),
      check("maxStockLevel").optional().isNumeric().withMessage("Max stock level must be a number"),
      check("sellingPrice").optional().isNumeric().withMessage("Selling price must be a number"),
      check("isAgriSales").optional().isBoolean().withMessage("isAgriSales must be a boolean value"),
    ],
    checkErrors,
    createProduct
  )
  .patch(
    "/products/:id",
    [
      check("name").optional().notEmpty().withMessage("Product name cannot be empty"),
      check("category").optional().notEmpty().withMessage("Product category cannot be empty"),
      check("unit").optional().notEmpty().withMessage("Product unit cannot be empty"),
      check("costPrice").optional().isNumeric().withMessage("Cost price must be a number"),
      check("minStockLevel").optional().isNumeric().withMessage("Min stock level must be a number"),
      check("maxStockLevel").optional().isNumeric().withMessage("Max stock level must be a number"),
      check("sellingPrice").optional().isNumeric().withMessage("Selling price must be a number"),
      check("isAgriSales").optional().isBoolean().withMessage("isAgriSales must be a boolean value"),
    ],
    checkErrors,
    updateProduct
  )
  .patch(
    "/products/:id/toggle-status",
    [
      check("isActive").isBoolean().withMessage("isActive must be a boolean value"),
    ],
    checkErrors,
    toggleProductStatus
  );

// ==================== BATCH ROUTES ====================

router
  .post(
    "/batches/create",
    [
      check("productId").custom(validateObjectId).withMessage("Valid product ID is required"),
      check("batchNumber").notEmpty().withMessage("Batch number is required"),
      check("quantity").isNumeric().withMessage("Quantity must be a number"),
      check("costPrice").isNumeric().withMessage("Cost price must be a number"),
      check("manufacturingDate").optional().isISO8601().withMessage("Invalid manufacturing date format"),
      check("expiryDate").optional().isISO8601().withMessage("Invalid expiry date format"),
      check("receivedBy").optional().custom(validateObjectId).withMessage("Valid user ID is required"),
    ],
    checkErrors,
    createBatch
  )
  .get("/batches/all", getAllBatches);

// ==================== INWARD ROUTES ====================

router
  .post(
    "/inwards/create",
    [
      check("productId").custom(validateObjectId).withMessage("Valid product ID is required"),
      check("batchId").custom(validateObjectId).withMessage("Valid batch ID is required"),
      check("quantity").isNumeric().withMessage("Quantity must be a number"),
      check("costPrice").isNumeric().withMessage("Cost price must be a number"),
      check("receivedBy").optional().custom(validateObjectId).withMessage("Valid user ID is required"),
    ],
    checkErrors,
    createInward
  )
  .get("/inwards/all", getAllInwards);

// ==================== OUTWARD ROUTES ====================

router
  .post(
    "/outwards/create",
    [
      check("productId").custom(validateObjectId).withMessage("Valid product ID is required"),
      check("quantity").isNumeric().withMessage("Quantity must be a number"),
      check("purpose").notEmpty().withMessage("Purpose is required"),
      check("destination").notEmpty().withMessage("Destination is required"),
      check("batchId").optional().custom(validateObjectId).withMessage("Valid batch ID is required"),
      check("sellingPrice").optional().isNumeric().withMessage("Selling price must be a number"),
      check("issuedBy").optional().custom(validateObjectId).withMessage("Valid user ID is required"),
    ],
    checkErrors,
    createOutward
  )
  .get("/outwards/all", getAllOutwards);

// ==================== STOCK ADJUSTMENT ROUTES ====================

router
  .post(
    "/adjustments/create",
    [
      check("productId").custom(validateObjectId).withMessage("Valid product ID is required"),
      check("adjustmentType").isIn(["addition", "subtraction", "correction"]).withMessage("Invalid adjustment type"),
      check("quantity").isNumeric().withMessage("Quantity must be a number"),
      check("reason").notEmpty().withMessage("Reason is required"),
      check("batchId").optional().custom(validateObjectId).withMessage("Valid batch ID is required"),
      check("adjustedBy").optional().custom(validateObjectId).withMessage("Valid user ID is required"),
    ],
    checkErrors,
    createStockAdjustment
  );

// ==================== DASHBOARD ROUTES ====================

router.get("/dashboard", getInventoryDashboard);


// ==================== INVENTORY CHANGE LOG ROUTES ====================
import {
  getChangeLogsByEntity,
  getAllChangeLogs,
  getChangeLogStats,
} from "../controllers/inventoryChangeLog.controller.js";

router.get("/change-logs", getAllChangeLogs);
router.get("/change-logs/stats", getChangeLogStats);
router.get("/change-logs/:entityType/:entityId", getChangeLogsByEntity);

// ==================== BIOTECH SEED MASTER (same UX as Ram Agri Inputs master) ====================
router.get("/biotech-seed-master", getBiotechSeedMaster);
router.get("/seed-dual-links", getSeedDualInventoryLinks);
router.get("/seed-dual-links/by-subtype", getSubtypeInventoryLinksHandler);
router.post(
  "/seed-dual-links/assign",
  [
    check("plantId").notEmpty().withMessage("plantId is required"),
    check("subtypeId").notEmpty().withMessage("subtypeId is required"),
    check("source").equals("biotech").withMessage("Only biotech seed links are enabled (Ram Agri Input unwired)"),
  ],
  checkErrors,
  postAssignSubtypeSeed
);
router.post(
  "/seed-dual-links/remove",
  checkErrors,
  postRemoveSubtypeSeedLink
);
router
  .get("/biotech-seed-products", getAllBiotechPlants)
  .post(
    "/biotech-seed-products",
    [check("plantName").notEmpty().withMessage("Plant name is required")],
    checkErrors,
    createBiotechPlant
  );
router
  .get("/biotech-seed-products/:id", getBiotechPlantById)
  .patch("/biotech-seed-products/:id", updateBiotechPlant)
  .delete("/biotech-seed-products/:id", deleteBiotechPlant)
  .post(
    "/biotech-seed-products/:id/varieties",
    [
      check("name").notEmpty().withMessage("Variety name is required"),
      check("primaryUnit").notEmpty().withMessage("Primary unit is required"),
    ],
    checkErrors,
    addBiotechVariety
  )
  .patch("/biotech-seed-products/:id/varieties/:varietyId", updateBiotechVariety)
  .delete("/biotech-seed-products/:id/varieties/:varietyId", deleteBiotechVariety);

export default router; 