import Farmer from "../models/farmer.model.js";
import Village from "../models/village.model.js";
import Order from "../models/order.model.js";
import User from "../models/user.model.js";
import AppError from "../utility/appError.js";
import catchAsync from "../utility/catchAsync.js";
import { getAll, updateOne, deleteOne } from "./factory.controller.js";
import XLSX from "xlsx";
import fs from "fs";
import generateResponse from "../utility/responseFormat.js";

/** Ensure salesPerson is a populated object with name (populate + batch lookup fallback). */
async function enrichOrdersWithSalesPerson(orders = []) {
  if (!Array.isArray(orders) || orders.length === 0) return orders;

  const missingIds = [
    ...new Set(
      orders
        .map((o) => {
          const sp = o?.salesPerson;
          if (!sp) return null;
          if (typeof sp === "object" && sp.name) return null;
          return String(sp._id || sp);
        })
        .filter(Boolean)
    ),
  ];

  let byId = new Map();
  if (missingIds.length) {
    const users = await User.find({ _id: { $in: missingIds } })
      .select("name phoneNumber jobTitle")
      .lean();
    byId = new Map(users.map((u) => [String(u._id), u]));
  }

  return orders.map((o) => {
    const sp = o?.salesPerson;
    if (sp && typeof sp === "object" && sp.name) {
      return {
        ...o,
        salesPersonName: sp.name,
      };
    }
    const id = sp ? String(sp._id || sp) : null;
    if (!id) return { ...o, salesPersonName: null };
    const user = byId.get(id);
    const populated = user
      ? {
          _id: user._id,
          name: user.name,
          phoneNumber: user.phoneNumber,
          jobTitle: user.jobTitle,
        }
      : { _id: id, name: null };
    return {
      ...o,
      salesPerson: populated,
      salesPersonName: user?.name || null,
    };
  });
}

const getFarmers = getAll(Farmer, "Farmer");
const updateFarmer = updateOne(Farmer, "Farmer");
const deleteFarmer = deleteOne(Farmer, "Farmer");

/** GET /farmer/filter-options - States + cascading district/taluka/village (optional stateName) */
export const getFarmerFilterOptions = catchAsync(async (req, res) => {
  const { district, taluka, stateName } = req.query;
  const stateFilter = stateName ? { stateName: String(stateName) } : {};
  const talukaFilter = { ...stateFilter };
  if (district) talukaFilter.districtName = String(district);
  const villageFilter = { ...stateFilter };
  if (district) villageFilter.districtName = String(district);
  if (taluka) villageFilter.talukaName = String(taluka);

  const [states, districts, talukas, villages] = await Promise.all([
    Farmer.distinct("stateName").then((arr) => arr.filter(Boolean).sort()),
    Farmer.distinct("districtName", stateFilter).then((arr) => arr.filter(Boolean).sort()),
    Farmer.distinct("talukaName", talukaFilter).then((arr) => arr.filter(Boolean).sort()),
    Farmer.distinct("village", villageFilter).then((arr) => arr.filter(Boolean).sort()),
  ]);
  return res.status(200).json(
    generateResponse("Success", "Filter options fetched", {
      states,
      districts,
      talukas,
      villages,
    })
  );
});

/** Unique village + taluka pairs from farmer records. Rebuilt at most every 10 minutes. */
let farmerVillageCache = { at: 0, rows: [] };
const FARMER_VILLAGE_CACHE_MS = 10 * 60 * 1000;

async function loadFarmerVillagePairs() {
  if (farmerVillageCache.rows.length && Date.now() - farmerVillageCache.at < FARMER_VILLAGE_CACHE_MS) {
    return farmerVillageCache.rows;
  }
  const rows = await Farmer.aggregate([
    { $match: { village: { $type: "string", $nin: ["", null] } } },
    {
      $group: {
        _id: {
          village: { $toLower: "$village" },
          taluka: { $toLower: { $ifNull: ["$talukaName", "$taluka"] } },
          district: { $toLower: { $ifNull: ["$districtName", "$district"] } },
        },
        village: { $first: "$village" },
        taluka: {
          $first: {
            $cond: [
              { $gt: [{ $strLenCP: { $ifNull: ["$talukaName", ""] } }, 0] },
              "$talukaName",
              { $ifNull: ["$taluka", ""] },
            ],
          },
        },
        district: {
          $first: {
            $cond: [
              { $gt: [{ $strLenCP: { $ifNull: ["$districtName", ""] } }, 0] },
              "$districtName",
              { $ifNull: ["$district", ""] },
            ],
          },
        },
      },
    },
    { $project: { _id: 0, village: 1, taluka: 1, district: 1 } },
  ]);
  farmerVillageCache = { at: Date.now(), rows };
  return rows;
}

