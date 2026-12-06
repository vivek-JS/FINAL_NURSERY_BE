import express from "express";
import mongoose from "mongoose";
import {
  createFolioCategory,
  createFolioExpense,
  downloadFolioReport,
  listFolioExpenses,
} from "../controllers/folioExpense.controller.js";
import { ensureFolioExpenseSeed } from "../services/folioExpenseSeed.service.js";

const router = express.Router();

router.get("/report.pdf", downloadFolioReport);
router.get("/", listFolioExpenses);
router.post("/categories", createFolioCategory);
router.post("/", createFolioExpense);

function scheduleFolioExpenseSeed() {
  const run = () => {
    ensureFolioExpenseSeed().catch((err) => {
      console.error("[FolioExpense] seed failed:", err?.message || err);
    });
  };
  if (mongoose.connection.readyState === 1) run();
  else mongoose.connection.once("connected", run);
}

scheduleFolioExpenseSeed();

export default router;
