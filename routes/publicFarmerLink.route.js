import express from "express";
import { authenticateToken, requireOfficeAdmin } from "../middlewares/auth.middleware.js";
import {
  createPublicFarmerLink,
  getPublicFarmerLinks,
  getPublicFarmerLinkById,
  updatePublicFarmerLink,
  getPublicLinkConfigBySlug,
  createFarmerLead,
  getFarmerLeadsForLink,
  getAllFarmerLeads,
  getLeadFilterOptions,
  getLeadFarmerStats,
  getPublicLinkLiveSummary
} from "../controllers/publicFarmerLink.controller.js";
import { importContactsForLink } from "../controllers/publicFarmerLinkImport.controller.js";

const router = express.Router();

// Admin-only routes for creating and managing public farmer links
router.post(
  "/links",
  authenticateToken,
  requireOfficeAdmin,
  createPublicFarmerLink
);

router.get(
  "/links",
  authenticateToken,
  requireOfficeAdmin,
  getPublicFarmerLinks
);

// Must be before /links/:id so /links/leads/:id is matched correctly
router.get(
  "/links/leads/:id",
  authenticateToken,
  requireOfficeAdmin,
  getFarmerLeadsForLink
);

router.get(
  "/links/all-leads",
  authenticateToken,
  requireOfficeAdmin,
  getAllFarmerLeads
);

router.get(
  "/filter-options",
  authenticateToken,
  requireOfficeAdmin,
  getLeadFilterOptions
);

router.get(
  "/lead-stats",
  authenticateToken,
  requireOfficeAdmin,
  getLeadFarmerStats
);

router.get(
  "/live-summary",
  authenticateToken,
  requireOfficeAdmin,
  getPublicLinkLiveSummary
);

router.get(
  "/links/:id",
  authenticateToken,
  requireOfficeAdmin,
  getPublicFarmerLinkById
);

router.patch(
  "/links/:id",
  authenticateToken,
  requireOfficeAdmin,
  updatePublicFarmerLink
);

router.post("/links/:id/import-contacts", authenticateToken, requireOfficeAdmin, importContactsForLink);

// ============================================
// PUBLIC ENDPOINTS - NO AUTHENTICATION REQUIRED
// These endpoints are completely open and can be accessed from anywhere without token
// Explicitly bypass any auth middleware that might be applied at app level
// ============================================

// Middleware to explicitly ensure no auth is checked (even if something intercepts)
const bypassAuth = (req, res, next) => {
  // Explicitly set req.user to null to prevent any auth checks
  req.user = null;
  req.token = null;
  next();
};

router.get("/config/:slug", bypassAuth, getPublicLinkConfigBySlug);
router.post("/leads", bypassAuth, createFarmerLead);

export default router;


