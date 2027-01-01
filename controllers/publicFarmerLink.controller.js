import PublicFarmerLink from "../models/publicFarmerLink.model.js";
import FarmerLead from "../models/farmerLead.model.js";
import User from "../models/user.model.js";
import catchAsync from "../utility/catchAsync.js";
import AppError from "../utility/appError.js";
import generateResponse from "../utility/responseFormat.js";
import { expandLocationRulesVillages } from "../services/publicLinkLocation.service.js";
import { saveDailyTargets, upsertFromPublicLink } from "../services/fieldLead.service.js";
import { fetchLeadFarmerStats } from "../services/leadFarmerStats.service.js";
import { resolvePublicLinkEmployees } from "../services/publicLinkEmployee.service.js";
import { getIstTodayYmd } from "../utility/istOrderDateStats.js";
import { leadCreatedAtFilter, liveSummaryPeriodRange, normalizeLiveSummaryPeriod } from "../services/publicLinkLivePeriod.service.js";

const normalizeSlug = (value) => {
  if (!value) return "";
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
};

export const createPublicFarmerLink = catchAsync(async (req, res, next) => {
  const { name, slug, description, locationRules, maxSubmissions, meta, isActive, assignedUserIds, dailyTarget } = req.body;

  if (!name || !Array.isArray(locationRules) || locationRules.length === 0) {
    return next(new AppError("Name and at least one location rule are required", 400));
  }

  const finalSlug = normalizeSlug(slug || name);

  const existing = await PublicFarmerLink.findOne({ slug: finalSlug });
  if (existing) {
    return next(new AppError("Slug already in use. Please choose another.", 400));
  }

  const expandedRules = await expandLocationRulesVillages(locationRules);

  const link = await PublicFarmerLink.create({
    name: name.trim(),
    slug: finalSlug,
    description: description || "",
    locationRules: expandedRules,
    maxSubmissions,
    meta,
    isActive: isActive !== undefined ? Boolean(isActive) : true,
    assignedUserIds: Array.isArray(assignedUserIds) ? assignedUserIds : [],
    createdBy: req.user?._id
  });

  await saveDailyTargets(link.assignedUserIds, dailyTarget ?? 10);

  return res.status(201).json(
    generateResponse("success", "Public farmer link created", {
      link
    })
  );
});

export const getPublicFarmerLinks = catchAsync(async (req, res) => {
  const links = await PublicFarmerLink.aggregate([
    { $sort: { createdAt: -1 } },
    {
      $lookup: {
        from: "farmerleads",
        localField: "_id",
        foreignField: "publicLinkId",
        as: "_leads"
      }
    },
    {
      $addFields: {
        leadCount: { $size: "$_leads" }
      }
    },
    { $project: { _leads: 0 } }
  ]);

  return res.status(200).json(
    generateResponse("success", "Public farmer links fetched", {
      total: links.length,
      links
    })
  );
});

const clicksTodayOf = (link, today) =>
  link?.clickCountDate === today ? Number(link.clickCountToday || 0) : 0;

const clicksForPeriod = (link, period, today) => {
  if (period === "all") return Number(link.clickCount || 0);
  if (period === "today") return clicksTodayOf(link, today);
  return 0;
};

function buildLiveSummaryPayload({ links, stats, users, usersById, period, range, today }) {
  const byLink = new Map((stats.data?.byLink || []).map((row) => [String(row.publicLinkId), row]));
  const employees = new Map();
  const rows = links.map((link) => {
    const hit = byLink.get(String(link._id)) || {};
    const owners = resolvePublicLinkEmployees(link, usersById, users);
    const row = {
      id: String(link._id),
      name: link.name,
      slug: link.slug,
      isActive: link.isActive !== false,
      clicks: clicksForPeriod(link, period, today),
      totalLeads: Number(hit.totalLeads || 0),
      newFarmers: Number(hit.newFarmers || 0),
      repeatFarmers: Number(hit.repeatFarmers || 0),
      employeeId: owners[0]?.id || "",
      employeeName: owners.map((owner) => owner.name).join(", "),
    };
    for (const owner of owners) {
      let bucket = employees.get(owner.id);
      if (!bucket) {
        bucket = {
          id: owner.id,
          name: owner.name,
          clicks: 0,
          totalLeads: 0,
          newFarmers: 0,
          repeatFarmers: 0,
          links: [],
        };
        employees.set(owner.id, bucket);
      }
      bucket.clicks += row.clicks;
      bucket.totalLeads += row.totalLeads;
      bucket.newFarmers += row.newFarmers;
      bucket.repeatFarmers += row.repeatFarmers;
      bucket.links.push({ id: row.id, name: row.name, slug: row.slug });
    }
    return row;
  });
  const clicks = rows.reduce((sum, row) => sum + row.clicks, 0);
  const employeeRows = [...employees.values()].sort(
    (a, b) => b.newFarmers - a.newFarmers || b.totalLeads - a.totalLeads || b.clicks - a.clicks || a.name.localeCompare(b.name)
  );
  return {
    period,
    startDate: range.startDate,
    endDate: range.endDate,
    date: today,
    newFarmers: Number(stats.data?.newFarmers || 0),
    totalLeads: Number(stats.data?.totalLeads || 0),
    repeatFarmers: Number(stats.data?.repeatFarmers || 0),
    clicks,
    links: rows,
    employees: employeeRows,
  };
}

