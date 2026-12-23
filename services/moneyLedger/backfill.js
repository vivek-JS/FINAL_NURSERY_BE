import mongoose from "mongoose";
import MoneyLedgerEntry from "../../models/moneyLedgerEntry.model.js";
import MerchantSellOrder from "../../models/sellOrder.model.js";
import PurchaseOrder from "../../models/purchaseOrder.model.js";
import GRN from "../../models/grn.model.js";
import PurchaseReturn from "../../models/purchaseReturn.model.js";
import { postEntry, roundMoney } from "./postEntry.js";
import { postPurchaseFromGrn, postPurchaseReturnAp, syncSupplierOutstanding } from "./purchasePosts.js";
import { postSellOrderAr } from "./sellPosts.js";
import Merchant from "../../models/merchant.model.js";
import Supplier from "../../models/supplier.model.js";

async function resolveApParty(supplierId) {
  if (!supplierId) return null;
  const s = await Supplier.findById(supplierId).select("name").lean();
  if (s) return { partyType: "SUPPLIER", partyId: s._id, partyName: s.name || "" };
  const m = await Merchant.findById(supplierId).select("name").lean();
  if (m) return { partyType: "MERCHANT", partyId: m._id, partyName: m.name || "" };
  return { partyType: "SUPPLIER", partyId: supplierId, partyName: "" };
}

/**
 * Idempotent historical backfill for money ledger.
 */