/** GET /farmer/village-suggestions?q= — village and taluka from farmer records. */
export const suggestFarmerVillages = catchAsync(async (req, res) => {
  const q = String(req.query.q || req.query.search || "").trim().toLowerCase();
  const words = q.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0 || q.length < 2) {
    return res.status(200).json(generateResponse("Success", "Village suggestions", []));
  }
  const rows = await loadFarmerVillagePairs();
  const hits = [];
  for (const row of rows) {
    const village = String(row.village || "").trim();
    const taluka = String(row.taluka || "").trim();
    const district = String(row.district || "").trim();
    if (!village) continue;
    const hay = `${village} ${taluka} ${district}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    hits.push({ village, taluka, district });
  }
  hits.sort((a, b) => {
    const aStart = a.village.toLowerCase().startsWith(q) ? 0 : 1;
    const bStart = b.village.toLowerCase().startsWith(q) ? 0 : 1;
    if (aStart !== bStart) return aStart - bStart;
    return a.village.localeCompare(b.village) || a.taluka.localeCompare(b.taluka) || a.district.localeCompare(b.district);
  });
  const top = hits.slice(0, 15);
  const names = [...new Set(top.map((hit) => hit.village).filter(Boolean))];
  const stored = names.length
    ? await Village.find({
        village: { $in: names.map((name) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i")) },
        geoStatus: "ok",
      })
        .select("village taluka district latitude longitude geoStatus")
        .lean()
    : [];
  const withPoints = top.map((hit) => {
    const row = stored.find(
      (item) =>
        String(item.village || "").trim().toLowerCase() === hit.village.toLowerCase() &&
        String(item.taluka || "").trim().toLowerCase() === hit.taluka.toLowerCase() &&
        String(item.district || "").trim().toLowerCase() === hit.district.toLowerCase()
    );
    const latitude = Number(row?.latitude);
    const longitude = Number(row?.longitude);
    return {
      ...hit,
      latitude: Number.isFinite(latitude) ? latitude : null,
      longitude: Number.isFinite(longitude) ? longitude : null,
    };
  });
  return res.status(200).json(generateResponse("Success", "Village suggestions", withPoints));
});

function addressPart(components, type) {
  const row = (components || []).find((part) => Array.isArray(part?.types) && part.types.includes(type));
  return String(row?.long_name || "").trim();
}

/** India Geocoding: level 4 is the taluka, level 3 is the district, level 2 is the division. */
function placeFromGoogle(parts) {
  const village =
    addressPart(parts, "locality") ||
    addressPart(parts, "sublocality") ||
    addressPart(parts, "neighborhood") ||
    addressPart(parts, "administrative_area_level_4");
  const taluka = addressPart(parts, "administrative_area_level_4");
  const level3 = addressPart(parts, "administrative_area_level_3");
  const level2 = addressPart(parts, "administrative_area_level_2");
  const district = level3 || (level2 && !/division$/i.test(level2) ? level2 : "");
  return { village, taluka, district };
}

async function geocodeAddress(key, address, components) {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", address);
  url.searchParams.set("components", components);
  url.searchParams.set("language", "en");
  url.searchParams.set("region", "in");
  url.searchParams.set("key", key);
  const response = await fetch(url);
  return response.json();
}

/**
 * GET /farmer/place-search?q=
 * Google Geocoding for village / taluka / district. Empty when the API key is missing or the API is off.
 */
export const searchPlaces = catchAsync(async (req, res) => {
  const q = String(req.query.q || req.query.search || "").trim();
  if (q.length < 2) {
    return res.status(200).json(generateResponse("Success", "Places", { google: false, results: [] }));
  }
  const key = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (!key) {
    return res.status(200).json(
      generateResponse("Success", "Places", {
        google: false,
        reason: "GOOGLE_MAPS_API_KEY is not set. Enable Geocoding API in Google Cloud and add the key.",
        results: [],
      })
    );
  }
  let body = await geocodeAddress(key, q, "country:IN|administrative_area:Maharashtra");
  if (body.status === "ZERO_RESULTS") {
    body = await geocodeAddress(key, q, "country:IN");
  }
  if (body.status !== "OK" && body.status !== "ZERO_RESULTS") {
    console.error("[place-search]", body.status, body.error_message || "");
    return res.status(200).json(
      generateResponse("Success", "Places", {
        google: false,
        reason: body.error_message || body.status || "Google place search failed",
        results: [],
      })
    );
  }
  const results = [];
  for (const row of (body.results || []).slice(0, 6)) {
    const { village, taluka, district } = placeFromGoogle(row.address_components || []);
    const latitude = Number(row.geometry?.location?.lat);
    const longitude = Number(row.geometry?.location?.lng);
    if (!village || !Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    results.push({ village, taluka, district, latitude, longitude });
  }
  return res.status(200).json(generateResponse("Success", "Places", { google: true, results }));
});

function exactPlace(value) {
  return new RegExp(`^${String(value).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
}

/** POST /farmer/village-point — manager saves the corrected pin for one village. */
export const saveVillagePoint = catchAsync(async (req, res, next) => {
  const village = String(req.body?.village || "").trim();
  const taluka = String(req.body?.taluka || "").trim();
  const district = String(req.body?.district || "").trim();
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  if (!village || !taluka || !district) {
    return next(new AppError("Village, taluka and district are required", 400));
  }
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return next(new AppError("Valid coordinates are required", 400));
  }
  const point = { latitude, longitude, geoStatus: "ok", geoSource: "manager", geoNote: "" };
  let row = await Village.findOne({
    village: exactPlace(village),
    taluka: exactPlace(taluka),
    district: exactPlace(district),
  });
  if (row) {
    Object.assign(row, point);
    await row.save();
  } else {
    row = await Village.create({ village, taluka, district, stateName: "Maharashtra", ...point });
  }
  await Farmer.updateMany(
    {
      village: exactPlace(village),
      $and: [
        { $or: [{ talukaName: exactPlace(taluka) }, { taluka: exactPlace(taluka) }] },
        { $or: [{ districtName: exactPlace(district) }, { district: exactPlace(district) }] },
      ],
    },
    { $set: { latitude, longitude } }
  );
  return res.status(200).json(
    generateResponse("Success", "Village coordinates saved", {
      village: row.village,
      taluka: row.taluka,
      district: row.district,
      latitude: row.latitude,
      longitude: row.longitude,
    })
  );
});

const findFarmer = catchAsync(async (req, res, next) => {
  const { mobileNumber } = req.params;
  const farmer = await Farmer.findOne({ mobileNumber });

  if (farmer) {
    // Return the farmer record if found
    return res.status(200).json({
      status: "success",
      message: "Farmer record found",
      data: farmer,
    });
  }

  // Return a "No record found" message if no farmer is found
  return res.status(404).json({
    status: "fail",
    message: "No record found for the given mobile number",
  });
});

const createFarmer = catchAsync(async (req, res, next) => {
  let farmer = await Farmer.findOne({ mobileNumber: req.body.mobileNumber });

  if (!farmer) {
    farmer = await new Farmer(req.body).save();
  }

  // Handle referral logic if referredBy is provided
  if (req.body.referredBy) {
    try {
      // Find the referring farmer
      const referringFarmer = await Farmer.findById(req.body.referredBy);
      
      if (referringFarmer) {
        // Add this farmer to the referring farmer's referredTo array
        await Farmer.findByIdAndUpdate(
          req.body.referredBy,
          {
            $push: {
              referredTo: {
                farmerId: farmer._id,
                orderId: null // Will be updated when order is created
              }
            }
          }
        );
      }
    } catch (error) {
      console.error("Error handling referral:", error);
      // Don't fail the farmer creation if referral fails
    }
  }

  req.body.farmer = farmer._id;
  next();
});

// Upload excel sheet of farmers and this will add them into database
const uploadFarmers = catchAsync(async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ error: "No file uploaded" });
  }

  // Read the Excel file
  const workbook = XLSX.readFile(req.file.path);
  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const data = XLSX.utils.sheet_to_json(worksheet);

  // Validate required fields
  const requiredFields = [
    "name",
    "village",
    "taluka",
    "district",
    "stateName",
    "talukaName",
    "districtName",
    "state",
    "mobileNumber",
  ];

  const invalidRows = [];
  const validData = [];

  // Process each row
  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    const missingFields = requiredFields.filter((field) => !row[field]);

    if (missingFields.length > 0) {
      invalidRows.push({
        row: i + 2, // Adding 2 because Excel rows start from 1 and first row is header
        missingFields,
      });
      continue;
    }

    // Convert mobile number to number type if it's string
    if (typeof row.mobileNumber === "string") {
      row.mobileNumber = parseInt(row.mobileNumber);
    }

    validData.push(row);
  }

  if (invalidRows.length > 0) {
    return res.status(400).json({
      error: "Invalid data in Excel file",
      invalidRows,
    });
  }

  // Insert valid data into database
  const result = await Farmer.insertMany(validData, { ordered: false });

  // Clean up - delete the uploaded file
  fs.unlinkSync(req.file.path);

  return res.status(200).json({
    status: "success",
    message: "Data imported successfully",
    insertedCount: result.length,
  });
});

