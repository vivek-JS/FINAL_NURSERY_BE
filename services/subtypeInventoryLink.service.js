import mongoose from "mongoose";
import SubtypeInventoryLink from "../models/subtypeInventoryLink.model.js";
import Product from "../models/product.model.js";

/**
 * List active multi-links for a CMS plant + subtype.
 */
export async function listSubtypeInventoryLinks(plantId, subtypeId) {
  if (!plantId || !subtypeId) return [];
  return SubtypeInventoryLink.find({
    plantId,
    subtypeId,
    isActive: true,
  })
    .populate({
      path: "productId",
      select:
        "name code currentStock category primaryUnit tentativePlantsPerPacket ramAgriCropId ramAgriVarietyId",
    })
    .sort({ source: 1, createdAt: 1 })
    .lean();
}

/**
 * Enrich link rows with display labels / variety names / stock hints.
 */
export function enrichLinkRows(links = []) {
  return (links || []).map((link) => {
    const row = { ...link };
    // Some existing records may have an incorrect `source` value.
    // Prefer inferring pool type from the presence of linked IDs.
    const hasRamAgri = Boolean(link.ramAgriCropId) || Boolean(link.ramAgriVarietyId);
    const hasBiotech = Boolean(link.productId);

    if (link.source === "RAM_AGRI" || hasRamAgri) {
      const crop = link.ramAgriCropId;
      const variety = (crop?.varieties || []).find(
        (v) => String(v._id) === String(link.ramAgriVarietyId)
      );
      row.displayName =
        link.label ||
        (crop && variety
          ? `${crop.cropName} — ${variety.name}`
          : "Ram Agri variety");
      row.ramAgriVarietyName = variety?.name || "";
      row.availableStock = Number(variety?.currentStock) || 0;
    } else if ((link.source === "BIOTECH" || hasBiotech) && link.productId) {
      const p = link.productId;
      const crop = p?.ramAgriCropId;
      const variety = (crop?.varieties || []).find(
        (v) => String(v._id) === String(p?.ramAgriVarietyId)
      );
      row.displayName = p?.name || link.label || "Biotech product";
      row.availableStock = Number(p?.currentStock) || 0;
      row.ramAgriCropName = crop?.cropName || "";
      row.ramAgriVarietyName = variety?.name || "";
    }
    return row;
  });
}

/**
 * Add a Biotech product link (1:N — does not clear other links).
 */
export async function addBiotechSubtypeLink({
  plantId,
  subtypeId,
  productId,
  label,
  userId,
}) {
  if (!mongoose.isValidObjectId(plantId) || !mongoose.isValidObjectId(subtypeId)) {
    throw new Error("Invalid plant or subtype ID");
  }
  if (!productId || !mongoose.isValidObjectId(productId)) {
    throw new Error("Select a Biotech seed product");
  }
  const product = await Product.findById(productId);
  if (!product) throw new Error("Product not found");
  if (!/^seeds$/i.test(String(product.category || ""))) {
    throw new Error("Only seed products can be assigned to a subtype");
  }

  // Keep classic fields for sowing resolve / backlog (product may sit on multiple subtypes via links;
  // still set plant/subtype on product for primary discovery).
  product.plantId = plantId;
  product.subtypeId = subtypeId;
  product.updatedBy = userId;
  await product.save({ validateBeforeSave: false });

  const link = await SubtypeInventoryLink.findOneAndUpdate(
    {
      plantId,
      subtypeId,
      source: "BIOTECH",
      productId,
    },
    {
      $set: {
        isActive: true,
        label: label || product.name || "",
        updatedBy: userId,
      },
      $setOnInsert: {
        createdBy: userId,
      },
    },
    { upsert: true, new: true }
  );

  return link.toObject ? link.toObject() : link;
}

/**
 * Ram Agri variety links are disabled on this server.
 */
export async function addRamAgriSubtypeLink() {
  throw new Error("Ram Agri Input seed links are disabled on this server");
}

/**
 * Soft-remove a link by id (or by composite keys).
 */
export async function removeSubtypeInventoryLink({
  linkId,
  plantId,
  subtypeId,
  source,
  productId,
  cropId,
  varietyId,
  userId,
}) {
  let link = null;
  if (linkId && mongoose.isValidObjectId(linkId)) {
    link = await SubtypeInventoryLink.findById(linkId);
  } else if (source === "BIOTECH" && productId) {
    link = await SubtypeInventoryLink.findOne({
      plantId,
      subtypeId,
      source: "BIOTECH",
      productId,
      isActive: true,
    });
  } else if (source === "RAM_AGRI" && varietyId) {
    link = await SubtypeInventoryLink.findOne({
      plantId,
      subtypeId,
      source: "RAM_AGRI",
      ramAgriCropId: cropId,
      ramAgriVarietyId: varietyId,
      isActive: true,
    });
  }
  if (!link) throw new Error("Link not found");

  link.isActive = false;
  link.updatedBy = userId;
  await link.save();

  // Soft-clear legacy fields when no other active link remains for that target.
  if (link.source === "BIOTECH" && link.productId) {
    const other = await SubtypeInventoryLink.countDocuments({
      productId: link.productId,
      source: "BIOTECH",
      isActive: true,
    });
    if (other === 0) {
      await Product.updateOne(
        { _id: link.productId },
        {
          $set: {
            plantId: null,
            subtypeId: null,
            plantSubtypeInfo: [],
            updatedBy: userId,
          },
        }
      );
    }
  }

  return link.toObject ? link.toObject() : link;
}

/**
 * Candidates for sowing issue availability (multi-link).
 */
export async function getSubtypeInventoryCandidates(plantId, subtypeId) {
  const links = enrichLinkRows(await listSubtypeInventoryLinks(plantId, subtypeId));
  // Prefer pool inference from linked IDs.
  // If both exist (shouldn't), Ram Agri wins because the deduction path relies on these fields.
  const isRamAgri = (l) => Boolean(l.ramAgriCropId) || Boolean(l.ramAgriVarietyId) || l.source === "RAM_AGRI";
  const isBiotech = (l) => Boolean(l.productId) || l.source === "BIOTECH";

  return {
    biotech: links.filter((l) => isBiotech(l) && !isRamAgri(l)),
    ramAgri: links.filter((l) => isRamAgri(l)),
    links,
  };
}