/** GET /public-links/live-summary?period=today|yesterday|parva|last5|all */
export const getPublicLinkLiveSummary = catchAsync(async (req, res, next) => {
  const period = normalizeLiveSummaryPeriod(req.query.period);
  const range = liveSummaryPeriodRange(period);
  const today = getIstTodayYmd();
  const statsArgs =
    range.startDate && range.endDate
      ? { startDate: range.startDate, endDate: range.endDate }
      : {};

  const [links, stats, allTimeStats, users] = await Promise.all([
    PublicFarmerLink.find()
      .select("name slug isActive clickCount clickCountToday clickCountDate assignedUserIds")
      .sort({ createdAt: -1 })
      .lean(),
    fetchLeadFarmerStats(statsArgs),
    fetchLeadFarmerStats(),
    User.find({ jobTitle: { $in: ["SALES", "PRIMARY", "SECONDARY"] } }).select("name jobTitle role").lean(),
  ]);
  if (stats.error) return next(new AppError(stats.error, stats.statusCode || 400));

  const usersById = new Map(users.map((user) => [String(user._id), user]));
  const assignedIds = [...new Set(links.flatMap((link) => (link.assignedUserIds || []).map(String)))].filter(
    (id) => !usersById.has(id)
  );
  if (assignedIds.length) {
    const extra = await User.find({ _id: { $in: assignedIds } }).select("name jobTitle role").lean();
    for (const user of extra) usersById.set(String(user._id), user);
  }

  const payload = buildLiveSummaryPayload({ links, stats, users, usersById, period, range, today });
  payload.allTime = {
    newFarmers: Number(allTimeStats.data?.newFarmers || 0),
    totalLeads: Number(allTimeStats.data?.totalLeads || 0),
    repeatFarmers: Number(allTimeStats.data?.repeatFarmers || 0),
    clicks: links.reduce((sum, link) => sum + Number(link.clickCount || 0), 0),
  };
  return res.status(200).json(generateResponse("success", "Public link live summary", payload));
});

export const getLeadFarmerStats = catchAsync(async (req, res, next) => {
  const result = await fetchLeadFarmerStats({
    startDate: req.query.startDate,
    endDate: req.query.endDate,
  });
  if (result.error) return next(new AppError(result.error, result.statusCode || 400));
  return res.status(200).json(generateResponse("success", "Lead farmer stats", result.data));
});

export const getPublicFarmerLinkById = catchAsync(async (req, res, next) => {
  const { id } = req.params;

  const link = await PublicFarmerLink.findById(id).lean();
  if (!link) {
    return next(new AppError("Public farmer link not found", 404));
  }

  return res.status(200).json(
    generateResponse("success", "Public farmer link fetched", {
      link
    })
  );
});

export const updatePublicFarmerLink = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const updates = { ...req.body };

  if (updates.slug) {
    updates.slug = normalizeSlug(updates.slug);

    const existing = await PublicFarmerLink.findOne({
      _id: { $ne: id },
      slug: updates.slug
    });
    if (existing) {
      return next(new AppError("Slug already in use. Please choose another.", 400));
    }
  }

  if (Array.isArray(updates.locationRules)) {
    updates.locationRules = await expandLocationRulesVillages(updates.locationRules);
  }

  const dailyTarget = updates.dailyTarget;
  delete updates.dailyTarget;

  const link = await PublicFarmerLink.findByIdAndUpdate(
    id,
    updates,
    { new: true, runValidators: true }
  );

  if (!link) {
    return next(new AppError("Public farmer link not found", 404));
  }

  if (Array.isArray(link.assignedUserIds)) {
    await saveDailyTargets(link.assignedUserIds, dailyTarget);
  }

  return res.status(200).json(
    generateResponse("success", "Public farmer link updated", {
      link
    })
  );
});

