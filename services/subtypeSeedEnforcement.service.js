import mongoose from "mongoose";
import Product from "../models/product.model.js";

/** Unassign other seed SKUs from the same plant + subtype (keep one). */
export async function clearOtherSeedProductsOnSubtype(productId, plantId, subtypeId, userId) {
  if (!plantId || !subtypeId) return { modified: 0 };
  const filter = {
    plantId,
    subtypeId,
    category: { $regex: /^seeds$/i },
    isActive: { $ne: false },
  };
  if (productId && mongoose.isValidObjectId(productId)) {
    filter._id = { $ne: productId };
  }
  const result = await Product.updateMany(filter, {
    $set: {
      plantId: null,
      subtypeId: null,
      plantSubtypeInfo: [],
      updatedBy: userId,
    },
  });
  return { modified: result.modifiedCount || 0 };
}

/** Ram Agri variety sowing maps are gone with the agri models. */
export async function clearOtherAgriVarietiesOnPlantSubtype(
  _keepCropId,
  _keepVarietyId,
  _plantId,
  _subtypeId,
  _userId
) {
  return { varietiesCleared: 0 };
}

export async function clearAllAgriVarietiesOnPlantSubtype(_plantId, _subtypeId, _userId) {
  return { varietiesCleared: 0 };
}
