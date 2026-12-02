/**
 * Move the latest split DC numbers onto the shared R series and regenerate those PDFs.
 *
 *   node scripts/remap-shared-dc-sequence.js --prod            # dry run
 *   node scripts/remap-shared-dc-sequence.js --prod --execute  # write + regenerate DC PDFs
 *
 * Older BN2–BN27 labels are left as stored. Re-running will not rewind nextNumber
 * below 3582, and it will not rewrite a field that no longer has the old label.
 */
import "dotenv/config";
import mongoose from "mongoose";
import InvoiceSequence, { DC_BILLABLE_SEQUENCE_KEY } from "../models/invoiceSequence.model.js";
import Order from "../models/order.model.js";
import Dispatch from "../models/dispatch.model.js";
import "../models/farmer.model.js";
import "../models/user.model.js";
import "../models/plantCms.model.js";
import "../models/tray.model.js";
import "../models/trip.model.js";
import "../models/agriSalesOrder.model.js";

const SHARED_NEXT = 3582;
const SHARED_PREFIX = "R";

const FIELD_REMAPS = [
  {
    orderId: "6b01481955ecc8d059d7193d",
    field: "officialDeliveryChallanNumber",
    from: "R3579",
    to: "R3580",
  },
  {
    orderId: "6b01422d55ecc8d059d71165",
    field: "officialNonBillableDeliveryChallanNumber",
    from: "BN3380",
    to: "R3579",
  },
];

/** Mixed orders keep a single number. Drop the extra label if it is still the one we issued. */
const CLEAR_SECOND_NUMBER = [
  { orderId: "6b01346755ecc8d059d6dc5b", value: "R3578" },
  { orderId: "6b01481955ecc8d059d7193d", value: "R3581" },
];

/** History on the order that owned the label. R3579 is rewritten before BN3380 becomes R3579. */
const HISTORY_REMAPS = [
  { orderId: "6b01481955ecc8d059d7193d", from: "R3579", to: "R3580" },
  { orderId: "6b01481955ecc8d059d7193d", from: "BN3381", to: "R3581" },
  { orderId: "6b01422d55ecc8d059d71165", from: "BN3380", to: "R3579" },
  { orderId: "6b01346755ecc8d059d6dc5b", from: "BN3379", to: "R3578" },
];

const ORDER_IDS = [
  "6b01346755ecc8d059d6dc5b",
  "6b01422d55ecc8d059d71165",
  "6b01481955ecc8d059d7193d",
];

function parseArgs(argv) {
  const opts = { execute: false, prod: false };
  for (const arg of argv.slice(2)) {
    if (arg === "--execute") opts.execute = true;
    else if (arg === "--prod") opts.prod = true;
  }
  return opts;
}

async function remapField({ orderId, field, from, to }, execute) {
  const order = await Order.findById(orderId).select(field).lean();
  if (!order) return { orderId, field, status: "missing-order" };
  const current = String(order[field] || "").trim();
  if (current === to) return { orderId, field, status: "already", current };
  if (current !== from) return { orderId, field, status: "skipped", current, from, to };
  if (execute) {
    const res = await Order.updateOne({ _id: orderId, [field]: from }, { $set: { [field]: to } });
    if (!res.modifiedCount) return { orderId, field, status: "skipped", current, from, to };
  }
  return { orderId, field, status: execute ? "updated" : "would-update", from, to };
}

async function clearSecondNumber({ orderId, value }, execute) {
  const order = await Order.findById(orderId)
    .select("officialDeliveryChallanNumber officialNonBillableDeliveryChallanNumber")
    .lean();
  if (!order) return { orderId, status: "missing-order" };
  const current = String(order.officialNonBillableDeliveryChallanNumber || "").trim();
  const kept = String(order.officialDeliveryChallanNumber || "").trim();
  if (!current) return { orderId, status: "already", kept };
  if (current !== value || !kept) {
    return { orderId, status: "skipped", current, kept };
  }
  if (execute) {
    await Order.updateOne(
      { _id: orderId, officialNonBillableDeliveryChallanNumber: value },
      { $unset: { officialNonBillableDeliveryChallanNumber: "" } }
    );
  }
  return { orderId, status: execute ? "cleared" : "would-clear", cleared: value, kept };
}

async function remapHistory({ orderId, from, to }, execute) {
  const order = await Order.findById(orderId).select("dispatchHistory.invoiceNumber").lean();
  if (!order) return { orderId, from, status: "missing-order" };
  const hits = (order.dispatchHistory || []).filter(
    (h) => String(h?.invoiceNumber || "").trim() === from
  );
  if (!hits.length) return { orderId, from, to, status: "none" };
  if (execute) {
    await Order.updateOne(
      { _id: orderId },
      { $set: { "dispatchHistory.$[h].invoiceNumber": to } },
      { arrayFilters: [{ "h.invoiceNumber": from }] }
    );
  }
  return {
    orderId,
    from,
    to,
    count: hits.length,
    status: execute ? "updated" : "would-update",
  };
}