// Get orders of particular farmer
const getFarmerOrder = catchAsync(async (req, res, next) => {
  const { farmerId, orderId } = req.params;
  const limitRaw = req.query?.limit;
  const parsedLimit = parseInt(String(limitRaw ?? ""), 10);
  const limit =
    limitRaw !== undefined && limitRaw !== "" && Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), 200)
      : null;

  const farmer = await Farmer.findById(farmerId);

  if (!farmer) {
    return next(new AppError("Farmer not found", 404));
  }

  let farmerOrders;

  const orderListQuery = Order.find({ farmer: farmerId }).sort({
    orderBookingDate: -1,
    createdAt: -1,
  })
    .populate("plantName", "name")
    .populate({ path: "salesPerson", select: "name phoneNumber jobTitle" })
    .populate("dealer", "name phoneNumber");

  if (orderId) {
    farmerOrders = await Order.find({ orderId, farmer: farmerId })
      .populate("plantName", "name")
      .populate({ path: "salesPerson", select: "name phoneNumber jobTitle" })
      .populate("dealer", "name phoneNumber")
      .lean();
  } else {
    let q = orderListQuery;
    if (limit != null) {
      q = q.limit(limit);
    }
    farmerOrders = await q.lean();
  }

  farmerOrders = await enrichOrdersWithSalesPerson(farmerOrders);

  if (!farmerOrders || farmerOrders.length === 0) {
    return next(new AppError("Order not found", 404));
  }

  const response = generateResponse(
    "Success",
    `Orders / order found successfully`,
    farmerOrders,
    undefined
  );

  return res.status(200).json(response);
});

