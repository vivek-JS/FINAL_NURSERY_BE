import BankStatementEntry, { NOT_STATEMENT_VERIFIED } from "../../../models/bankStatementEntry.model.js";
import BulkPayment from "../../../models/bulkPayment.model.js";
import Order from "../../../models/order.model.js";
import { getBankingLogger } from "../utils/logger.js";
import { safeInsertBankTransactions } from "./duplicateDetection.service.js";
import { statementLookupKeys } from "./statementClaim.service.js";
import { parseStatementCsv } from "../utils/statementCsv.js";
import { normalizeAmount, normalizeUtr } from "../../../services/iciciBankService.js";
import { runEnhancedReconciliation } from "./reconciliationEngine.service.js";
import { routeToSuspense, closeOpenSuspenseFor } from "./suspense.service.js";
import SuspenseEntry from "../models/suspenseEntry.model.js";

const log = () => getBankingLogger();

/** Live Bank Recon starts on this India calendar day. */
export const STATEMENT_LIVE_FROM = "2027-01-01";
const STATEMENT_LIVE_FROM_DATE = new Date(`${STATEMENT_LIVE_FROM}T00:00:00+05:30`);
const OPEN_PAGE_SIZE = 50;

function isVerifiedLine(row) {
  return Boolean(row?.statementVerified) || row?.reconciliationStatus === "MATCHED";
}

function presentOpenLine(row) {
  const amount = Number(row.amount) || 0;
  const verified = isVerifiedLine(row);
  const suspense = !verified && row?.reconciliationStatus === "SUSPENSE";
  return {
    ...row,
    _id: String(row._id),
    amount,
    isCredit: amount > 0,
    verified,
    leftover: !verified,
    suspense,
    clearRemark: row.statementClearRemark || row.statementSuspenseRemark || "",
  };
}

const IST_OFFSET_MS = 330 * 60 * 1000;