async function setSharedCounter(execute) {
  const doc = await InvoiceSequence.findOne({ key: DC_BILLABLE_SEQUENCE_KEY }).lean();
  const current = Math.max(1, Number(doc?.nextNumber) || 1);
  const nextNumber = Math.max(SHARED_NEXT, current);
  const summary = {
    key: DC_BILLABLE_SEQUENCE_KEY,
    prefix: SHARED_PREFIX,
    fromNext: doc?.nextNumber ?? null,
    nextNumber,
    status: execute ? "updated" : "would-update",
  };
  if (!execute) return summary;
  await InvoiceSequence.updateOne(
    { key: DC_BILLABLE_SEQUENCE_KEY },
    {
      $set: { prefix: SHARED_PREFIX, nextNumber },
      $setOnInsert: { key: DC_BILLABLE_SEQUENCE_KEY },
    },
    { upsert: true }
  );
  return summary;
}

function storageConfigured() {
  const spaces = Boolean(
    process.env.DO_SPACES_KEY &&
      process.env.DO_SPACES_SECRET &&
      process.env.DO_SPACES_BUCKET &&
      process.env.DO_SPACES_REGION
  );
  const base = String(
    process.env.PUBLIC_REPORT_BASE_URL || process.env.BASE_URL || process.env.API_PUBLIC_URL || ""
  ).trim();
  const localApi =
    /^https?:\/\//i.test(base) && !/example\.com|localhost|127\.0\.0\.1/i.test(base);
  return spaces || localApi;
}

async function regeneratePdfs() {
  if (!storageConfigured()) {
    const skipped = {
      status: "skipped",
      message:
        "No DO_SPACES_* or BASE_URL in this environment. Numbers are saved. Re-run this script on the API host so the new DC PDFs are published.",
    };
    return {
      orderResults: ORDER_IDS.map((orderId) => ({ orderId, ...skipped })),
      dispatchResults: [],
    };
  }

  const { generateAndSaveOrderDeliveryChallanPdf } = await import(
    "../services/orderDeliveryChallanPdf.service.js"
  );
  const { generateAndSaveDispatchPdfs } = await import(
    "../services/dispatchPdfAutoGenerate.service.js"
  );

  const orderResults = [];
  for (const orderId of ORDER_IDS) {
    try {
      const saved = await generateAndSaveOrderDeliveryChallanPdf(orderId, { force: true });
      orderResults.push({
        orderId,
        status: "regenerated",
        url: saved?.deliveryChallanPdfUrl || "",
      });
    } catch (err) {
      orderResults.push({ orderId, status: "failed", message: err?.message || String(err) });
    }
  }

  const objectIds = ORDER_IDS.map((id) => new mongoose.Types.ObjectId(id));
  const dispatches = await Dispatch.find({ orderIds: { $in: objectIds } })
    .select("_id transportId")
    .lean();

  const dispatchResults = [];
  for (const dispatch of dispatches) {
    try {
      await generateAndSaveDispatchPdfs(dispatch._id, ["delivery_challan"], { force: true });
      dispatchResults.push({
        dispatchId: String(dispatch._id),
        transportId: dispatch.transportId || "",
        status: "regenerated",
      });
    } catch (err) {
      dispatchResults.push({
        dispatchId: String(dispatch._id),
        transportId: dispatch.transportId || "",
        status: "failed",
        message: err?.message || String(err),
      });
    }
  }

  return { orderResults, dispatchResults };
}

async function main() {
  const opts = parseArgs(process.argv);
  const mongoUrl = opts.prod ? process.env.PROD_MONGO_URL : process.env.MONGO_URL;
  if (!mongoUrl) {
    console.error(opts.prod ? "Set PROD_MONGO_URL in .env" : "Set MONGO_URL in .env");
    process.exit(1);
  }

  await mongoose.connect(mongoUrl);
  const dbName = mongoose.connection?.db?.databaseName || "(unknown)";
  console.log(opts.prod ? "Connected: PROD_MONGO_URL" : "Connected: MONGO_URL", `(db: ${dbName})`);
  console.log("Mode:", opts.execute ? "EXECUTE" : "DRY-RUN (pass --execute to apply)");

  const fields = [];
  for (const remap of FIELD_REMAPS) fields.push(await remapField(remap, opts.execute));
  const cleared = [];
  for (const item of CLEAR_SECOND_NUMBER) cleared.push(await clearSecondNumber(item, opts.execute));
  const history = [];
  for (const remap of HISTORY_REMAPS) history.push(await remapHistory(remap, opts.execute));
  const counter = await setSharedCounter(opts.execute);

  console.log("Fields:", JSON.stringify(fields, null, 2));
  console.log("Cleared second number:", JSON.stringify(cleared, null, 2));
  console.log("History:", JSON.stringify(history, null, 2));
  console.log("Counter:", JSON.stringify(counter, null, 2));

  if (!opts.execute) {
    await mongoose.disconnect();
    return;
  }

  const pdfs = await regeneratePdfs();
  console.log("PDFs:", JSON.stringify(pdfs, null, 2));
  const failed =
    pdfs.orderResults.some((r) => r.status === "failed") ||
    pdfs.dispatchResults.some((r) => r.status === "failed");
  const skipped = pdfs.orderResults.some((r) => r.status === "skipped");
  if (skipped) {
    console.log(
      "DC numbers are updated. PDF files on the API were not replaced from this machine."
    );
  }
  await mongoose.disconnect();
  if (failed) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  if (mongoose.connection.readyState) await mongoose.disconnect();
  process.exit(1);
});