export const getPublicLinkConfigBySlug = catchAsync(async (req, res, next) => {
  const { slug } = req.params;
  const normalizedSlug = normalizeSlug(slug);

  const today = getIstTodayYmd();
  const link = await PublicFarmerLink.findOneAndUpdate(
    {
      slug: normalizedSlug,
      isActive: true
    },
    [
      {
        $set: {
          clickCount: { $add: [{ $ifNull: ["$clickCount", 0] }, 1] },
          clickCountDate: today,
          clickCountToday: {
            $cond: [
              { $eq: ["$clickCountDate", today] },
              { $add: [{ $ifNull: ["$clickCountToday", 0] }, 1] },
              1
            ]
          }
        }
      }
    ],
    { new: true }
  ).lean();

  if (!link) {
    return next(new AppError("Public farmer link not found or inactive", 404));
  }

  // Always return full village lists for selected talukas (master location data)
  const locationRules = await expandLocationRulesVillages(link.locationRules || []);

  // Only expose fields required for public form
  const publicData = {
    name: link.name,
    slug: link.slug,
    description: link.description,
    locationRules
  };

  return res.status(200).json(
    generateResponse("success", "Public farmer link config", {
      link: publicData
    })
  );
});

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** GET /public-links/filter-options - Cascading district/taluka/village for leads filter dropdowns */
export const getLeadFilterOptions = catchAsync(async (req, res) => {
  const { district, taluka } = req.query;
  const talukaFilter = district ? { districtName: district } : {};
  const villageFilter = district && taluka ? { districtName: district, talukaName: taluka } : district ? { districtName: district } : taluka ? { talukaName: taluka } : {};

  const [districts, talukas, villages] = await Promise.all([
    FarmerLead.distinct("districtName").then((arr) => arr.filter(Boolean).sort()),
    FarmerLead.distinct("talukaName", talukaFilter).then((arr) => arr.filter(Boolean).sort()),
    FarmerLead.distinct("villageName", villageFilter).then((arr) => arr.filter(Boolean).sort()),
  ]);
  return res.status(200).json(
    generateResponse("success", "Filter options fetched", {
      districts,
      talukas,
      villages,
    })
  );
});