function istTodayRange(now = new Date()) {
  const ymd = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const start = new Date(`${ymd}T00:00:00+05:30`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { ymd, start, end };
}

function isClearedByErp(row) {
  return row?.reconciliationStatus === "MATCHED" || Boolean(row?.matchedPaymentId);
}

function isAutoVerifiedByBank(row) {
  const remark = String(row?.statementClearRemark || "").toLowerCase();
  return remark.includes("auto verified");
}

function clearanceKind(row) {
  if (!isClearedByErp(row)) return null;
  return isAutoVerifiedByBank(row) ? "auto" : "erp";
}

/** Refuse implausibly large pastes rather than letting one request exhaust memory. */
export const MAX_IMPORT_ROWS = 5000;

function dayRange(dateFrom, dateTo) {
  const from = new Date(dateFrom);
  const to = new Date(dateTo);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/**
 * Statement lines for the Statement tab — retired lines stay visible here as
 * history, which is why this is the one reader that does not filter them out.
 */
/**
 * Statement tab filters.
 *  - verified   : cleared by the bank match (paid UTR + amount) or marked verified by an accountant
 *  - unverified : everything still open (new, suspense, ignored)
 *  - matched    : matched to a payment by the engine
 *  - suspense   : waiting for an accountant to link
 */
export const STATEMENT_STATUS_FILTERS = ["all", "verified", "unverified", "matched", "suspense"];

const VERIFIED_CLAUSE = { $or: [{ statementVerified: true }, { reconciliationStatus: "MATCHED" }] };
const UNVERIFIED_CLAUSE = {
  statementVerified: { $ne: true },
  reconciliationStatus: { $ne: "MATCHED" },
};

function statusClause(status) {
  switch (status) {
    case "verified":
      return VERIFIED_CLAUSE;
    case "unverified":
      return UNVERIFIED_CLAUSE;
    case "matched":
      return { reconciliationStatus: "MATCHED" };
    case "suspense":
      return { reconciliationStatus: "SUSPENSE", statementVerified: { $ne: true } };
    default:
      return {};
  }
}

export async function listStatementEntries({
  accountNumber,
  dateFrom,
  dateTo,
  limit = 50,
  skip = 0,
  status = "all",
}) {
  const { from, to } = dayRange(dateFrom, dateTo);
  const base = { txnDate: { $gte: from, $lte: to } };
  if (accountNumber) base.accountNumber = accountNumber;

  const wanted = STATEMENT_STATUS_FILTERS.includes(String(status)) ? String(status) : "all";
  const filter = { ...base, ...statusClause(wanted) };

  const pageSize = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const offset = Math.max(Number(skip) || 0, 0);

  const [items, total, all, verified, unverified, matched, suspense] = await Promise.all([
    BankStatementEntry.find(filter)
      .sort({ txnDate: -1, _id: -1 })
      .skip(offset)
      .limit(pageSize)
      .lean()
      .exec(),
    BankStatementEntry.countDocuments(filter),
    ...["all", "verified", "unverified", "matched", "suspense"].map((k) =>
      BankStatementEntry.countDocuments({ ...base, ...statusClause(k) })
    ),
  ]);

  return {
    items,
    total,
    limit: pageSize,
    skip: offset,
    hasMore: offset + items.length < total,
    status: wanted,
    counts: { all, verified, unverified, matched, suspense },
  };
}

/**
 * Bank Recon list from 1 Jan 2027.
 * `credits` = credit lines.
 * `all` = credits, debits, and already verified / cleared lines.
 * `unverifiedOnly` keeps leftover unmatched lines.
 */
export async function listOpenStatementEntries({
  view = "credits",
  unverifiedOnly = true,
  limit = OPEN_PAGE_SIZE,
  skip = 0,
} = {}) {
  const wanted = String(view) === "all" ? "all" : String(view) === "suspense" ? "suspense" : "credits";
  const onlyOpen = unverifiedOnly !== false && String(unverifiedOnly) !== "false" && String(unverifiedOnly) !== "0";
  const pageSize = Math.min(Math.max(Number(limit) || OPEN_PAGE_SIZE, 1), 200);
  const offset = Math.max(Number(skip) || 0, 0);
  const since = { txnDate: { $gte: STATEMENT_LIVE_FROM_DATE } };
  const leftover = {
    ...since,
    statementVerified: { $ne: true },
    reconciliationStatus: { $ne: "MATCHED" },
  };
  const filter = {
    ...(wanted === "suspense" || onlyOpen ? leftover : since),
    ...(wanted === "credits" ? { amount: { $gt: 0 } } : {}),
    ...(wanted === "suspense" ? { reconciliationStatus: "SUSPENSE" } : {}),
  };

  const [items, total, leftoverCredits, leftoverAll, suspenseCount, last] = await Promise.all([
    BankStatementEntry.find(filter).sort({ txnDate: -1, _id: -1 }).skip(offset).limit(pageSize).lean().exec(),
    BankStatementEntry.countDocuments(filter),
    BankStatementEntry.countDocuments({ ...leftover, amount: { $gt: 0 } }),
    BankStatementEntry.countDocuments(leftover),
    BankStatementEntry.countDocuments({ ...leftover, reconciliationStatus: "SUSPENSE" }),
    BankStatementEntry.findOne(since).sort({ fetchedAt: -1, updatedAt: -1 }).select("fetchedAt updatedAt").lean(),
  ]);

  return {
    items: items.map(presentOpenLine),
    total,
    limit: pageSize,
    skip: offset,
    hasMore: offset + items.length < total,
    view: wanted,
    leftoverCredits,
    leftoverAll,
    suspenseCount,
    lastSyncAt: last?.fetchedAt || last?.updatedAt || null,
  };
}

/** Today's credit lines: amount credited, and how much ERP already cleared. */
export async function todayCreditSummary() {
  const { ymd, start, end } = istTodayRange();
  const from = start > STATEMENT_LIVE_FROM_DATE ? start : STATEMENT_LIVE_FROM_DATE;
  const rows = await BankStatementEntry.find({
    txnDate: { $gte: from, $lt: end },
    amount: { $gt: 0 },
  })
    .sort({ txnDate: -1, _id: -1 })
    .lean();

  const items = rows.map((row) => {
    const line = presentOpenLine(row);
    const kind = clearanceKind(row);
    return {
      ...line,
      clearanceKind: kind,
      autoVerified: kind === "auto",
      collectedInErp: kind === "erp",
    };
  });
  const sumAmount = (list) => list.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const creditedAmount = sumAmount(items);
  const cleared = items.filter(isClearedByErp);
  const erpCollected = items.filter((row) => row.collectedInErp);
  const autoVerified = items.filter((row) => row.autoVerified);
  const clearedAmount = sumAmount(cleared);
  const erpCollectedAmount = sumAmount(erpCollected);
  const autoVerifiedAmount = sumAmount(autoVerified);

  return {
    date: ymd,
    creditedAmount,
    creditedCount: items.length,
    clearedAmount,
    clearedCount: cleared.length,
    erpCollectedAmount,
    erpCollectedCount: erpCollected.length,
    autoVerifiedAmount,
    autoVerifiedCount: autoVerified.length,
    leftoverAmount: creditedAmount - clearedAmount,
    leftoverCount: items.length - cleared.length,
    items,
    cleared,
    erpCollected,
    autoVerified,
  };
}

/**
 * Clear a leftover statement line. A remark is required.
 */
export async function clearStatementLine(entryId, { remark, userId } = {}) {
  const note = String(remark || "").trim();
  if (!note) return { ok: false, error: "Remark is required to clear this entry" };

  const entry = await BankStatementEntry.findById(entryId);
  if (!entry) return { ok: false, error: "Statement line not found" };
  if (entry.txnDate < STATEMENT_LIVE_FROM_DATE) {
    return { ok: false, error: "Only statement lines from 1 Jan 2027 can be cleared here" };
  }
  if (isVerifiedLine(entry)) {
    return { ok: true, entry: presentOpenLine(entry.toObject()), alreadyVerified: true };
  }

  const now = new Date();
  entry.statementVerified = true;
  entry.statementVerifiedAt = now;
  entry.statementVerifiedBy = userId || null;
  entry.statementClearRemark = note;
  entry.statementClearedAt = now;
  entry.statementClearedBy = userId || null;
  await entry.save();
  await closeOpenSuspenseFor({
    bankTransactionId: entry._id,
    note: `Cleared with remark: ${note}`,
  });

  log().info("Statement line cleared", { entryId: String(entry._id), amount: entry.amount });
  return { ok: true, entry: presentOpenLine(entry.toObject()), alreadyVerified: false };
}

/**
 * Park a leftover statement line in suspense. One open suspense row is kept
 * per bank line. A later receipt takes the line out of suspense.
 */
export async function markStatementLineSuspense(entryId, { remark, userId } = {}) {
  const note = String(remark || "").trim();
  if (!note) return { ok: false, error: "Remark is required to mark suspense" };

  const entry = await BankStatementEntry.findById(entryId);
  if (!entry) return { ok: false, error: "Statement line not found" };
  if (entry.txnDate < STATEMENT_LIVE_FROM_DATE) {
    return { ok: false, error: "Only statement lines from 1 Jan 2027 can be marked here" };
  }
  if (isVerifiedLine(entry)) {
    return { ok: false, error: "This entry is already verified" };
  }

  const routed = await routeToSuspense({
    bankEntry: entry,
    reason: "MANUAL_REVIEW",
  });

  let suspense = routed.entry;
  if (routed.decided) {
    suspense = await SuspenseEntry.create({
      bankTransactionId: entry._id,
      source: "bank_only",
      reason: "MANUAL_REVIEW",
      status: "OPEN",
      utr: entry.utr || entry.referenceNumber || "",
      amount: entry.amount,
      accountNumber: entry.accountNumber || "",
      txnDate: entry.txnDate,
      narration: entry.narration || "",
      assignedTo: userId || null,
      resolutionNotes: note,
    });
  } else if (suspense?._id) {
    suspense.resolutionNotes = note;
    suspense.assignedTo = userId || suspense.assignedTo;
    await suspense.save();
  }

  const now = new Date();
  entry.reconciliationStatus = "SUSPENSE";
  entry.statementSuspenseRemark = note;
  entry.statementSuspensedAt = now;
  entry.statementSuspensedBy = userId || null;
  await entry.save();

  log().info("Statement line marked suspense", { entryId: String(entry._id), amount: entry.amount });
  return {
    ok: true,
    entry: presentOpenLine(entry.toObject()),
    suspenseId: suspense?._id ? String(suspense._id) : null,
    alreadyOpen: !routed.created && !routed.decided,
  };
}

/**
 * After a receipt is saved from Bank Recon, mark the statement line matched
 * when the UTR and amount agree.
 */
export async function claimStatementLineForReceipt(entryId, { paymentId, utr, amount } = {}) {
  const entry = await BankStatementEntry.findById(entryId);
  if (!entry) return { ok: false, error: "Statement line not found" };
  if (isVerifiedLine(entry) && entry.reconciliationStatus === "MATCHED") {
    return { ok: true, entry: presentOpenLine(entry.toObject()), alreadyMatched: true };
  }

  const lineAmount = normalizeAmount(entry.amount);
  const paid = normalizeAmount(amount);
  if (Number.isFinite(paid) && Math.abs(lineAmount - paid) >= 0.02) {
    return { ok: false, error: "Receipt amount does not match this bank line" };
  }

  const lineKeys = [entry.utr, entry.referenceNumber, entry.transactionId, entry.chequeNumber]
    .map((v) => normalizeUtr(v))
    .filter(Boolean);
  const receiptUtr = normalizeUtr(utr);
  if (receiptUtr && lineKeys.length && !lineKeys.includes(receiptUtr)) {
    return { ok: false, error: "Receipt reference does not match this bank line" };
  }

  entry.reconciliationStatus = "MATCHED";
  if (paymentId) entry.matchedPaymentId = String(paymentId);
  await entry.save();
  await closeOpenSuspenseFor({
    bankTransactionId: entry._id,
    paymentId: paymentId ? String(paymentId) : undefined,
    note: "Receipt entered for this bank line",
  });

  log().info("Statement line claimed by receipt", {
    entryId: String(entry._id),
    paymentId: paymentId ? String(paymentId) : null,
  });
  return { ok: true, entry: presentOpenLine(entry.toObject()), alreadyMatched: false };
}

function lineRefKeys(line) {
  return [line?.utr, line?.referenceNumber, line?.transactionId, line?.chequeNumber]
    .map((value) => normalizeUtr(value))
    .filter((value) => value.length >= 6);
}

function paymentAmount(pay) {
  return normalizeAmount(pay?.paidAmount ?? pay?.totalAmount);
}

function paymentKeys(pay) {
  return statementLookupKeys(pay).map((value) => normalizeUtr(value)).filter((value) => value.length >= 6);
}

function lineMatchesPayment(line, pay) {
  if (Math.abs(normalizeAmount(line.amount) - paymentAmount(pay)) >= 0.02) return false;
  const keys = paymentKeys(pay);
  if (!keys.length) return false;
  const refs = new Set(lineRefKeys(line));
  if (keys.some((key) => refs.has(key))) return true;
  const narration = normalizeUtr(line.narration);
  return keys.some((key) => key.length >= 8 && narration.includes(key));
}

async function loadPaymentsForAutoVerify() {
  const [bulks, orders] = await Promise.all([
    BulkPayment.find({ paymentStatus: { $ne: "REJECTED" } })
      .select("_id totalAmount utrNumber transactionId paymentStatus")
      .lean(),
    Order.find({
      payment: {
        $elemMatch: {
          paymentStatus: { $nin: ["REJECTED"] },
          $or: [
            { utrNumber: { $exists: true, $nin: [null, ""] } },
            { transactionId: { $exists: true, $nin: [null, ""] } },
          ],
        },
      },
    })
      .select("payment._id payment.paidAmount payment.utrNumber payment.transactionId payment.chequeNumber payment.qrReferenceId payment.paymentStatus")
      .lean(),
  ]);

  const payments = bulks.map((bulk) => ({
    id: String(bulk._id),
    paidAmount: bulk.totalAmount,
    utrNumber: bulk.utrNumber,
    transactionId: bulk.transactionId,
  }));

  for (const order of orders) {
    for (const pay of order.payment || []) {
      if (!pay || pay.paymentStatus === "REJECTED") continue;
      payments.push({
        id: String(pay._id),
        paidAmount: pay.paidAmount,
        utrNumber: pay.utrNumber,
        transactionId: pay.transactionId,
        chequeNumber: pay.chequeNumber,
        qrReferenceId: pay.qrReferenceId,
      });
    }
  }
  return payments;
}

/**
 * Auto-verify leftover credits from the latest line backward.
 * A line clears only when one ERP receipt agrees on UTR and amount.
 */
export async function autoVerifyOpenStatementFromLatest({ userId } = {}) {
  const from = STATEMENT_LIVE_FROM_DATE;
  const to = new Date();
  let reconMatched = 0;
  try {
    const recon = await runEnhancedReconciliation(from, to, { source: "all", userId });
    reconMatched = Number(recon?.updatedCount || 0);
  } catch (err) {
    log().error("Auto verify recon failed", { error: err?.message || String(err) });
  }

  const lines = await BankStatementEntry.find({
    txnDate: { $gte: from },
    amount: { $gt: 0 },
    statementVerified: { $ne: true },
    reconciliationStatus: { $ne: "MATCHED" },
  })
    .sort({ txnDate: -1, _id: -1 })
    .exec();

  const payments = await loadPaymentsForAutoVerify();
  const usedPaymentIds = new Set(
    (
      await BankStatementEntry.find({
        txnDate: { $gte: from },
        matchedPaymentId: { $nin: [null, ""] },
      })
        .select("matchedPaymentId")
        .lean()
    ).map((row) => String(row.matchedPaymentId))
  );

  let verified = 0;
  let skipped = 0;
  const now = new Date();

  for (const line of lines) {
    const hits = payments.filter((pay) => !usedPaymentIds.has(pay.id) && lineMatchesPayment(line, pay));
    const uniqueIds = [...new Set(hits.map((pay) => pay.id))];
    if (uniqueIds.length !== 1) {
      skipped += 1;
      continue;
    }
    const paymentId = uniqueIds[0];
    line.reconciliationStatus = "MATCHED";
    line.matchedPaymentId = paymentId;
    line.statementVerified = true;
    line.statementVerifiedAt = now;
    line.statementVerifiedBy = userId || null;
    line.statementClearRemark = "Auto verified · UTR and amount match";
    line.statementClearedAt = now;
    line.statementClearedBy = userId || null;
    await line.save();
    await closeOpenSuspenseFor({
      bankTransactionId: line._id,
      paymentId,
      note: "Auto verified · UTR and amount match",
    });
    usedPaymentIds.add(paymentId);
    verified += 1;
  }

  log().info("Auto verify leftover credits", {
    checked: lines.length,
    verified,
    skipped,
    reconMatched,
  });

  return {
    checked: lines.length,
    verified,
    skipped,
    reconMatched,
  };
}

/** Match a saved bulk receipt to an open credit with the same UTR and amount. */
export async function matchBulkPaymentToStatement(bulk) {
  if (!bulk) return { matched: false };
  const mode = String(bulk.modeOfPayment || "").toLowerCase();
  if (mode === "cash" || mode === "wallet") return { matched: false };

  const keys = [bulk.utrNumber, bulk.transactionId].map((v) => normalizeUtr(v)).filter((v) => v && v.length >= 4);
  if (!keys.length) return { matched: false };

  const amount = normalizeAmount(bulk.totalAmount);
  const line = await BankStatementEntry.findOne({
    txnDate: { $gte: STATEMENT_LIVE_FROM_DATE },
    statementVerified: { $ne: true },
    reconciliationStatus: { $in: ["UNMATCHED", "SUSPENSE"] },
    amount: { $gte: amount - 0.02, $lte: amount + 0.02 },
    $or: [
      { utr: { $in: keys } },
      { referenceNumber: { $in: keys } },
      { transactionId: { $in: keys } },
    ],
  });
  if (!line) return { matched: false };

  line.reconciliationStatus = "MATCHED";
  line.matchedPaymentId = String(bulk._id);
  await line.save();
  await closeOpenSuspenseFor({
    bankTransactionId: line._id,
    paymentId: String(bulk._id),
    note: "Bulk receipt matched this bank line",
  });
  return { matched: true, statementLineId: String(line._id) };
}

/**
 * Mark a page of pending ERP payments with whether a statement line already
 * has that UTR (and the same amount). The Pending tab uses this so a clerk
 * can see the match without clicking Check bank on every row.
 */
export async function matchPendingToStatement(items) {
  const rows = Array.isArray(items) ? items : [];
  const refs = [
    ...new Set(rows.flatMap((p) => statementLookupKeys(p)).filter((r) => r && r.length >= 4)),
  ];

  if (!refs.length) {
    return rows.map((p) => ({ ...p, statementMatch: "NOT_FOUND" }));
  }

  const lines = await BankStatementEntry.find({
    $or: [
      { utr: { $in: refs } },
      { referenceNumber: { $in: refs } },
      { transactionId: { $in: refs } },
      { chequeNumber: { $in: refs } },
    ],
  })
    .select("utr referenceNumber transactionId chequeNumber amount txnDate matchedPaymentId reconciliationStatus")
    .lean()
    .exec();

  return rows.map((p) => {
    const keys = new Set(statementLookupKeys(p).map((key) => normalizeUtr(key)).filter(Boolean));
    if (!keys.size) return { ...p, statementMatch: "NOT_FOUND" };
    const hits = lines.filter((line) =>
      [line.utr, line.referenceNumber, line.transactionId, line.chequeNumber].some((value) =>
        keys.has(normalizeUtr(value))
      )
    );
    if (!hits.length) return { ...p, statementMatch: "NOT_FOUND" };
    const exact = hits.find(
      (l) => Math.abs(normalizeAmount(l.amount) - normalizeAmount(p.paidAmount)) < 0.02
    );
    if (exact) {
      return {
        ...p,
        statementMatch: "EXACT",
        statementAmount: exact.amount,
        statementTxnDate: exact.txnDate,
        statementLineId: String(exact._id),
        statementMatchedPaymentId: exact.matchedPaymentId || "",
      };
    }
    return {
      ...p,
      statementMatch: "AMOUNT_MISMATCH",
      statementAmount: hits[0].amount,
    };
  });
}

/** Distinct account numbers seen on statement lines — feeds the account selector. */
export async function listStatementAccounts() {
  const accounts = await BankStatementEntry.distinct("accountNumber");
  return accounts.filter(Boolean).sort();
}

/**
 * Retire a statement line so matching and the queues skip it from now on.
 * Idempotent: re-verifying an already verified line is a no-op success.
 */
export async function markStatementVerified(entryId, { userId } = {}) {
  const entry = await BankStatementEntry.findById(entryId);
  if (!entry) return { ok: false, error: "Statement line not found" };

  if (entry.statementVerified) {
    return { ok: true, entry: entry.toObject(), alreadyVerified: true };
  }

  entry.statementVerified = true;
  entry.statementVerifiedAt = new Date();
  entry.statementVerifiedBy = userId || null;
  await entry.save();

  log().info("Statement line verified", {
    entryId: String(entry._id),
    amount: entry.amount,
  });
  return { ok: true, entry: entry.toObject(), alreadyVerified: false };
}

/**
 * Load statement lines an accountant exported from net banking.
 *
 * Re-running the same file is safe, and so is importing lines the API sync
 * already saved: safeInsertBankTransactions compares every line with what is
 * stored and only adds new ones. Returns counts so the caller can say what
 * actually happened.
 *
 * @param {{ csv?: string, rows?: Array, accountNumber?: string, userId?: string }} args
 */
export async function importStatementRows({ csv, rows, accountNumber, userId } = {}) {
  const account = String(accountNumber || "").trim();
  if (!account) return { ok: false, error: "Pick the bank account these lines belong to" };

  let parsed = Array.isArray(rows) ? rows : null;
  let skippedRows = [];

  if (!parsed) {
    const result = parseStatementCsv(csv);
    if (!result.ok) return { ok: false, error: result.error };
    parsed = result.rows;
    skippedRows = result.skipped;
  }

  if (!parsed.length) return { ok: false, error: "No transaction rows could be read from the file" };
  if (parsed.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `That file has ${parsed.length} rows; import at most ${MAX_IMPORT_ROWS} at a time`,
    };
  }

  const entries = parsed.map((row) => ({
    ...row,
    txnDate: row.txnDate instanceof Date ? row.txnDate : new Date(row.txnDate),
    accountNumber: account,
    source: "IMPORT",
    rawResponse: { imported: true, importedBy: userId ? String(userId) : null, at: new Date() },
  }));

  const result = await safeInsertBankTransactions(entries);
  const credits = entries.filter((e) => e.amount > 0).length;

  log().info("Statement imported", {
    account,
    inserted: result.inserted,
    skipped: result.skipped,
    userId: userId ? String(userId) : null,
  });

  return {
    ok: true,
    inserted: result.inserted,
    duplicates: result.skipped,
    total: entries.length,
    credits,
    unreadable: skippedRows,
  };
}
