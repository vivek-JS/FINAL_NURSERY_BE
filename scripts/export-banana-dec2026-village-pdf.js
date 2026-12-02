/**
 * Banana bookings for December 2026.
 * One village per page: taluka, village, then each booking's name, mobile, and plants.
 * Narrow pages so the PDF stays readable when opened on a phone.
 *
 *   node scripts/export-banana-dec2026-village-pdf.js
 *   node scripts/export-banana-dec2026-village-pdf.js --old 2025
 *   node scripts/export-banana-dec2026-village-pdf.js --stage
 *   node scripts/export-banana-dec2026-village-pdf.js --out /tmp/banana-dec-2026.pdf
 */
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import os from "os";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import PDFDocument from "pdfkit";
import XLSX from "xlsx";
import PlantCms from "../models/plantCms.model.js";
import PlantSlot from "../models/slots.model.js";
import OldSalesData from "../models/oldSalesData.model.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../.env") });

const preferStage = process.argv.includes("--stage");
const uri = preferStage
  ? process.env.MONGO_URL || process.env.STAGE_MONGO_URL || process.env.PROD_MONGO_URL
  : process.env.PROD_MONGO_URL || process.env.MONGO_URL || process.env.STAGE_MONGO_URL;

const STATUS_EXCLUDED = ["CANCELLED", "REJECTED", "TEMPORARY_CANCELLED"];
const EXCLUDED_FARMER_MOBILES = new Set(["9823832132", "7588686452", "7588686453"]);
const BOOKING_SHEET = path.join(__dirname, "../BOOKING DETAILS 2025-26 (8).xlsx");
const BOOKING_SHEET_PASSWORD = process.env.OLD_SALES_XLSX_PASSWORD || "AV1312";

const GREEN = "#14532d";
const GREEN_SOFT = "#ecfdf3";
const INK = "#111827";
const MUTED = "#4b5563";
const PAGE_W = 360;
const PAD = 20;

function argAfter(flag) {
  const i = process.argv.indexOf(flag);
  if (i === -1 || i + 1 >= process.argv.length) return null;
  return process.argv[i + 1];
}

function clean(value) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s;
}

function placeName(value) {
  const s = clean(value);
  return s || "Unknown";
}

function normKey(value) {
  return placeName(value).toLowerCase();
}

function num(value) {
  return Number(value) || 0;
}

function formatCount(value) {
  return num(value).toLocaleString("en-IN");
}

function normalizeMobile(mobile) {
  if (mobile == null || mobile === "") return "";
  const s = String(mobile).replace(/\D/g, "");
  if (!s) return "";
  return s.length >= 10 ? s.slice(-10) : s;
}

function formatMobile(mobile) {
  const d = normalizeMobile(mobile);
  return d || "—";
}

function isDecemberSlot(slot, year) {
  const start = String(slot?.startDay || "");
  if (new RegExp(`-12-${year}$`).test(start)) return true;
  return slot?.month === "December" && start.includes(String(year));
}

function decemberRange(year) {
  return {
    from: new Date(year, 11, 1, 0, 0, 0, 0),
    to: new Date(year, 11, 31, 23, 59, 59, 999),
  };
}

async function decemberSlotIds(plantId, year) {
  const docs = await PlantSlot.find({
    plantId,
    year: { $in: [year, year + 1] },
  })
    .select("subtypeSlots.slots._id subtypeSlots.slots.month subtypeSlots.slots.startDay")
    .lean();

  const ids = [];
  for (const doc of docs) {
    for (const subtype of doc.subtypeSlots || []) {
      for (const slot of subtype.slots || []) {
        if (slot?._id && isDecemberSlot(slot, year)) ids.push(slot._id);
      }
    }
  }
  return ids;
}

