import mongoose from "mongoose";
import { getSubtypeInventoryCandidates } from "./subtypeInventoryLink.service.js";
import Product from "../models/product.model.js";
import Batch from "../models/batch.model.js";

const SOURCES = new Set(["BIOTECH", "RAM_AGRI", "BOTH"]);

/** Historical Ram Agri mirror batches on Biotech products; exclude from warehouse issue. */
export const RAM_AGRI_MIRROR_NOTE_REGEX = /Ram Agri Input/i;

/**
 * Ram Agri Input stock is no longer an issue source on this server.
 */
export function resolvePreferredIssueSource(_ramAgriMatch) {
  return "BIOTECH";
}

/**
 * Normalize office inventory-pool choice for sowing issue.
 * @returns {{ source, packetsFromBiotech, packetsFromRamAgri }}
 */
export function resolveIssueInventorySplit({
  companyIssueQty,
  inventorySource,
  packetsFromBiotech,
  packetsFromRamAgri,
}) {
  const company = Number(companyIssueQty) || 0;
  let source = String(inventorySource || "BIOTECH").toUpperCase().trim();
  if (!SOURCES.has(source)) {
    throw new Error('inventorySource must be BIOTECH, RAM_AGRI, or BOTH');
  }

  let fromBio = Number(packetsFromBiotech);
  let fromAgri = Number(packetsFromRamAgri);

  if (source === "BIOTECH") {
    fromBio = Number.isFinite(fromBio) && fromBio >= 0 ? fromBio : company;
    fromAgri = 0;
    if (Math.abs(fromBio - company) > 0.01) {
      throw new Error(
        `Biotech packets (${fromBio}) must equal company packets to issue (${company})`
      );
    }
  } else if (source === "RAM_AGRI") {
    fromAgri = Number.isFinite(fromAgri) && fromAgri >= 0 ? fromAgri : company;
    fromBio = 0;
    if (Math.abs(fromAgri - company) > 0.01) {
      throw new Error(
        `Ram Agri packets (${fromAgri}) must equal company packets to issue (${company})`
      );
    }
  } else {
    // BOTH — office must enter both counts
    if (!Number.isFinite(fromBio) || fromBio <= 0 || !Number.isFinite(fromAgri) || fromAgri <= 0) {
      throw new Error(
        "For Both, enter packets from Biotech and from Ram Agri Input (both must be > 0)"
      );
    }
    if (Math.abs(fromBio + fromAgri - company) > 0.01) {
      throw new Error(
        `Biotech (${fromBio}) + Ram Agri (${fromAgri}) must equal company packets (${company})`
      );
    }
  }

  return {
    source,
    packetsFromBiotech: fromBio,
    packetsFromRamAgri: fromAgri,
  };
}

/** Unique Biotech product ObjectIds from subtype links + the request product. */
export function collectBiotechProductIds(biotechLinks = [], fallbackProductId) {
  const ids = [];
  const seen = new Set();
  const add = (raw) => {
    const id = raw?._id || raw;
    if (!id || !mongoose.isValidObjectId(id)) return;
    const key = String(id);
    if (seen.has(key)) return;
    seen.add(key);
    ids.push(new mongoose.Types.ObjectId(key));
  };
  for (const link of biotechLinks || []) add(link?.productId);
  add(fallbackProductId);
  return ids;
}

export function packetsInRequestUnit(batch, request) {
  const qty = Number(batch?.remainingQuantity) || 0;
  const batchUnitId = batch?.unit?._id?.toString();
  const primaryUnitId =
    request?.primaryUnit?._id?.toString() || request?.primaryUnit?.toString();
  const secondaryUnitId =
    request?.secondaryUnit?._id?.toString() || request?.secondaryUnit?.toString();
  if (
    batchUnitId &&
    secondaryUnitId &&
    batchUnitId === secondaryUnitId &&
    Number(request?.conversionFactor) > 0
  ) {
    return qty / Number(request.conversionFactor);
  }
  return qty;
}

