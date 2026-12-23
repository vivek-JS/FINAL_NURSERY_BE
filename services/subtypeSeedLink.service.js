import mongoose from "mongoose";
import Product from "../models/product.model.js";
import {
  addBiotechSubtypeLink,
  removeSubtypeInventoryLink,
  listSubtypeInventoryLinks,
  enrichLinkRows,
} from "./subtypeInventoryLink.service.js";

/**
 * Add a seed link to a nursery plant + subtype (1:N — biotech and agri can coexist).
 * source: 'biotech' | 'agri'
 */
export async function assignSubtypeSeed({
  plantId,
  subtypeId,
  source,
  productId,
  cropId,
  varietyId,
  tentativePlantsPerPacket,
  userId,
}) {
  if (!mongoose.isValidObjectId(plantId) || !mongoose.isValidObjectId(subtypeId)) {
    throw new Error("Invalid plant or subtype ID");
  }

  if (source === "agri") {
    throw new Error("Ram Agri Input seed links are disabled on this server");
  }

  if (source === "biotech") {
    if (!productId || !mongoose.isValidObjectId(productId)) {
      throw new Error("Select a Biotech seed product");
    }
    const product = await Product.findById(productId);
    if (!product) throw new Error("Product not found");
    if (!/^seeds$/i.test(String(product.category || ""))) {
      throw new Error("Only seed products can be assigned to a subtype");
    }

    if (Number(tentativePlantsPerPacket) > 0) {
      product.tentativePlantsPerPacket = Number(tentativePlantsPerPacket);
      await product.save();
    }

    const link = await addBiotechSubtypeLink({
      plantId,
      subtypeId,
      productId: product._id,
      userId,
    });

    return {
      source: "biotech",
      link,
      agri: null,
      product: product.toObject ? product.toObject() : product,
    };
  }

  throw new Error('Invalid source — use "biotech" or "agri"');
}

export async function unassignSubtypeSeed(params) {
  return removeSubtypeInventoryLink(params);
}

export async function listLinksForSubtype(plantId, subtypeId) {
  return enrichLinkRows(await listSubtypeInventoryLinks(plantId, subtypeId));
}