export const getFarmerLeadsForLink = catchAsync(async (req, res, next) => {
  const { id } = req.params;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const skip = (page - 1) * limit;
  const q = (req.query.q || req.query.search || "").toString().trim();

  const link = await PublicFarmerLink.findById(id).lean();
  if (!link) {
    return next(new AppError("Public farmer link not found", 404));
  }

  const leadQuery = { publicLinkId: link._id };
  if (req.query.district) leadQuery.districtName = req.query.district;
  if (req.query.taluka) leadQuery.talukaName = req.query.taluka;
  if (req.query.village) leadQuery.villageName = req.query.village;
  if (req.query.startDate && req.query.endDate) {
    const filter = leadCreatedAtFilter({
      startDate: String(req.query.startDate).slice(0, 10),
      endDate: String(req.query.endDate).slice(0, 10),
    });
    if (filter?.error) return next(new AppError(filter.error, 400));
    if (filter?.createdAt) leadQuery.createdAt = filter.createdAt;
  } else if (String(req.query.today || "") === "1") {
    const filter = leadCreatedAtFilter({
      startDate: getIstTodayYmd(),
      endDate: getIstTodayYmd(),
    });
    if (filter?.createdAt) leadQuery.createdAt = filter.createdAt;
  }
  if (q) {
    const regex = { $regex: escapeRegex(q), $options: "i" };
    leadQuery.$or = [
      { name: regex },
      { mobileNumber: regex },
      { villageName: regex },
      { talukaName: regex },
      { districtName: regex },
      { stateName: regex },
    ];
  }

  const [total, leads] = await Promise.all([
    FarmerLead.countDocuments(leadQuery),
    FarmerLead.find(leadQuery).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  const hasNextPage = page < totalPages;
  const nextPage = hasNextPage ? page + 1 : null;

  return res.status(200).json(
    generateResponse("success", "Farmer leads fetched", {
      total,
      page,
      limit,
      totalPages,
      hasNextPage,
      nextPage,
      leads
    })
  );
});

/** Get all farmer leads across all public links (for admin broadcast list) */
export const getAllFarmerLeads = catchAsync(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const skip = (page - 1) * limit;
  const q = (req.query.q || req.query.search || "").toString().trim();

  const leadQuery = {};
  if (req.query.district) leadQuery.districtName = req.query.district;
  if (req.query.taluka) leadQuery.talukaName = req.query.taluka;
  if (req.query.village) leadQuery.villageName = req.query.village;
  if (q) {
    const regex = { $regex: escapeRegex(q), $options: "i" };
    leadQuery.$or = [
      { name: regex },
      { mobileNumber: regex },
      { villageName: regex },
      { talukaName: regex },
      { districtName: regex },
      { stateName: regex },
    ];
  }

  const [total, leads] = await Promise.all([
    FarmerLead.countDocuments(leadQuery),
    FarmerLead.find(leadQuery).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  const hasNextPage = page < totalPages;
  const nextPage = hasNextPage ? page + 1 : null;

  const linkIds = [...new Set(leads.map((l) => l.publicLinkId?.toString()).filter(Boolean))];
  const links = await PublicFarmerLink.find({ _id: { $in: linkIds } })
    .select("_id name slug")
    .lean();
  const linkMap = Object.fromEntries(links.map((l) => [l._id.toString(), l]));

  const leadsWithLink = leads.map((lead) => ({
    ...lead,
    linkName: linkMap[lead.publicLinkId?.toString()]?.name || "",
    linkSlug: linkMap[lead.publicLinkId?.toString()]?.slug || ""
  }));

  return res.status(200).json(
    generateResponse("success", "All farmer leads fetched", {
      total,
      page,
      limit,
      totalPages,
      hasNextPage,
      nextPage,
      leads: leadsWithLink
    })
  );
});

const isLocationAllowed = (locationRules, payload) => {
  if (!Array.isArray(locationRules) || locationRules.length === 0) return false;

  return locationRules.some((rule) => {
    if (rule.stateCode !== payload.stateCode) return false;

    const hasDistrict =
      Array.isArray(rule.districts) &&
      rule.districts.some((d) => d.districtCode === payload.districtCode);

    const hasTaluka =
      Array.isArray(rule.talukas) &&
      rule.talukas.some((t) => t.talukaCode === payload.talukaCode);

    const hasVillage =
      Array.isArray(rule.villages) &&
      rule.villages.some(
        (v) =>
          v.villageName?.toLowerCase() === payload.villageName.toLowerCase()
      );

    return hasDistrict && hasTaluka && hasVillage;
  });
};

export const createFarmerLead = catchAsync(async (req, res, next) => {
  const {
    slug,
    name,
    mobileNumber,
    stateCode,
    stateName,
    districtCode,
    districtName,
    talukaCode,
    talukaName,
    villageName,
    lat,
    lng,
    accuracy,
    area
  } = req.body;

  if (!slug || !name || !mobileNumber || !stateCode || !districtCode || !talukaCode || !villageName) {
    return next(new AppError("Required fields are missing", 400));
  }

  if (!/^\d{10}$/.test(String(mobileNumber))) {
    return next(new AppError("Mobile number must be 10 digits", 400));
  }

  // Check for duplicate mobile number
  const existingLead = await FarmerLead.findOne({ mobileNumber: String(mobileNumber) }).lean();
  if (existingLead) {
    return next(new AppError("या मोबाईल नंबरवर आधीच शेतकरी नोंदणी झालेली आहे", 400));
  }

  const normalizedSlug = normalizeSlug(slug);

  const link = await PublicFarmerLink.findOne({
    slug: normalizedSlug,
    isActive: true
  }).lean();

  if (!link) {
    return next(new AppError("Public farmer link not found or inactive", 404));
  }

  if (link.maxSubmissions && link.maxSubmissions > 0) {
    const currentCount = await FarmerLead.countDocuments({ publicLinkId: link._id });
    if (currentCount >= link.maxSubmissions) {
      return next(new AppError("This link has reached its submission limit", 400));
    }
  }

  const locationPayload = {
    stateCode,
    districtCode,
    talukaCode,
    villageName
  };

  const allowedRules = await expandLocationRulesVillages(link.locationRules || []);
  if (!isLocationAllowed(allowedRules, locationPayload)) {
    return next(new AppError("Selected location is not allowed for this link", 400));
  }

  const gpsLat = Number(lat);
  const gpsLng = Number(lng);
  const gps = Number.isFinite(gpsLat) && Number.isFinite(gpsLng)
    ? {
        lat: gpsLat,
        lng: gpsLng,
        accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : undefined,
        area: String(area || "").trim().slice(0, 180),
      }
    : undefined;

  const lead = await FarmerLead.create({
    name: name.trim(),
    mobileNumber: String(mobileNumber),
    stateCode,
    stateName,
    districtCode,
    districtName,
    talukaCode,
    talukaName,
    villageName,
    ...(gps ? { gps } : {}),
    publicLinkId: link._id,
    sourceSlug: link.slug
  });

  await upsertFromPublicLink({
    link,
    name: name.trim(),
    mobile: String(mobileNumber),
    place: { stateCode, stateName, districtCode, districtName, talukaCode, talukaName, villageName }
  });

  return res.status(201).json(
    generateResponse("success", "Farmer lead created", {
      leadId: lead._id
    })
  );
});