/** Biotech products that the issue dialog can actually take stock from. */
export async function resolveBiotechIssueProductIds(
  plantId,
  subtypeId,
  fallbackProductId
) {
  const candidates = await getSubtypeInventoryCandidates(plantId, subtypeId);
  let links = candidates.biotech || [];
  if (!links.length && plantId && subtypeId) {
    const products = await Product.find({ plantId, subtypeId }).select("_id").lean();
    links = (products || []).map((p) => ({ productId: p._id }));
  }
  return collectBiotechProductIds(links, fallbackProductId);
}

/** Issuable Biotech warehouse batches across every product linked to this subtype. */
export async function loadBiotechIssueBatches({
  plantId,
  subtypeId,
  fallbackProductId,
} = {}) {
  const productIds = await resolveBiotechIssueProductIds(
    plantId,
    subtypeId,
    fallbackProductId
  );
  if (!productIds.length) return [];
  return Batch.find({
    product: { $in: productIds },
    status: { $in: ["active", "expired"] },
    remainingQuantity: { $gt: 0 },
    notes: { $not: RAM_AGRI_MIRROR_NOTE_REGEX },
  })
    .select(
      "batchNumber product receivedDate supplier purchasePrice quantity remainingQuantity unit status grn expiryDate manufactureDate notes"
    )
    .populate("unit", "name symbol")
    .populate("supplier", "name")
    .populate("product", "name code currentStock")
    .sort({ expiryDate: 1, receivedDate: 1 })
    .lean();
}

/**
 * Biotech products that still carry historical Ram Agri mirror batches.
 * Those packets are not warehouse Biotech stock.
 */
async function withoutRamAgriMirrorStock(biotechLinks) {
  const productIds = biotechLinks
    .map((l) => l.productId?._id || l.productId)
    .filter((id) => id && mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(String(id)));
  if (!productIds.length) return biotechLinks;

  const mirrored = await Batch.aggregate([
    {
      $match: {
        product: { $in: productIds },
        notes: RAM_AGRI_MIRROR_NOTE_REGEX,
        status: { $in: ["active", "expired"] },
        remainingQuantity: { $gt: 0 },
      },
    },
    { $group: { _id: "$product", total: { $sum: "$remainingQuantity" } } },
  ]);
  const mirrorByProduct = new Map(mirrored.map((m) => [String(m._id), Number(m.total) || 0]));

  return biotechLinks.map((link) => {
    const pid = String(link.productId?._id || link.productId || "");
    const mirror = mirrorByProduct.get(pid) || 0;
    if (!mirror) return link;
    return {
      ...link,
      availableStock: Math.max(0, (Number(link.availableStock) || 0) - mirror),
    };
  });
}

/**
 * Availability payload for issue dialog (multi-link).
 */
export async function buildIssueInventoryAvailability(plantId, subtypeId, productId) {
  const candidates = await getSubtypeInventoryCandidates(plantId, subtypeId);
  const preferredSource = resolvePreferredIssueSource(null);

  let biotechLinks = candidates.biotech || [];

  if (biotechLinks.length === 0) {
    const biotechProducts = await Product.find({
      plantId: plantId,
      subtypeId: subtypeId,
    })
      .select("_id name currentStock")
      .lean();

    biotechLinks = (biotechProducts || []).map((p) => ({
      source: "BIOTECH",
      displayName: p?.name,
      productId: p?._id,
      availableStock: Number(p?.currentStock) || 0,
    }));
  }

  biotechLinks = await withoutRamAgriMirrorStock(biotechLinks);

  const biotechAvailable = biotechLinks.reduce((s, l) => s + (Number(l.availableStock) || 0), 0);

  return {
    ...candidates,
    biotech: biotechLinks,
    ramAgri: [],
    ramAgriBatches: [],
    preferredSource,
    totals: {
      biotechAvailable,
      ramAgriAvailable: 0,
    },
  };
}

export async function deductRamAgriForSowingIssue() {
  return {
    ok: false,
    error: "Ram Agri Input sowing issue is disabled on this server",
    allocations: [],
  };
}

export function isValidObjectId(id) {
  return mongoose.isValidObjectId(id);
}