async function fetchOrders(plant, slotIds, year) {
  const { from, to } = decemberRange(year);
  const match = {
    plantName: plant._id,
    dealerOrder: { $ne: true },
    orderStatus: { $nin: STATUS_EXCLUDED },
    $or: [{ deliveryDate: { $gte: from, $lte: to } }],
  };
  if (slotIds.length) match.$or.push({ bookingSlot: { $in: slotIds } });

  return mongoose.connection.db
    .collection("orders")
    .aggregate([
      { $match: match },
      {
        $lookup: {
          from: "farmers",
          localField: "farmer",
          foreignField: "_id",
          as: "farmerDoc",
        },
      },
      { $unwind: { path: "$farmerDoc", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          orderId: 1,
          numberOfPlants: 1,
          additionalPlants: 1,
          plantSubtype: 1,
          orderFor: 1,
          farmerName: "$farmerDoc.name",
          farmerMobile: "$farmerDoc.mobileNumber",
          farmerVillage: "$farmerDoc.village",
          farmerTaluka: { $ifNull: ["$farmerDoc.talukaName", "$farmerDoc.taluka"] },
          farmerDistrict: { $ifNull: ["$farmerDoc.districtName", "$farmerDoc.district"] },
        },
      },
    ])
    .toArray();
}

function subtypeName(plant, subtypeId) {
  const id = String(subtypeId || "");
  const hit = (plant.subtypes || []).find((s) => String(s._id) === id);
  return clean(hit?.name) || "Banana";
}

function sheetMobiles(report) {
  const mobiles = new Set();
  for (const village of report.villageRows) {
    for (const order of village.orders) {
      const mobile = normalizeMobile(order.mobile);
      if (mobile) mobiles.add(mobile);
    }
  }
  return mobiles;
}

async function fetchOldSales(year) {
  const { from, to } = decemberRange(year);
  const plantMatch = /banana|keli|केळ/i;
  return OldSalesData.find({
    deliveryDate: { $gte: from, $lte: to },
    $or: [{ plant: plantMatch }, { variety: plantMatch }],
  })
    .select("customerName mobileNo village taluka district plantQty issuePlantQty")
    .lean();
}

function oldSalesAsOrders(rows) {
  return rows.map((row) => ({
    farmerName: row.customerName,
    farmerMobile: row.mobileNo,
    farmerVillage: row.village,
    farmerTaluka: row.taluka,
    farmerDistrict: row.district,
    numberOfPlants: num(row.plantQty) || num(row.issuePlantQty),
    additionalPlants: 0,
    orderFor: {},
  }));
}

function headerLabel(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function mobileList(value) {
  const parts = String(value ?? "").split(/\D+/).filter(Boolean);
  const found = [];
  for (const part of parts) {
    const mobile = part.length >= 10 ? part.slice(-10) : "";
    if (mobile.length === 10 && !found.includes(mobile)) found.push(mobile);
  }
  return found;
}

function isDecember2025(value) {
  let year;
  let month;
  if (typeof value === "number" && Number.isFinite(value)) {
    const utc = new Date(Math.round((value - 25569) * 86400 * 1000));
    year = utc.getUTCFullYear();
    month = utc.getUTCMonth();
  } else if (value instanceof Date && !Number.isNaN(value.getTime())) {
    year = value.getFullYear();
    month = value.getMonth();
  } else {
    return false;
  }
  return year === 2025 && month === 11;
}

function decryptBookingSheet(inputPath) {
  const tempPath = path.join(os.tmpdir(), `banana-booking-sheet-${Date.now()}.xlsx`);
  const pythonScript = `
import io, sys
from pathlib import Path
import msoffcrypto
src, dest, password = sys.argv[1:]
with open(src, "rb") as f:
    office = msoffcrypto.OfficeFile(f)
    office.load_key(password=password)
    out = io.BytesIO()
    office.decrypt(out)
Path(dest).write_bytes(out.getvalue())
`;
  const result = spawnSync("python3", ["-c", pythonScript, inputPath, tempPath, BOOKING_SHEET_PASSWORD], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || "Could not open the booking sheet");
  }
  return tempPath;
}

