import WhatsAppFarmerVisit from "../models/whatsappFarmerVisit.model.js";
import { isCountableFarmerVisit } from "./farmerVisitWhatsappParser.service.js";

export function todayIstYmd(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function placeLine(villageName, talukaName) {
  const village = String(villageName || "").trim() || "—";
  const taluka = String(talukaName || "").trim();
  if (taluka) return `${village}, ( ${taluka})`;
  return village;
}

function peopleLine(visits) {
  const parts = [];
  for (const v of visits) {
    const farmer = String(v.farmerName || "").trim();
    const dealer = String(v.dealerName || "").trim();
    if (farmer) parts.push(farmer);
    if (dealer) parts.push(`Dealer ${dealer}`);
  }
  return parts.join(" & ");
}

/**
 * Group today's visits by village(+taluka) for the Padsthal-style digest.
 */
export function formatTodayFarmerVisitSummary(visits = []) {
  if (!visits.length) {
    return {
      text: "Today Farmer visit at\n(no visits yet)",
      uniqueFarmers: 0,
      visitCount: 0,
      byPlace: [],
    };
  }

  const byPlace = new Map();
  for (const v of visits) {
    const key = `${normalize(v.villageName)}|${normalize(v.talukaName)}`;
    if (!byPlace.has(key)) {
      byPlace.set(key, {
        villageName: v.villageName || "",
        talukaName: v.talukaName || "",
        visits: [],
      });
    }
    byPlace.get(key).visits.push(v);
  }

  const blocks = ["Today Farmer visit at"];
  const places = [...byPlace.values()];
  for (const place of places) {
    blocks.push(placeLine(place.villageName, place.talukaName));
    blocks.push(peopleLine(place.visits));
    if (places.length > 1) blocks.push("");
  }

  const uniqueFarmers = new Set(
    visits.map((v) => `${normalize(v.farmerName)}|${normalize(v.villageName)}`)
  ).size;

  const text = blocks.filter((line, i, arr) => !(line === "" && i === arr.length - 1)).join("\n");
  return {
    text,
    uniqueFarmers,
    visitCount: visits.length,
    byPlace: places.map((p) => ({
      villageName: p.villageName,
      talukaName: p.talukaName,
      farmers: p.visits.map((v) => v.farmerName),
      count: p.visits.length,
    })),
  };
}

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export async function getTodayFarmerVisits({
  visitDate = todayIstYmd(),
  employeePhone10 = "",
  employeeUserId = null,
} = {}) {
  const query = { visitDate };
  if (employeePhone10) {
    query.employeePhone10 = String(employeePhone10).replace(/\D/g, "").slice(-10);
  }
  if (employeeUserId) query.employeeUserId = employeeUserId;

  const visits = await WhatsAppFarmerVisit.find(query).sort({ createdAt: 1 }).lean();
  const summary = formatTodayFarmerVisitSummary(visits);
  return { visitDate, visits, ...summary };
}

/** Short label for tiles: "Gajanan P (Gajanan Patil)" → "Gajanan". */
export function shortEmployeeName(name, phone10 = "") {
  const raw = String(name || "").trim();
  if (raw) {
    const paren = raw.match(/\(([^)]+)\)/);
    if (paren?.[1]) {
      const first = paren[1].trim().split(/\s+/)[0];
      if (first) return first;
    }
    return raw.split(/\s+/)[0] || raw;
  }
  return phone10 ? `…${String(phone10).slice(-4)}` : "Unknown";
}

/**
 * Dashboard board: employees sorted by unique farmer visits today.
 * [{ name: "Gajanan", phone10, uniqueFarmers: 10, visitCount, visits }]
 */
export function buildFarmerVisitBoard(visits = []) {
  // Dashboard counts only real field meets (photo / short name / “… भेट”), not group chat.
  const countable = (visits || []).filter((visit) => isCountableFarmerVisit(visit));
  const byEmp = new Map();
  for (const visit of countable) {
    const phone10 = String(visit.employeePhone10 || "").replace(/\D/g, "").slice(-10);
    const key = phone10 || String(visit.employeeUserId || visit.employeeName || "unknown");
    if (!byEmp.has(key)) {
      byEmp.set(key, {
        key,
        phone10,
        employeeUserId: visit.employeeUserId ? String(visit.employeeUserId) : "",
        name: shortEmployeeName(visit.employeeName, phone10),
        fullName: visit.employeeName || "",
        visits: [],
        farmerKeys: new Set(),
      });
    }
    const bucket = byEmp.get(key);
    bucket.visits.push(visit);
    bucket.farmerKeys.add(`${normalize(visit.farmerName)}|${normalize(visit.villageName)}`);
  }

  const employees = [...byEmp.values()]
    .map((row) => ({
      key: row.key,
      phone10: row.phone10,
      employeeUserId: row.employeeUserId,
      name: row.name,
      fullName: row.fullName,
      uniqueFarmers: row.farmerKeys.size,
      visitCount: row.visits.length,
      visits: row.visits.map((v) => ({
        id: String(v._id || ""),
        farmerName: v.farmerName || "",
        villageName: v.villageName || "",
        talukaName: v.talukaName || "",
        dealerName: v.dealerName || "",
        hasPhoto: Boolean(v.hasPhoto),
        caption: v.caption || "",
        createdAt: v.createdAt || null,
      })),
    }))
    .sort((a, b) => b.uniqueFarmers - a.uniqueFarmers || a.name.localeCompare(b.name));

  const uniqueFarmers = new Set(
    countable.map((v) => `${normalize(v.farmerName)}|${normalize(v.villageName)}`)
  ).size;

  return {
    uniqueFarmers,
    visitCount: countable.length,
    employeeCount: employees.length,
    employees,
  };
}

export async function getFarmerVisitBoard({ visitDate = todayIstYmd() } = {}) {
  const visits = await WhatsAppFarmerVisit.find({ visitDate }).sort({ createdAt: 1 }).lean();
  return { visitDate, ...buildFarmerVisitBoard(visits) };
}
