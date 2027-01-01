#!/usr/bin/env node
/**
 * One-time cutover: remove bank statement lines dated before 1 Jan 2027,
 * plus suspense / match rows that only point at those old lines.
 *
 *   node scripts/wipe-statement-before-2027-01-01.mjs
 *   node scripts/wipe-statement-before-2027-01-01.mjs --apply
 */
import "dotenv/config";
import mongoose from "mongoose";
import BankStatementEntry from "../models/bankStatementEntry.model.js";
import SuspenseEntry from "../modules/banking/models/suspenseEntry.model.js";
import BankReconciliationMatch from "../modules/finance/ledger/models/bankReconciliationMatch.model.js";

const CUTOFF = new Date("2027-01-01T00:00:00+05:30");
const apply = process.argv.includes("--apply");

function resolveMongoUrl() {
  return process.env.MONGO_URL || process.env.STAGE_MONGO_URL || process.env.MONGODB_URI || "";
}

const uri = resolveMongoUrl();
if (!uri) {
  console.error("No MongoDB URI. Set MONGO_URL.");
  process.exit(1);
}

await mongoose.connect(uri);

const oldLines = await BankStatementEntry.find({ txnDate: { $lt: CUTOFF } }).select("_id").lean();
const oldIds = oldLines.map((row) => row._id);
const suspenseCount = oldIds.length
  ? await SuspenseEntry.countDocuments({ bankTransactionId: { $in: oldIds } })
  : 0;
const matchCount = oldIds.length
  ? await BankReconciliationMatch.countDocuments({ statementLineId: { $in: oldIds } })
  : 0;

console.log(
  JSON.stringify(
    {
      cutoff: CUTOFF.toISOString(),
      statementLines: oldIds.length,
      suspense: suspenseCount,
      matches: matchCount,
      apply,
    },
    null,
    2
  )
);

if (apply && oldIds.length) {
  const suspense = await SuspenseEntry.deleteMany({ bankTransactionId: { $in: oldIds } });
  const matches = await BankReconciliationMatch.deleteMany({ statementLineId: { $in: oldIds } });
  const lines = await BankStatementEntry.deleteMany({ _id: { $in: oldIds } });
  console.log(
    JSON.stringify(
      {
        deletedStatementLines: lines.deletedCount,
        deletedSuspense: suspense.deletedCount,
        deletedMatches: matches.deletedCount,
      },
      null,
      2
    )
  );
}

await mongoose.disconnect();
