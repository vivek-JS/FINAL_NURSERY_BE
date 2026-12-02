/**
 * One-time fill of villages.latitude / villages.longitude from farmer village+taluka+district.
 * Google Geocoding is not usable (billing disabled on the Maps key), so places are resolved
 * from OpenStreetMap and only saved when the taluka and a village-name token agree.
 * Ambiguous or unmatched villages are stored with null coordinates.
 *
 * Usage: node scripts/storeVillageCoordinates.mjs [--limit N]
 */
import "dotenv/config";
import mongoose from "mongoose";

const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(process.argv[limitArg + 1]) : 0;

const TALUKA_ALIAS = {
  chopada: "chopda",
  shahade: "shahada",
  sindkhede: "sindkheda",
  shindkheda: "sindkheda",
  talode: "taloda",
  soegaon: "soygaon",
  bodvad: "bodwad",
  jalmner: "jamner",
  ravel: "raver",
  erondol: "erandol",
  amlner: "amalner",
  nashiraba: "jalgaon",
};
const DISTRICT_ALIAS = {
  aurangabad: "chhatrapati sambhajinagar",
  "ch sambhaji nagar": "chhatrapati sambhajinagar",
  "ch sambhajinagar": "chhatrapati sambhajinagar",
  buldana: "buldhana",
  ahmadnagar: "ahilyanagar",
  ahmednagar: "ahilyanagar",
  buldhna: "buldhana",
  yavtmal: "yavatmal",
  burhampur: "burhanpur",
  "y s r": "y s r",
  ysr: "y s r",
};
const SKIP = new Set(["to be updated", "office", "na", "n a", "nil", "none", "unknown", "test", "dummy", "-", "."]);
const DROP_WORDS = new Set(["bk", "kd", "kh", "bu", "budruk", "khurd", "pr", "part", "the"]);

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
function canonTaluka(value) {
  const n = norm(value);
  return TALUKA_ALIAS[n] || n;
}
function canonDistrict(value) {
  const n = norm(value).replace(/\bdistrict\b/g, " ").replace(/\s+/g, " ").trim();
  return DISTRICT_ALIAS[n] || n;
}
function stateFor(district, taluka) {
  const blob = `${district} ${taluka}`.toLowerCase();
  if (blob.includes("m.p") || blob.includes("madhya") || norm(district) === "burhanpur") return "Madhya Pradesh";
  return "Maharashtra";
}
function villageTokens(village) {
  return norm(village)
    .split(" ")
    .filter((w) => w.length >= 3 && !DROP_WORDS.has(w));
}
function foldVW(value) {
  return norm(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/v/g, "w");
}
function tokenIn(token, text) {
  const hay = foldVW(text);
  const needle = foldVW(token);
  return hay.includes(needle);
}
function hitAgrees(hit, pair) {
  const taluka = canonTaluka(hit.admin3 || "");
  const district = canonDistrict(hit.admin2 || "");
  const wantTaluka = canonTaluka(pair.taluka);
  const wantDistrict = canonDistrict(pair.district);
  const talukaOk = taluka && (taluka === wantTaluka || taluka.includes(wantTaluka) || wantTaluka.includes(taluka));
  const districtOk = !wantDistrict || district === wantDistrict || district.includes(wantDistrict) || wantDistrict.includes(district);
  const tokens = villageTokens(pair.village);
  const blob = `${hit.name || ""} ${hit.admin4 || ""}`;
  const nameOk = tokens.length > 0 && tokens.every((token) => tokenIn(token, blob));
  const state = foldVW(hit.admin1 || "");
  const wantState = foldVW(pair.stateName).split(" ")[0];
  const stateOk = !state || !wantState || state.includes(wantState) || wantState.includes(state.split(" ")[0]);
  return talukaOk && districtOk && nameOk && stateOk;
}

const searchCache = new Map();
async function searchName(name) {
  const key = foldVW(name);
  if (!key) return [];
  if (searchCache.has(key)) return searchCache.get(key);
  const pending = (async () => {
    const url = "https://geocoding-api.open-meteo.com/v1/search?" + new URLSearchParams({
      name,
      count: "10",
      language: "en",
      format: "json",
      countryCode: "IN",
    });
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (res.status === 429) {
      const error = new Error("rate limited");
      error.rateLimited = true;
      throw error;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data.results || [];
  })();
  searchCache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    searchCache.delete(key);
    throw error;
  }
}