function loadDec2025SheetOrders() {
  if (!fs.existsSync(BOOKING_SHEET)) {
    throw new Error(`Booking sheet not found: ${BOOKING_SHEET}`);
  }
  const tempPath = decryptBookingSheet(BOOKING_SHEET);
  try {
    const book = XLSX.readFile(tempPath, { cellDates: false });
    const sheet = book.Sheets["BOOKING LIST"];
    if (!sheet) throw new Error("BOOKING LIST sheet is missing");
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
    const header = (matrix[0] || []).map(headerLabel);
    const col = (name) => header.findIndex((label) => label === name);
    const nameCol = col("name");
    const mobileCol = header.findIndex((label) => label.includes("mobile"));
    const villageCol = col("address");
    const talukaCol = col("taluka");
    const districtCol = col("district");
    const cropCol = col("crop");
    const qtyCol = header.findIndex((label) => label.includes("plant qty"));
    const deliveryCol = header.findIndex((label) => label.includes("expected") && label.includes("del"));
    if ([nameCol, mobileCol, villageCol, talukaCol, districtCol, cropCol, qtyCol, deliveryCol].some((n) => n < 0)) {
      throw new Error("Booking sheet columns do not match the expected layout");
    }

    const orders = [];
    for (const row of matrix.slice(1)) {
      if (!row || !/banana|keli|केळ/i.test(String(row[cropCol] || ""))) continue;
      if (!isDecember2025(row[deliveryCol])) continue;
      const mobiles = mobileList(row[mobileCol]);
      const plants = num(row[qtyCol]);
      if (plants <= 0) continue;
      orders.push({
        farmerName: row[nameCol],
        farmerMobile: mobiles[0] || "",
        farmerVillage: row[villageCol],
        farmerTaluka: row[talukaCol],
        farmerDistrict: row[districtCol],
        numberOfPlants: plants,
        additionalPlants: 0,
        orderFor: {},
        allMobiles: mobiles,
      });
    }
    return orders;
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

function buildReport(plant, raw, extraExcluded = new Set()) {
  const villages = new Map();
  let excluded = 0;

  for (const row of raw) {
    const farmerMobile = normalizeMobile(row.farmerMobile);
    const beneficiaryMobile = normalizeMobile(row.orderFor?.mobileNumber);
    const listedMobiles = Array.isArray(row.allMobiles) ? row.allMobiles : [farmerMobile, beneficiaryMobile];
    if (
      listedMobiles.some((mobile) => EXCLUDED_FARMER_MOBILES.has(mobile) || extraExcluded.has(mobile))
    ) {
      excluded += 1;
      continue;
    }

    const of = row.orderFor || {};
    const district = placeName(clean(of.districtName) || clean(of.district) || row.farmerDistrict);
    const taluka = placeName(clean(of.talukaName) || clean(of.taluka) || row.farmerTaluka);
    const village = placeName(clean(of.village) || row.farmerVillage);
    const plants = num(row.numberOfPlants) + num(row.additionalPlants);
    const name = placeName(clean(of.name) || row.farmerName);
    const mobile = beneficiaryMobile || farmerMobile;
    const variety = subtypeName(plant, row.plantSubtype);

    const villageKey = `${normKey(district)}|${normKey(taluka)}|${normKey(village)}`;
    let bucket = villages.get(villageKey);
    if (!bucket) {
      bucket = {
        district,
        taluka,
        village,
        bookings: 0,
        plants: 0,
        farmers: new Map(),
        orders: [],
      };
      villages.set(villageKey, bucket);
    }
    bucket.bookings += 1;
    bucket.plants += plants;

    const farmerKey = `${normKey(name)}|${mobile || "no-mobile"}`;
    let farmer = bucket.farmers.get(farmerKey);
    if (!farmer) {
      farmer = { name: name === "Unknown" ? "—" : name, mobile, bookings: 0, plants: 0, varieties: new Set() };
      bucket.farmers.set(farmerKey, farmer);
    }
    farmer.bookings += 1;
    farmer.plants += plants;
    farmer.varieties.add(variety);
    bucket.orders.push({
      orderId: row.orderId == null || row.orderId === "" ? "—" : String(row.orderId),
      name: farmer.name,
      mobile,
      plants,
      variety,
    });
  }

  const villageRows = [...villages.values()]
    .map((v) => ({
      ...v,
      farmers: [...v.farmers.values()].sort((a, b) => b.plants - a.plants || a.name.localeCompare(b.name)),
      orders: v.orders.sort(
        (a, b) => a.name.localeCompare(b.name) || String(a.orderId).localeCompare(String(b.orderId), undefined, { numeric: true })
      ),
    }))
    .sort(
      (a, b) =>
        b.plants - a.plants ||
        b.bookings - a.bookings ||
        a.district.localeCompare(b.district) ||
        a.village.localeCompare(b.village)
    );

  villageRows.forEach((row, i) => {
    row.rank = i + 1;
  });

  const districts = new Map();
  for (const row of villageRows) {
    const key = normKey(row.district);
    let d = districts.get(key);
    if (!d) {
      d = { district: row.district, villages: 0, bookings: 0, plants: 0, farmers: 0 };
      districts.set(key, d);
    }
    d.villages += 1;
    d.bookings += row.bookings;
    d.plants += row.plants;
    d.farmers += row.farmers.length;
  }
  const districtRows = [...districts.values()].sort(
    (a, b) => b.plants - a.plants || b.bookings - a.bookings || a.district.localeCompare(b.district)
  );
  districtRows.forEach((row, i) => {
    row.rank = i + 1;
  });

  const totals = villageRows.reduce(
    (acc, row) => {
      acc.bookings += row.bookings;
      acc.plants += row.plants;
      acc.farmers += row.farmers.length;
      return acc;
    },
    { bookings: 0, plants: 0, farmers: 0, villages: villageRows.length, districts: districtRows.length }
  );

  return { villageRows, districtRows, totals, excluded };
}

const INNER = PAGE_W - PAD * 2;
const PLANTS_W = 72;
const NAME_W = INNER - 20 - PLANTS_W;

function measure(doc, text, font, size, width) {
  doc.font(font).fontSize(size);
  return doc.heightOfString(String(text ?? ""), { width, lineGap: 0 });
}

function drawVillagePage(doc, village, pageIndex, pageCount, periodLabel = "") {
  const talukaText = periodLabel ? `${periodLabel} · ${village.taluka}` : village.taluka;
  const talukaH = measure(doc, talukaText, "Helvetica", 11, INNER - 36);
  const villageH = measure(doc, village.village, "Helvetica-Bold", 18, INNER);
  const rows = village.orders.map((order) => {
    const nameH = Math.max(14, measure(doc, order.name, "Helvetica-Bold", 12, NAME_W));
    return { order, nameH, h: 8 + nameH + 2 + 13 + 8 };
  });
  const headerH = 16 + talukaH + 1 + villageH + 10;
  const rowsH = rows.reduce((sum, row) => sum + row.h + 6, 0);
  const pageH = headerH + rowsH + 28;

  doc.addPage({
    size: [PAGE_W, pageH],
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });

  doc.rect(0, 0, PAGE_W, 4).fill(GREEN);
  let y = 12;
  doc.fillColor(MUTED).font("Helvetica").fontSize(11).text(talukaText, PAD, y, {
    width: INNER - 36,
    lineGap: 0,
  });
  doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(14).text(String(village.rank), PAD, y - 1, {
    width: INNER,
    align: "right",
    lineBreak: false,
  });
  y += talukaH + 1;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(18).text(village.village, PAD, y, { width: INNER, lineGap: 0 });
  y += villageH + 8;

  for (const row of rows) {
    doc.roundedRect(PAD, y, INNER, row.h, 6).fill(GREEN_SOFT);
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(12).text(row.order.name, PAD + 10, y + 7, {
      width: NAME_W,
      lineGap: 0,
    });
    doc.fillColor(MUTED).font("Helvetica").fontSize(11).text(formatMobile(row.order.mobile), PAD + 10, y + 7 + row.nameH + 1, {
      width: NAME_W,
      lineBreak: false,
    });
    doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(12).text(formatCount(row.order.plants), PAD + 10 + NAME_W, y + 7, {
      width: PLANTS_W,
      align: "right",
      lineBreak: false,
    });
    doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("plants", PAD + 10 + NAME_W, y + 21, {
      width: PLANTS_W,
      align: "right",
      lineBreak: false,
    });
    y += row.h + 6;
  }

  doc.fillColor(MUTED).font("Helvetica").fontSize(9).text(`${pageIndex} / ${pageCount}`, PAD, pageH - 16, {
    width: INNER,
    align: "right",
    lineBreak: false,
  });
}

function buildPdf(outPath, report, periodLabel = "") {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      autoFirstPage: false,
      info: { Title: "Banana bookings December 2026", Author: "Ram Biotech" },
    });
    const stream = fs.createWriteStream(outPath);
    doc.pipe(stream);

    const villages = report.villageRows;
    if (!villages.length) {
      doc.addPage({ size: [PAGE_W, 420], margins: { top: 0, bottom: 0, left: 0, right: 0 } });
      doc.fillColor(MUTED).font("Helvetica").fontSize(16).text("No banana bookings for December 2026.", PAD, 40, {
        width: INNER,
      });
    } else {
      villages.forEach((village, index) => {
        drawVillagePage(doc, village, index + 1, villages.length, periodLabel);
      });
    }

    doc.end();
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

async function main() {
  if (!uri) {
    console.error("No Mongo URI in .env");
    process.exit(1);
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000 });
  let plant = await PlantCms.findOne({ name: /^banana$/i }).lean();
  if (!plant) plant = await PlantCms.findOne({ name: /banana|keli/i }).lean();
  if (!plant) {
    console.error("Banana plant not found");
    await mongoose.disconnect();
    process.exit(1);
  }

  const oldYearArg = argAfter("--old");
  const oldYear = oldYearArg ? parseInt(oldYearArg, 10) : null;
  const outDir = path.join(__dirname, "exports");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outArg = argAfter("--out");

  let raw;
  let report;
  let outPath;
  let periodLabel = "";
  let excludedSheetMobiles = 0;
  const slotIds = oldYear ? [] : await decemberSlotIds(plant._id, 2026);

  if (oldYear) {
    const currentSlots = await decemberSlotIds(plant._id, 2026);
    const currentOrders = await fetchOrders(plant, currentSlots, 2026);
    const currentReport = buildReport(plant, currentOrders);
    const skipMobiles = sheetMobiles(currentReport);
    raw = oldYear === 2025 ? loadDec2025SheetOrders() : oldSalesAsOrders(await fetchOldSales(oldYear));
    report = buildReport(plant, raw, skipMobiles);
    excludedSheetMobiles = raw.filter((row) => {
      const mobiles = Array.isArray(row.allMobiles) ? row.allMobiles : [normalizeMobile(row.farmerMobile)];
      return mobiles.some((mobile) => skipMobiles.has(mobile));
    }).length;
    periodLabel = `Dec ${oldYear}`;
    outPath = outArg
      ? path.isAbsolute(outArg)
        ? outArg
        : path.join(process.cwd(), outArg)
      : path.join(outDir, oldYear === 2025
        ? "banana-dec-2025-old-sheet-village.pdf"
        : `banana-dec-${oldYear}-old-sales-village.pdf`);
  } else {
    raw = await fetchOrders(plant, slotIds, 2026);
    report = buildReport(plant, raw);
    outPath = outArg
      ? path.isAbsolute(outArg)
        ? outArg
        : path.join(process.cwd(), outArg)
      : path.join(outDir, "banana-dec-2026-district-village.pdf");
  }

  await mongoose.disconnect();

  await buildPdf(outPath, report, periodLabel);

  console.log(JSON.stringify({
    file: outPath,
    source: preferStage ? "stage" : "prod",
    slots: slotIds.length,
    ordersRead: raw.length,
    excluded: report.excluded,
    excludedSheetMobiles,
    totals: report.totals,
    topVillages: report.villageRows.slice(0, 15).map((v) => ({
      rank: v.rank,
      district: v.district,
      taluka: v.taluka,
      village: v.village,
      bookings: v.bookings,
      plants: v.plants,
      orders: v.orders.map((order) => ({
        orderId: order.orderId,
        name: order.name,
        mobile: formatMobile(order.mobile),
        plants: order.plants,
      })),
    })),
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