export async function runMoneyLedgerBackfill({ dryRun = false, limit = 0 } = {}) {
  const stats = {
    sellOrders: 0,
    sellOrderPayments: 0,
    grns: 0,
    poPayments: 0,
    purchaseReturns: 0,
    agriCustomerOrders: 0,
    agriCustomerPayments: 0,
    agriMerchantOrders: 0,
    agriMerchantPayments: 0,
    agriSalesReturns: 0,
    errors: [],
  };

  // 1) Classic sell orders
  const sellQ = MerchantSellOrder.find({}).sort({ createdAt: 1 });
  if (limit > 0) sellQ.limit(limit);
  const sells = await sellQ;
  for (const so of sells) {
    try {
      if (dryRun) {
        stats.sellOrders += 1;
        continue;
      }
      const r = await postSellOrderAr(so, so.createdBy);
      if (r?.ok && !r.skipped) {
        stats.sellOrders += 1;
        stats.sellOrderPayments += (r.paymentResults || []).filter((x) => x?.created).length;
      }
    } catch (e) {
      stats.errors.push(`sell ${so._id}: ${e.message}`);
    }
  }

  // 2) Approved GRNs → purchase AP (case-insensitive status)
  const grnQ = GRN.find({
    status: { $regex: /^approved$/i },
  }).sort({ createdAt: 1 });
  if (limit > 0) grnQ.limit(limit);
  const grns = await grnQ;
  for (const grn of grns) {
    try {
      if (dryRun) {
        stats.grns += 1;
        continue;
      }
      const r = await postPurchaseFromGrn(grn, grn.updatedBy || grn.createdBy);
      if (r?.ok) stats.grns += 1;
    } catch (e) {
      stats.errors.push(`grn ${grn._id}: ${e.message}`);
    }
  }

  // 3) PO embedded payments (synthetic if only paidAmount) — book from PO line mix
  const pos = await PurchaseOrder.find({
    $or: [{ paidAmount: { $gt: 0 } }, { "payments.0": { $exists: true } }],
  }).limit(limit > 0 ? limit : 10000);
  for (const po of pos) {
    try {
      const party = await resolveApParty(po.supplier);
      if (!party) continue;

      let agriLine = 0;
      let classicLine = 0;
      for (const it of po.items || []) {
        const lineAmt = roundMoney(Number(it.amount) || (Number(it.quantity) || 0) * (Number(it.rate) || 0));
        if (it.isRamAgriProduct) agriLine = roundMoney(agriLine + lineAmt);
        else classicLine = roundMoney(classicLine + lineAmt);
      }
      const lineSum = roundMoney(agriLine + classicLine);
      /** book → share of a payment (1.0 for single-book POs) */
      const bookShares = [];
      if (lineSum <= 0) {
        bookShares.push({ book: "BIOTECH", share: 1 });
      } else if (agriLine > 0 && classicLine <= 0) {
        bookShares.push({ book: "RAM_AGRI", share: 1 });
      } else if (classicLine > 0 && agriLine <= 0) {
        bookShares.push({ book: "BIOTECH", share: 1 });
      } else {
        bookShares.push({ book: "BIOTECH", share: classicLine / lineSum });
        bookShares.push({ book: "RAM_AGRI", share: agriLine / lineSum });
      }

      const payments =
        po.payments?.length > 0
          ? po.payments
          : po.paidAmount > 0
            ? [
                {
                  _id: po._id,
                  paidAmount: po.paidAmount,
                  paymentDate: po.updatedAt || po.poDate || po.createdAt,
                  paymentStatus: "COLLECTED",
                  modeOfPayment: "Cash",
                  _synthetic: true,
                },
              ]
            : [];

      for (const p of payments) {
        if (String(p.paymentStatus || "COLLECTED").toUpperCase() !== "COLLECTED") continue;
        const amt = roundMoney(p.paidAmount);
        if (amt <= 0) continue;
        if (dryRun) {
          stats.poPayments += 1;
          continue;
        }
        for (const { book, share } of bookShares) {
          const bookAmt = roundMoney(amt * share);
          if (bookAmt <= 0) continue;
          const key = p._synthetic
            ? `${book.toLowerCase()}:ap:po:${po._id}:payment:synthetic_paid`
            : `${book.toLowerCase()}:ap:po:${po._id}:payment:${p._id}`;
          await postEntry({
            book,
            side: "AP",
            partyType: party.partyType,
            partyId: party.partyId,
            partyName: party.partyName,
            entryDate: p.paymentDate || po.poDate || po.updatedAt || new Date(),
            refType: "PAYMENT",
            documentType: "PurchaseOrder",
            documentId: po._id,
            documentNumber: po.poNumber || "",
            paymentId: p._synthetic ? undefined : p._id,
            debit: bookAmt,
            description: `Backfill supplier payment on ${po.poNumber || ""}`,
            reference: po.poNumber || "",
            idempotencyKey: key,
            createdBy: po.createdBy,
            metadata: { backfill: true, synthetic: !!p._synthetic },
          });
        }
        stats.poPayments += 1;
      }
      if (!dryRun) await syncSupplierOutstanding(party.partyType, party.partyId);
    } catch (e) {
      stats.errors.push(`po ${po._id}: ${e.message}`);
    }
  }

  // 3b) POs received / partial with amount but no approved GRN ledger yet → use PO date
  const receivedPos = await PurchaseOrder.find({
    status: { $in: ["received", "partial_received", "RECEIVED", "PARTIAL_RECEIVED"] },
    "items.0": { $exists: true },
  })
    .limit(limit > 0 ? limit : 10000)
    .lean();

  for (const po of receivedPos) {
    try {
      const party = await resolveApParty(po.supplier);
      if (!party) continue;
      let classicTotal = 0;
      let agriTotal = 0;
      for (const item of po.items || []) {
        const qty = Number(item.receivedQuantity ?? item.quantity) || 0;
        if (qty <= 0) continue;
        const rate = Number(item.rate) || 0;
        const amt = roundMoney(Number(item.amount) || qty * rate);
        if (item.isRamAgriProduct) agriTotal = roundMoney(agriTotal + amt);
        else classicTotal = roundMoney(classicTotal + amt);
      }
      if (classicTotal <= 0 && agriTotal <= 0) continue;

      // Skip if a GRN already covers this PO in ledger
      const hasGrnLedger = await MoneyLedgerEntry.exists({
        documentType: "GRN",
        refType: "PURCHASE",
        "metadata.purchaseOrderId": po._id,
      });
      if (hasGrnLedger) continue;

      if (dryRun) {
        stats.grns += 1;
        continue;
      }

      const entryDate = po.poDate || po.updatedAt || po.createdAt || new Date();
      if (classicTotal > 0) {
        await postEntry({
          book: "BIOTECH",
          side: "AP",
          partyType: party.partyType,
          partyId: party.partyId,
          partyName: party.partyName,
          entryDate,
          refType: "PURCHASE",
          documentType: "PurchaseOrder",
          documentId: po._id,
          documentNumber: po.poNumber || "",
          credit: classicTotal,
          description: `Backfill purchase (classic) PO ${po.poNumber || ""}`,
          reference: po.poNumber || "",
          idempotencyKey: `biotech:ap:po:${po._id}:purchase:classic`,
          createdBy: po.createdBy,
          metadata: { backfill: true, source: "PO_WITHOUT_GRN_LEDGER" },
        });
      }
      if (agriTotal > 0) {
        await postEntry({
          book: "RAM_AGRI",
          side: "AP",
          partyType: party.partyType,
          partyId: party.partyId,
          partyName: party.partyName,
          entryDate,
          refType: "PURCHASE",
          documentType: "PurchaseOrder",
          documentId: po._id,
          documentNumber: po.poNumber || "",
          credit: agriTotal,
          description: `Backfill purchase (Ram Agri) PO ${po.poNumber || ""}`,
          reference: po.poNumber || "",
          idempotencyKey: `ram_agri:ap:po:${po._id}:purchase:agri`,
          createdBy: po.createdBy,
          metadata: { backfill: true, source: "PO_WITHOUT_GRN_LEDGER" },
        });
      }
      stats.grns += 1;
      await syncSupplierOutstanding(party.partyType, party.partyId);
    } catch (e) {
      stats.errors.push(`po-purchase ${po._id}: ${e.message}`);
    }
  }
  // 4) Purchase returns — heal stock-done / ledger-missing (idempotent)
  const prs = await PurchaseReturn.find({ status: "COMPLETED" }).limit(limit > 0 ? limit : 10000);
  for (const pr of prs) {
    try {
      if (dryRun) {
        stats.purchaseReturns += 1;
        continue;
      }
      const already = await MoneyLedgerEntry.exists({
        documentType: "PurchaseReturn",
        documentId: pr._id,
        refType: "PURCHASE_RETURN",
      });
      if (already) {
        if (pr.ledgerStatus !== "POSTED" && pr.ledgerStatus !== "SKIPPED") {
          pr.ledgerStatus = Number(pr.totalAmount) > 0 ? "POSTED" : "SKIPPED";
          pr.ledgerError = "";
          await pr.save();
        }
        continue;
      }
      const r = await postPurchaseReturnAp(pr, pr.createdBy);
      if (r?.skipped) {
        pr.ledgerStatus = "SKIPPED";
        pr.ledgerError = "";
        await pr.save();
        stats.purchaseReturns += 1;
      } else if (r?.ok) {
        pr.ledgerStatus = "POSTED";
        pr.ledgerError = "";
        await pr.save();
        stats.purchaseReturns += 1;
      } else {
        pr.ledgerStatus = "FAILED";
        pr.ledgerError = r?.error || "backfill failed";
        await pr.save();
        stats.errors.push(`pr ${pr._id}: ${r?.error || "failed"}`);
      }
    } catch (e) {
      stats.errors.push(`pr ${pr._id}: ${e.message}`);
    }
  }

  // Agri customer/B2B/return backfill skipped — agri models removed.

  const totalLines = await MoneyLedgerEntry.countDocuments();
  return { ok: true, dryRun, stats, moneyLedgerEntryCount: totalLines };
}