function kmApart(a, b) {
  const dLat = (a.latitude - b.latitude) * 111;
  const dLng = (a.longitude - b.longitude) * 111 * Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

async function geocode(pair) {
  const names = [pair.village.trim()];
  const short = villageTokens(pair.village).join(" ");
  if (short && foldVW(short) !== foldVW(pair.village)) names.push(short);
  const rows = [];
  for (const name of names) {
    rows.push(...(await searchName(name)));
    if (rows.some((hit) => hitAgrees(hit, pair))) break;
  }
  const good = [];
  const seen = new Set();
  for (const hit of rows) {
    if (!hitAgrees(hit, pair)) continue;
    const id = `${Number(hit.latitude).toFixed(4)},${Number(hit.longitude).toFixed(4)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    good.push(hit);
  }
  if (!good.length) {
    return { geoStatus: "not_found", geoNote: rows.length ? "No result in this taluka" : "No place found", latitude: null, longitude: null, formattedAddress: "", geoSource: "" };
  }
  const first = good[0];
  const far = good.slice(1).some((hit) => kmApart(first, hit) > 8);
  if (far) {
    return { geoStatus: "ambiguous", geoNote: "More than one match in this taluka, more than 8 km apart", latitude: null, longitude: null, formattedAddress: first.name || "", geoSource: "" };
  }
  return {
    geoStatus: "ok",
    geoNote: "",
    latitude: Number(first.latitude),
    longitude: Number(first.longitude),
    formattedAddress: [first.name, first.admin3, first.admin2, first.admin1].filter(Boolean).join(", "),
    geoSource: "open-meteo",
  };
}

await mongoose.connect(process.env.PROD_MONGO_URL);
const db = mongoose.connection.db;
const farmers = db.collection("farmers");
const villages = db.collection("villages");
await villages.createIndex({ village: 1, taluka: 1, district: 1 }, { unique: true });

const pairs = await farmers.aggregate([
  { $match: { village: { $type: "string", $nin: ["", null] } } },
  {
    $group: {
      _id: {
        v: { $toLower: { $trim: { input: "$village" } } },
        t: { $toLower: { $trim: { input: { $ifNull: ["$talukaName", ""] } } } },
        d: { $toLower: { $trim: { input: { $ifNull: ["$districtName", ""] } } } },
      },
      village: { $first: "$village" },
      taluka: { $first: "$talukaName" },
      district: { $first: "$districtName" },
      farmers: { $sum: 1 },
    },
  },
  { $sort: { village: 1, taluka: 1 } },
]).toArray();

const selected = LIMIT > 0 ? pairs.slice(0, LIMIT) : pairs;
const already = LIMIT
  ? []
  : await villages.find({ geoStatus: "ok", latitude: { $type: "number" } }, { projection: { village: 1, taluka: 1, district: 1 } }).toArray();
const done = new Set(already.map((row) => `${row.village}|${row.taluka}|${row.district}`));
console.log(`pairs ${pairs.length} processing ${selected.length} already saved ${done.size}`);

let ok = done.size;
let ambiguous = 0;
let notFound = 0;
let skipped = 0;
let finished = 0;
const ambiguousRows = [];
const notFoundRows = [];

async function settle(pair) {
  pair.stateName = stateFor(pair.district, pair.taluka);
  const key = { village: pair.village, taluka: pair.taluka, district: pair.district };
  if (done.has(`${key.village}|${key.taluka}|${key.district}`)) return;
  let result;
  const badPlace = SKIP.has(norm(pair.village)) || SKIP.has(norm(pair.taluka)) || SKIP.has(norm(pair.district)) || norm(pair.taluka) === "0" || norm(pair.district) === "0";
  if (badPlace || villageTokens(pair.village).length === 0) {
    result = { geoStatus: "skipped", geoNote: "Placeholder or too short to place", latitude: null, longitude: null, formattedAddress: "", geoSource: "" };
  } else {
    try {
      result = await geocode(pair);
    } catch (error) {
      result = { geoStatus: "not_found", geoNote: error.message, latitude: null, longitude: null, formattedAddress: "", geoSource: "" };
    }
  }
  await villages.updateOne(
    key,
    {
      $set: {
        ...key,
        stateName: pair.stateName,
        farmerCount: pair.farmers,
        latitude: result.latitude,
        longitude: result.longitude,
        geoStatus: result.geoStatus,
        geoNote: result.geoNote || "",
        formattedAddress: result.formattedAddress || "",
        geoSource: result.geoSource || "",
      },
    },
    { upsert: true }
  );
  if (result.geoStatus === "ok") {
    ok += 1;
    await farmers.updateMany(
      { village: pair.village, talukaName: pair.taluka, districtName: pair.district },
      { $set: { latitude: result.latitude, longitude: result.longitude } }
    );
  } else if (result.geoStatus === "ambiguous") {
    ambiguous += 1;
    ambiguousRows.push(`${pair.village} — ${pair.taluka} / ${pair.district} (${pair.farmers}) ${result.geoNote}`);
  } else if (result.geoStatus === "skipped") {
    skipped += 1;
  } else {
    notFound += 1;
    notFoundRows.push(`${pair.village} — ${pair.taluka} / ${pair.district} (${pair.farmers})`);
  }
  finished += 1;
  if (finished % 100 === 0 || finished === selected.length - done.size) {
    console.log(`progress ${finished} new ok=${ok} ambiguous=${ambiguous} not_found=${notFound} skipped=${skipped}`);
  }
}

const queue = selected.filter((pair) => !done.has(`${pair.village}|${pair.taluka}|${pair.district}`));
let cursor = 0;
const workers = Array.from({ length: Math.min(20, queue.length) }, async () => {
  while (cursor < queue.length) {
    const pair = queue[cursor];
    cursor += 1;
    await settle(pair);
  }
});
await Promise.all(workers);

console.log("DONE", JSON.stringify({ ok, ambiguous, notFound, skipped }));
console.log("AMBIGUOUS");
for (const line of ambiguousRows) console.log(line);
console.log("NOT_FOUND");
for (const line of notFoundRows) console.log(line);
await mongoose.disconnect();