// Get all farmers with invalid phone numbers
const getInvalidPhoneFarmers = catchAsync(async (req, res, next) => {
  try {
    const farmers = await Farmer.find({ isInvalidPhone: true });
    res.status(200).json({ status: 'success', data: farmers });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// Update farmer phone number and mark as valid
const updateFarmerPhone = catchAsync(async (req, res, next) => {
  try {
    const { id } = req.params;
    const { phoneNumber } = req.body;
    if (!phoneNumber || phoneNumber.length < 10) {
      return res.status(400).json({ status: 'error', message: 'Valid phone number required' });
    }
    const farmer = await Farmer.findById(id);
    if (!farmer) {
      return res.status(404).json({ status: 'error', message: 'Farmer not found' });
    }
    farmer.phoneNumber = phoneNumber;
    farmer.isInvalidPhone = false;
    farmer.originalPhoneNumber = undefined;
    await farmer.save();
    res.status(200).json({ status: 'success', data: farmer });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

// Record WhatsApp send history for farmers (and mirror to FarmerLead)
// Now supports templateName and broadcastName. Default status when creating is 'pending' (updated by webhook).
const recordWhatsappHistory = catchAsync(async (req, res, next) => {
  const {
    farmerIds = [],
    campaignId = null,
    message = "",
    status = "pending", // default to pending; webhook will update to sent/delivered/read/failed
    sendEventId = null,
    timestamp = null,
    templateName = null,
    broadcastName = null
  } = req.body;

  if (!Array.isArray(farmerIds) || farmerIds.length === 0) {
    return res.status(400).json({ status: "error", message: "farmerIds array is required" });
  }

  const time = timestamp ? new Date(timestamp) : new Date();

  const FarmerLead = (await import("../models/farmerLead.model.js")).default;

  const results = { updatedFarmers: [], updatedLeads: [], errors: [] };

  for (const id of farmerIds) {
    try {
      const farmer = await Farmer.findById(id);
      if (!farmer) {
        results.errors.push({ id, reason: "Farmer not found" });
        continue;
      }

      const entry = {
        automationJobId: null,
        sendEventId: sendEventId || null,
        phone: farmer.mobileNumber ? String(farmer.mobileNumber) : "",
        message,
        status,
        timestamp: time,
        localMessageId: null,
        whatsappMessageId: null,
        deliveredAt: null,
        readAt: null,
        failedCode: null,
        failedDetail: null,
        templateName: templateName || null,
        broadcastName: broadcastName || null,
        source: "farmer"
      };

      farmer.whatsappAutomationActivities = farmer.whatsappAutomationActivities || [];
      farmer.whatsappAutomationActivities.push(entry);
      await farmer.save();
      results.updatedFarmers.push(farmer._id);

      // Try to find FarmerLead by phone (string) or numeric
      const phoneStr = String(farmer.mobileNumber || "");
      let lead = await FarmerLead.findOne({ mobileNumber: phoneStr });
      if (!lead) {
        // try numeric match if stored differently
        lead = await FarmerLead.findOne({ mobileNumber: String(parseInt(phoneStr || "0", 10)) });
      }
      if (lead) {
        const leadEntry = {
          ...entry,
          phone: String(lead.mobileNumber || ""),
          source: "lead"
        };
        lead.whatsappAutomationActivities = lead.whatsappAutomationActivities || [];
        lead.whatsappAutomationActivities.push(leadEntry);
        await lead.save();
        results.updatedLeads.push(lead._id);
      }
    } catch (e) {
      results.errors.push({ id, reason: e.message || "failed" });
    }
  }

  return res.status(200).json({ status: "success", data: results });
});

const getFarmerById = catchAsync(async (req, res, next) => {
  const farmer = await Farmer.findById(req.params.id);
  if (!farmer) return next(new AppError("Farmer not found", 404));
  res.status(200).json(generateResponse("Success", "Farmer fetched", farmer));
});

const PREMIUM_FIELDS = ["isPremium", "premiumUpdatedAt", "premiumUpdatedBy"];

/** Premium flag may only change via PATCH /:id/premium (SUPER_ADMIN). */
const stripPremiumFields = (req, res, next) => {
  if (req.body && typeof req.body === "object") {
    for (const key of PREMIUM_FIELDS) delete req.body[key];
  }
  next();
};

const setFarmerPremium = catchAsync(async (req, res, next) => {
  const { isPremium } = req.body || {};
  if (typeof isPremium !== "boolean") {
    return next(new AppError("isPremium (boolean) is required", 400));
  }
  const farmer = await Farmer.findByIdAndUpdate(
    req.params.id,
    {
      isPremium,
      premiumUpdatedAt: new Date(),
      premiumUpdatedBy: req.user?._id || req.user?.id || null,
    },
    { new: true }
  ).select("_id name isPremium premiumUpdatedAt");
  if (!farmer) return next(new AppError("Farmer not found", 404));
  res.status(200).json(generateResponse("Success", "Farmer premium updated", farmer));
});

export {
  createFarmer,
  updateFarmer,
  deleteFarmer,
  findFarmer,
  getFarmers,
  uploadFarmers,
  getFarmerOrder,
  getFarmerById,
  getInvalidPhoneFarmers,
  updateFarmerPhone,
  recordWhatsappHistory,
  stripPremiumFields,
  setFarmerPremium,
};
// Get WhatsApp activity history for farmer by ID
export const getFarmerWhatsappHistory = catchAsync(async (req, res) => {
  const { id } = req.params;
  const farmer = await Farmer.findById(id).lean();
  if (!farmer) return res.status(404).json({ status: "error", message: "Farmer not found" });
  const activities = (farmer.whatsappAutomationActivities || []).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return res.status(200).json({ status: "success", data: activities });
});