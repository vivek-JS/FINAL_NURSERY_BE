/**
 * Resolve + apply WhatsApp hardening LOAD / RETURN against Dispatch.transportId.
 */
import mongoose from "mongoose";
import moment from "moment";
import PlantCms from "../../models/plantCms.model.js";
import Order from "../../models/order.model.js";
import SowingEntry from "../../models/sowingEntry.model.js";
import WhatsAppHardeningLoadPending from "../../models/whatsappHardeningLoadPending.model.js";
import {
  datesMatchLoose,
  formatLoadedVehicleReply,
  formatPartialVehicleStatusReply,
  formatReducePlantList,
  formatVarietyCratesReply,
  withPhotoSaved,
  isBananaPlantName,
  isBareBatchPrefix,
  isCupSowingName,
  parseLooseSowingDate,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "./parser.js";
import { batchNumbersMatch } from "../lagwadWhatsappSlipParser.service.js";
import {
  SLIP_DIVIDER,
  formatCavitySowingList,
  formatGhSowingTitle,
  formatSowingChangeLine,
  formatStockSowingLine,
  slipChoiceFooter,
  SOWING_PICK_HEADING,
} from "./slipText.js";
import Dispatch from "../../models/dispatch.model.js";
import DispatchBatch from "../../models/dispatchBatch.model.js";
import { cratePiecesForSlip, trayMapForCrateRows } from "../instantPickupDispatch.service.js";
import {
  consumeNegativePlantGap,
  consumePositivePlantGap,
  openPlantGap,
} from "./plantGap.js";
import PlantOutward from "../../models/plantOutward.model.js";
import {
  computeSecondaryDispatchEligibility,
  executeSecondaryVehicleLoad,
  findDispatchActiveByIdOrTransport,
  isVehicleLoadCompleteByRows,
  pollyhouseMatchesFilter,
  sumPlantsLoadedOnDispatch,
  takePlantsFromOrdersFifo,
} from "../secondaryVehicleLoad.service.js";
import {
  executeSowBatchVehicleLoad,
  listSowBatchOptionsForDispatch,
} from "../sowDispatchBatches.service.js";
import { collectLoadedOutwardLinesForDispatch } from "../secondaryVehicleUnload.service.js";
import { writeStockLog } from "../whatsappStockLog.service.js";
import { executeSecondaryVehicleUnload } from "../secondaryVehicleUnload.service.js";
import { returnPlantsFromVehicle } from "../secondaryVehicleReturn.service.js";
import { closeSowingStock } from "../../modules/sowingEntries/closeSowingStock.service.js";
import { alertAdmins } from "../whatsappAlertService.js";
import { appendVehicleLoadPhotos } from "../vehicleLoadPhotos.service.js";
import {
  linkedSowingsByVarietyForDispatch,
  scheduleAdminLoadWhatsApp,
} from "../../utility/adminLoadWhatsApp.js";

const PLANT_ALIASES = [
  { key: "watermelon", words: ["watermelon", "wm", "tarbuj", "tarbooj", "tarbuja", "टरबूज", "टरबुज", "तरबूज", "तर्बूज", "कलिंगड"] },
  { key: "papaya", words: ["papaya", "papay", "papita", "पपई", "पपीता", "पपैया"] },
  { key: "muskmelon", words: ["muskmelon", "kharbuja", "खरबूज"] },
  { key: "banana", words: ["banana", "banan", "keli", "kela", "केळी", "केळ", "केली", "केला"] },
];

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "");
}

function plantKey(name) {
  const n = norm(name);
  for (const row of PLANT_ALIASES) {
    if (row.words.some((w) => n.includes(norm(w)) || norm(w).includes(n))) return row.key;
  }
  return n;
}

const SOWING_LIST_MIN_DAYS = {
  watermelon: 15,
  papaya: 30,
  muskmelon: 10,
};

function sowingDateUtcDay(value) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dmy = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  let year = 0;
  let month = 0;
  let day = 0;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
    if (year < 100) year += 2000;
  } else {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Date.UTC(year, month - 1, day);
}

function istTodayUtcDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [year, month, day] = parts.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

/** Whole days since the sowing date, in India. 4/12 on 11/12 is 7. */
export function sowingDaysComplete(sowingDate, now = new Date()) {
  const sow = sowingDateUtcDay(sowingDate);
  if (sow == null) return null;
  return Math.round((istTodayUtcDay(now) - sow) / 86400000);
}

/** Sowing list hides a sowing until these days are complete. Other crops stay open. */
export function sowingReadyForList(plantName, sowingDate, now = new Date()) {
  const minDays = SOWING_LIST_MIN_DAYS[plantKey(plantName)] || 0;
  if (minDays < 1) return true;
  const days = sowingDaysComplete(sowingDate, now);
  if (days == null) return true;
  return days >= minDays;
}

function isOldSowingName(batch) {
  const name = String(batch?.sowingName || "");
  return Boolean(batch?.oldBatch) || /\bold\b|old\/|june|जुन|जुने/i.test(name);
}

/** Mini Jumbo, Regular RB, Pingat, Old — a name, not a calendar sowing. */
function isNamedStockSowing(batch) {
  const name = String(batch?.sowingName || "").trim();
  if (!name || /^fresh\b/i.test(name)) return false;
  return true;
}

/** Dated Fresh rows wait for the crop days. Named rows, GH, and rows with no date stay. */
export function sowingShownOnList(plantName, batch, now = new Date()) {
  if (isOldSowingName(batch) || isNamedStockSowing(batch) || isGhSowingBatch(batch)) return true;
  return sowingReadyForList(plantName, batch?.sowingDate || "", now);
}

/**
 * Day rule first. If that hides every sowing, keep the stock so the vehicle
 * can still be filled. 4/12 stays off while an older papaya sowing is on the list.
 */
export function pickSowingsForList(plantName, batches, now = new Date()) {
  const open = [];
  const ready = [];
  for (const batch of batches || []) {
    const available = Number(batch?.availablePlants ?? batch?.freePlants) || 0;
    if (available === 0) continue;
    open.push(batch);
    if (sowingShownOnList(plantName, batch, now)) ready.push(batch);
  }
  return ready.length ? ready : open;
}

/** Old is 1, then the sowing date ascending. A missing date goes last. */
export function compareSowingList(a, b) {
  const oldA = isOldSowingName(a) ? 0 : 1;
  const oldB = isOldSowingName(b) ? 0 : 1;
  if (oldA !== oldB) return oldA - oldB;
  const dayA = sowingDateUtcDay(a?.sowingDate || "") ?? Number.MAX_SAFE_INTEGER;
  const dayB = sowingDateUtcDay(b?.sowingDate || "") ?? Number.MAX_SAFE_INTEGER;
  return dayA - dayB;
}

function namesLooseMatch(a, b) {
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  return plantKey(a) === plantKey(b) && plantKey(a) !== "";
}

const VARIETY_ALIASES = [
  ["प्रचंड", "prachand", "prachandh", "prchand"],
  ["पांडुरंग", "pandurang", "panduranga"],
  ["हनी", "honey"],
  ["रेड लेडी", "red lady", "redlady", "786"],
  ["सिंबा", "simba"],
  ["किरण", "kiran"],
  ["शुगर क्वीन", "सुगर क्वीन", "sugar queen", "sugarqueen"],
  ["मधुबाला", "madhubala"],
  ["तायवान", "तैवान", "ताईवान", "taiwan"],
  ["ब्लॅक मॅजिक", "black magic", "blackmagic"],
  ["अनमोल", "anmol"],
  ["जी9", "g9", "जी 9", "g 9", "grand naine"],
  ["रेग्युलर rb", "regular rb", "रेग्युलर आरबी"],
  ["मिनी जम्बो", "mini jumbo", "minijumbo", "mj"],
  ["maxx", "max", "मैक्स"],
  ["rb15", "rb 15", "१५", "15"],
];

/** Exact tokens only — do not put short "15"/"gh" here (would steal RB15). */
const PANDURANG_GH15_KEYS = new Set(["gh15", "15no", "gh15no"]);

function isPandurangFamily(s) {
  const n = norm(s);
  if (!n) return false;
  if (n.includes("pandurang") || n.includes("पांडुरंग") || n.includes("panduranga")) return true;
  if (PANDURANG_GH15_KEYS.has(n)) return true;
  // RB15 / 15 नंबर is the same papaya as Pandurang. Bare "15" stays unmatched.
  return /^(?:rb)?15(?:नंबर|नम्बर|नं|number|no)?$/.test(n) && n !== "15";
}

function isTaiwanFamily(s) {
  const n = norm(s);
  if (!n) return false;
  if (n.includes("taiwan") || n.includes("तायवान") || n.includes("तैवान") || n.includes("ताईवान")) return true;
  return n === "ghtaiwan" || n === "ghtw";
}

function varietyAliasKey(s) {
  const n = norm(s);
  for (const group of VARIETY_ALIASES) {
    if (group.some((g) => n.includes(norm(g)) || norm(g).includes(n))) return group[0];
  }
  return n;
}

function varietyLooseMatch(a, b) {
  const na = norm(a);
  const nb = norm(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  // Same crop, different catalog name: Pandurang ↔ GH15, Taiwan ↔ GH Taiwan.
  if (isPandurangFamily(a) && isPandurangFamily(b)) return true;
  if (isTaiwanFamily(a) && isTaiwanFamily(b)) return true;
  if (varietyAliasKey(a) === varietyAliasKey(b) && varietyAliasKey(a)) return true;
  // RB15 vs 15 / rb 15 / मिनीजम्बो rb15
  const da = na.replace(/\D/g, "");
  const db = nb.replace(/\D/g, "");
  if (da && db && da === db && (na.includes("rb") || nb.includes("rb") || na.includes("नबर") || nb.includes("नबर"))) {
    return true;
  }
  return false;
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function cleanAck(s) {
  return String(s || "")
    .replace(/\s+/g, " ")
    .replace(/\s+—\s+—/g, " —")
    .trim();
}

function labelSowing(batch) {
  const name = String(batch.sowingName || "").trim();
  const date = String(batch.sowingDate || batch.outDate || batch.plantReadyDate || "").trim();
  const isOld = batch.oldBatch || /^old|june|जुन/i.test(name);
  const isFresh = /^fresh\b/i.test(name);
  if (isFresh) return `Fresh${date ? ` ${date}` : ""}`;
  if (isCupSowingName(name)) return `Cup${date ? ` ${date}` : ""}`;
  if (isOld || name) return `${name || "Old"}${date ? ` ${date}` : ""}`.trim();
  return date || batch.requestNumber || batch.batchId || "sowing";
}

function plantRowsFromDoc(dispatchDoc, plantsById, orderCodeById) {
  const rows = dispatchDoc?.plantsDetails || [];
  const orderDetails = dispatchDoc?.orderDispatchDetails || [];
  return rows.map((p, plantRowIndex) => {
    const cms = plantsById.get(String(p.plantId || ""));
    const st = (cms?.subtypes || []).find((x) => String(x._id) === String(p.subTypeId));
    const linkedOrder =
      orderDetails.find((o) => String(o.plantRowIndex) === String(plantRowIndex)) ||
      orderDetails[plantRowIndex] ||
      null;
    const orderObjectId = linkedOrder?.orderId ? String(linkedOrder.orderId) : "";
    return {
      plantRowIndex,
      plantId: p.plantId,
      subTypeId: p.subTypeId,
      plantName: cms?.name || p.name || "",
      subtypeName: st?.name || "",
      name: [cms?.name, st?.name].filter(Boolean).join(" / "),
      quantity: Number(p.quantity ?? p.totalPlants ?? 0) || 0,
      sowingAllowed: Boolean(cms?.sowingAllowed),
      orderObjectId,
      orderId: orderObjectId,
      publicOrderCode: orderCodeById.get(orderObjectId) || "",
    };
  });
}

/** One plant lookup and one order lookup for every vehicle in a scan. */
async function plantRowsForDispatches(dispatchDocs) {
  const docs = dispatchDocs || [];
  const plantIds = new Set();
  const orderIds = new Set();
  for (const doc of docs) {
    for (const row of doc?.plantsDetails || []) {
      const id = String(row?.plantId || "");
      if (mongoose.isValidObjectId(id)) plantIds.add(id);
    }
    for (const detail of doc?.orderDispatchDetails || []) {
      const id = String(detail?.orderId || "");
      if (mongoose.isValidObjectId(id)) orderIds.add(id);
    }
  }
  const [plants, orders] = await Promise.all([
    plantIds.size
      ? PlantCms.find({ _id: { $in: [...plantIds] } })
          .select("name sowingAllowed subtypes._id subtypes.name")
          .lean()
      : [],
    orderIds.size
      ? Order.find({ _id: { $in: [...orderIds] } }).select("orderId").lean()
      : [],
  ]);
  const plantsById = new Map(plants.map((plant) => [String(plant._id), plant]));
  const orderCodeById = new Map(orders.map((order) => [String(order._id), order.orderId]));
  const byDispatch = new Map();
  for (const doc of docs) {
    byDispatch.set(String(doc?._id || ""), plantRowsFromDoc(doc, plantsById, orderCodeById));
  }
  return byDispatch;
}

async function plantRowsForDispatch(dispatchDoc) {
  const rows = await plantRowsForDispatches([dispatchDoc]);
  return rows.get(String(dispatchDoc?._id || "")) || [];
}

function slipChoicesFromRows(dispatchDoc, rows, sowingsByKey, loadedByRow) {
  return (rows || [])
    .map((row) => {
      const idKey = `${String(row.plantId || "").trim()}\0${String(row.subTypeId || "").trim()}`;
      const linked = sowingsByKey?.get?.(idKey) || [];
      const token = String(linked[0]?.label || "").match(/\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?/);
      const dateIso = token ? parseLooseSowingDate(token[0]) : "";
      const need = plantsOnDetail(dispatchDoc, row);
      const loaded = Number(loadedByRow?.get?.(row.plantRowIndex) || 0);
      return {
        plant: row.plantName || "",
        variety: row.subtypeName || "",
        qty: Math.max(0, need - loaded),
        dateIso,
      };
    })
    .filter((row) => row.qty > 0);
}

function appendSlipFooter(reply, { canEmpty = false } = {}) {
  return [reply, slipChoiceFooter({ canEmpty })].filter(Boolean).join("\n\n");
}

function rowCavityName(dispatchDoc, row) {
  const detail = (dispatchDoc?.plantsDetails || [])[row?.plantRowIndex];
  const pieces = piecesFromCrates(detail?.crates);
  return String(pieces.find((piece) => piece.cavityName)?.cavityName || "").trim();
}

/** Remaining plants on the single open banana row. More than one banana stays off this line. */
function singleBananaRemaining(dispatchDoc, plantRows, loadedByRow) {
  const open = [];
  for (const row of plantRows || []) {
    const banana =
      isBananaPlantName(row.plantName) ||
      isBananaPlantName(row.name) ||
      isBananaPlantName(row.subtypeName);
    if (!banana) continue;
    const need = plantsOnDetail(dispatchDoc, row);
    const loaded = Number(loadedByRow?.get?.(row.plantRowIndex) || 0);
    const left = need - loaded;
    if (need > 0 && left > Math.floor(need * 0.02)) open.push(left);
  }
  return open.length === 1 ? open[0] : 0;
}

/**
 * "D 1215" reply: empty = full crate slip; partial = loaded + remaining; full = loaded menu.
 */
export async function replyDispatchVarietyCrates(transportId) {
  const id = String(transportId || "").trim();
  const dispatchDoc = await findDispatchActiveByIdOrTransport(id);
  if (!dispatchDoc) {
    return { reply: `❌ Transport not found: ${id}`, dispatchId: "", transportId: id };
  }

  const details = Array.isArray(dispatchDoc.plantsDetails) ? dispatchDoc.plantsDetails : [];
  const plantIds = [...new Set(details.map((r) => String(r.plantId || "")).filter(Boolean))];
  const plants = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } })
        .select("name sowingAllowed freePlantsPerCrate subtypes._id subtypes.name")
        .lean()
    : [];
  const byId = new Map(plants.map((p) => [String(p._id), p]));
  const [plantRows, loadedSums, slip] = await Promise.all([
    plantRowsForDispatch(dispatchDoc),
    sumPlantsLoadedOnDispatch(dispatchDoc._id),
    loadedVehicleSlip(String(dispatchDoc.transportId || id), "menu"),
  ]);
  const openSowingRows = plantRows.filter((row) => {
    if (!row.sowingAllowed) return false;
    const need = plantsOnDetail(dispatchDoc, row);
    const loaded = Number(loadedSums.byRow?.get(row.plantRowIndex) || 0);
    return need > 0 && need - loaded > Math.floor(need * 0.02);
  });

  // वाढवा / कमी करा is a separate order-edit WhatsApp alert — never append to the D slip.
  if (slip.fullyLoaded) {
    return {
      reply: slip.reply,
      dispatchId: String(dispatchDoc._id),
      transportId: String(dispatchDoc.transportId || id),
      transportStatus: String(dispatchDoc.transportStatus || ""),
      vehicleName: String(dispatchDoc.vehicleName || ""),
      sowingAllowed: false,
      loadState: "full",
      lines: slip.lines,
      loaded: true,
      fullyLoaded: true,
      gapMenu: false,
    };
  }

  if (slip.loaded) {
    const sowingsByKey = await linkedSowingsByVarietyForDispatch(dispatchDoc).catch(() => new Map());
    const slipChoices = slipChoicesFromRows(dispatchDoc, openSowingRows, sowingsByKey, loadedSums.byRow);
    return {
      reply: appendSlipFooter(slip.reply, { canEmpty: true }),
      dispatchId: String(dispatchDoc._id),
      transportId: String(dispatchDoc.transportId || id),
      transportStatus: String(dispatchDoc.transportStatus || ""),
      vehicleName: String(dispatchDoc.vehicleName || ""),
      sowingAllowed: openSowingRows.length > 0,
      slipChoices,
      loadState: "partial",
      lines: slip.lines,
      loaded: true,
      fullyLoaded: false,
      gapMenu: false,
    };
  }

  const sowingsByKey = await linkedSowingsByVarietyForDispatch(dispatchDoc).catch(() => new Map());
  const trayById = await trayMapForCrateRows(details.map((row) => row.crates));
  const grouped = new Map();
  for (const row of details) {
    const cms = byId.get(String(row.plantId || ""));
    const st = (cms?.subtypes || []).find((x) => String(x._id) === String(row.subTypeId));
    const split = splitDispatchPlantLabel(row.name);
    const plant = cms?.name || split.plant || "";
    const variety = st?.name || split.variety || "";
    const key = `${plant}\0${variety}`;
    const idKey = `${String(row.plantId || "").trim()}\0${String(row.subTypeId || "").trim()}`;
    const pieces = cratePiecesForSlip(row.crates, trayById, {
      freePlantsPerCrate: cms?.freePlantsPerCrate,
      plantName: plant,
      orderQty: Number(row.quantity ?? row.totalPlants) || 0,
    });
    if (!pieces.length) {
      const plantsOnly = Number(row.totalPlants ?? row.quantity) || 0;
      if (plantsOnly > 0) pieces.push({ cavityName: "", crates: 0, plants: plantsOnly });
    }
    if (!pieces.length) continue;
    const cur = grouped.get(key) || { plant, variety, pieces: [], sowings: [], freeBonus: 0 };
    cur.pieces.push(...pieces);
    cur.freeBonus = (cur.freeBonus || 0) + (Number(pieces.freeBonus) || 0);
    const linked = sowingsByKey.get(idKey);
    if (linked?.length && !cur.sowings.length) cur.sowings = linked;
    grouped.set(key, cur);
  }

  const driverName = String(dispatchDoc.driverName || "").trim();
  const driverMobile = String(dispatchDoc.driverMobile || "").trim();
  let reply = formatVarietyCratesReply(String(dispatchDoc.transportId || id), [...grouped.values()], {
    vehicleNumber: dispatchDoc.vehicleNumber || "",
    driverName:
      driverMobile && driverName && !driverName.includes(driverMobile)
        ? `${driverName} (${driverMobile})`
        : driverName || driverMobile,
  });
  const sowingAllowed = openSowingRows.length > 0;
  const slipChoices = slipChoicesFromRows(dispatchDoc, openSowingRows, sowingsByKey, loadedSums.byRow);
  if (sowingAllowed) reply = appendSlipFooter(reply);

  return {
    reply,
    dispatchId: String(dispatchDoc._id),
    transportId: String(dispatchDoc.transportId || id),
    transportStatus: String(dispatchDoc.transportStatus || ""),
    vehicleName: String(dispatchDoc.vehicleName || ""),
    sowingAllowed,
    slipChoices,
    loadState: "empty",
    loaded: false,
    fullyLoaded: false,
    gapMenu: false,
  };
}

export function vehicleIsCancelled(dispatchDoc) {
  return String(dispatchDoc?.transportStatus || "").toUpperCase() === "CANCELLED";
}

function cancelledFillReply(dispatchDoc) {
  const tid = dispatchDoc?.transportId || "";
  return `TID ${tid}\nही गाडी कॅन्सल आहे.\nभरायची नाही.`;
}

/** Crate plant total on one orderDispatchDetails row (crateDetails preferred). */
function orderRowCratePlants(od) {
  let fromCrates = 0;
  for (const crate of od?.crates || []) {
    const details = Array.isArray(crate?.crateDetails) ? crate.crateDetails : [];
    if (details.length) {
      fromCrates += details.reduce((sum, d) => sum + (Number(d.plantCount) || 0), 0);
    } else {
      fromCrates += Number(crate?.plantCount) || 0;
    }
  }
  return fromCrates;
}

/**
 * Billed plants for one order line. Prefer the crate/original qty when
 * dispatchQuantity was wrongly doubled to match a pack total.
 */
function billedQtyFromOrderRow(od) {
  // Office edited this line down to 0: nothing is left to load, so do not fall back to the original qty.
  if (od?.lastOfficeEditedAt && od.dispatchQuantity != null && Number(od.dispatchQuantity) === 0) return 0;
  const dq = Math.max(0, Math.floor(Number(od?.dispatchQuantity) || 0));
  const orig = Math.max(0, Math.floor(Number(od?.originalDispatchQuantity) || 0));
  const fromCrates = orderRowCratePlants(od);
  // Classic bug: plantsDetails/pack total written back as 2× billed.
  if (orig > 0 && dq === 2 * orig) return orig;
  if (fromCrates > 0 && dq === 2 * fromCrates) return fromCrates;
  return dq || orig || fromCrates;
}

/**
 * How many plants this variety still needs on the vehicle.
 * Uses billed order qty — not pack/crate totals (those can include free plants
 * or a doubled plantsDetails row).
 */
function plantsOnDetail(dispatchDoc, row) {
  const detail = (dispatchDoc.plantsDetails || [])[row.plantRowIndex];
  const plantRows = dispatchDoc.plantsDetails || [];
  const orderLines = dispatchDoc.orderDispatchDetails || [];

  if (plantRows.length <= 1 && orderLines.length) {
    const billed = orderLines.reduce((sum, od) => sum + billedQtyFromOrderRow(od), 0);
    if (billed > 0) return billed;
  }

  const byIdx = orderLines.filter(
    (od) =>
      od?.plantRowIndex != null &&
      od.plantRowIndex !== "" &&
      Number(od.plantRowIndex) === Number(row.plantRowIndex)
  );
  if (byIdx.length) {
    const billed = byIdx.reduce((sum, od) => sum + billedQtyFromOrderRow(od), 0);
    if (billed > 0) return billed;
  }

  const billedOnPlant = Number(detail?.quantity ?? detail?.totalPlants ?? row?.quantity) || 0;
  if (billedOnPlant > 0) return billedOnPlant;

  return piecesFromCrates(detail?.crates).reduce(
    (sum, piece) => sum + (Number(piece.plants) || 0),
    0
  );
}

function isReadyBatch(batch) {
  const name = String(batch?.sowingName || "").trim();
  return batch?.readyPlants === true || /^(ready|रेडी|रेडि)$/i.test(name);
}

function batchesOnSowingDate(batches, dateIso) {
  return (batches || []).filter(
    (batch) =>
      datesMatchLoose(batch.sowingDate, dateIso) &&
      (Number(batch.availablePlants ?? batch.freePlants) || 0) > 0
  );
}

/**
 * Pandurang/Taiwan date picks usually mean that day's own sowings.
 * When the linked day is only GH ready (GH15 / GH Taiwan), keep that day loadable.
 */
export function batchesOnSowingDateForLine(allForLine, dateIso, wantsGh = false) {
  const pool = wantsGh
    ? (allForLine || []).filter((batch) => isGhSowingBatch(batch))
    : allForLine || [];
  const preferred = wantsGh
    ? pool
    : pool.filter((batch) => !isGhSowingBatch(batch));
  const dated = batchesOnSowingDate(preferred, dateIso);
  if (dated.length || wantsGh) return dated;
  return batchesOnSowingDate(pool, dateIso);
}

function isGhSowingBatch(batch) {
  const subtype = String(batch?.subtypeName || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (subtype === "gh15" || subtype === "ghtaiwan") return true;
  const text = [
    batch?.sowingName,
    batch?.shedName,
    batch?.pollyhouse,
    batch?.requestNumber,
    batch?.batchNumber,
  ]
    .filter(Boolean)
    .join(" ");
  return /\bgh\b|gh\s*regular|ghregular/i.test(text);
}

function lineWantsGh(line) {
  const text = [line?.nameHint, line?.raw].filter(Boolean).join(" ");
  return /\bgh\b|gh\s*regular|ghregular|जीएच/i.test(text);
}

function lineLabel(row, line) {
  return [line?.plant || row?.plantName, line?.variety || row?.subtypeName].filter(Boolean).join(" · ");
}

function dayMonthLabel(raw) {
  const s = String(raw || "").trim();
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return `${Number(ymd[3])}/${Number(ymd[2])}`;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})/);
  if (dmy) return `${Number(dmy[1])}/${Number(dmy[2])}`;
  return s;
}

function batchStock(batch) {
  return Math.max(0, Number(batch?.availablePlants ?? batch?.freePlants ?? batch?.available) || 0);
}

function coveredSowingsFromOptions(options) {
  const out = [];
  const seen = new Set();
  for (const order of options?.orders || []) {
    for (const link of order?.linked || []) {
      const batchId = String(link?.batchId || "");
      if (!batchId || seen.has(batchId)) continue;
      seen.add(batchId);
      out.push({
        batchId,
        sowingDate: String(link.sowingDate || ""),
        sowingName: String(link.sowingName || ""),
        available: batchStock(link),
      });
    }
  }
  return out;
}

function loadedPlantsByBatch(loadedLines) {
  const map = new Map();
  for (const line of loadedLines || []) {
    const id = String(line?.batchId || "");
    if (!id) continue;
    map.set(id, (map.get(id) || 0) + (Number(line.plants) || 0));
  }
  return map;
}

/**
 * A date that is the order's covered sowing fills now.
 * A different day asks. Each reply fills only when that sowing has the full qty.
 * @returns {{ action: 'fill' } | { action: 'ask', typedDateIso: string, want: number, typedAvailable: number, coveredAvailable: number, covered: Array }}
 */
export function coveredSowingDateDecision({ pickDateIso, want, datedBatches, covered, loadedByBatch }) {
  const need = Math.max(0, Math.floor(Number(want) || 0));
  const links = (covered || []).map((link) => {
    const batchId = String(link.batchId || "");
    const available = batchStock(link);
    const returning = Math.max(0, Number(loadedByBatch?.get(batchId) || 0));
    return {
      batchId,
      sowingDate: String(link.sowingDate || ""),
      sowingName: String(link.sowingName || ""),
      available,
      afterUnload: available + returning,
    };
  });
  if (!links.length) return { action: "fill" };
  if (links.some((link) => datesMatchLoose(link.sowingDate, pickDateIso))) return { action: "fill" };
  const typedAvailable = (datedBatches || []).reduce((sum, batch) => sum + batchStock(batch), 0);
  return {
    action: "ask",
    typedDateIso: pickDateIso,
    want: need,
    typedAvailable,
    coveredAvailable: links.reduce((sum, link) => sum + link.afterUnload, 0),
    covered: links,
  };
}

export function formatCoverSowingChoiceReply({ transportId, crop, decision }) {
  const typed = dayMonthLabel(decision.typedDateIso);
  const coveredDates = [
    ...new Set((decision.covered || []).map((link) => dayMonthLabel(link.sowingDate)).filter(Boolean)),
  ];
  const coveredLabel = coveredDates.join(", ") || "ऑर्डरची sowing";
  const lines = [
    `TID ${transportId}`,
    crop,
    `ही ऑर्डरची sowing ${coveredLabel} ची होती.`,
    `तरी वरील sowing (${typed}) मधून द्यायची आहे का?`,
  ];
  if (decision.typedAvailable >= decision.want) {
    lines.push(`1 होय — ${typed} मधून ${fmt(decision.want)} भरतो`);
  } else {
    lines.push(
      `1 होय — ${typed} वर ${fmt(decision.typedAvailable)} रोपे आहेत, ${fmt(decision.want)} पुरे नाहीत`
    );
  }
  if (decision.coveredAvailable >= decision.want) {
    lines.push(`2 नाही — गाडी खाली करून ${coveredLabel} मधून भरतो`);
  } else {
    lines.push(
      `2 नाही — ऑर्डरच्या sowing वर ${fmt(decision.coveredAvailable)} रोपे आहेत, ${fmt(decision.want)} पुरे नाहीत`
    );
  }
  return lines.join("\n");
}

/** A quoted "1" must not treat a missing count as zero plants. */
export function coverChoiceHasCounts(choice) {
  if (!choice) return false;
  if (choice.want == null || choice.typedAvailable == null || choice.coveredAvailable == null) return false;
  const want = Number(choice.want);
  const typed = Number(choice.typedAvailable);
  const covered = Number(choice.coveredAvailable);
  return Number.isFinite(want) && want > 0 && Number.isFinite(typed) && Number.isFinite(covered);
}

/** Rebuild the 30/10 vs order-sowing counts when a quoted reply lost the saved choice. */
export async function refreshCoverSowingChoice({ transportId, dispatchId, pendingLine }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(dispatchId || transportId);
  if (!dispatchDoc || !pendingLine) return null;
  const pick = (pendingLine.picks || []).find((item) => item?.kind === "date" && item.dateIso);
  if (!pick?.dateIso) return null;
  const [plantRows, loadedPack] = await Promise.all([
    plantRowsForDispatch(dispatchDoc),
    collectLoadedOutwardLinesForDispatch(dispatchDoc._id),
  ]);
  let { row } = matchPlantRow(plantRows, pendingLine);
  if (!row && !pendingLine.plant) {
    const sowingRows = plantRows.filter((item) => item.sowingAllowed);
    if (sowingRows.length === 1) row = sowingRows[0];
  }
  if (!row) return null;
  const options = await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex);
  const wantsGh = lineWantsGh(pendingLine);
  const allForLine = filterBatchesForLine(options.batches || [], { ...pendingLine, dateIso: "" });
  const loadedByRow = new Map();
  for (const loaded of loadedPack?.lines || []) {
    const index = Number(loaded.plantRowIndex);
    loadedByRow.set(index, (loadedByRow.get(index) || 0) + (Number(loaded.plants) || 0));
  }
  const rowNeed = Math.max(
    0,
    plantsOnDetail(dispatchDoc, row) - (loadedByRow.get(row.plantRowIndex) || 0)
  );
  const want = Math.max(0, Math.floor(Number(pick.qty) || 0)) || rowNeed;
  return coveredSowingDateDecision({
    pickDateIso: pick.dateIso,
    want,
    datedBatches: batchesOnSowingDateForLine(allForLine, pick.dateIso, wantsGh),
    covered: coveredSowingsFromOptions(options),
    loadedByBatch: loadedPlantsByBatch(loadedPack?.lines || []),
  });
}

/** One sowing qty can cover several orders on the same variety — split FIFO. */
function expandSelectionsAcrossOrders(selections, options) {
  const orders = (options?.orders || [])
    .map((order) => ({
      orderId: String(order.orderId || ""),
      rem: Math.max(0, Number(order.remainingOnVehicle) || 0),
    }))
    .filter((order) => order.orderId && order.rem > 0);
  if (!orders.length) return { ok: false, note: "No order remaining on this vehicle", selections: [] };
  const orderIds = orders.map((order) => order.orderId);
  const remMap = new Map(orders.map((order) => [order.orderId, order.rem]));
  const out = [];
  for (const item of selections || []) {
    const plants = Math.max(0, Math.floor(Number(item.plants ?? item.qty) || 0));
    if (plants < 1 || !item.batchId) continue;
    const preferred = String(item.orderId || "");
    const ids =
      preferred && remMap.has(preferred)
        ? [preferred, ...orderIds.filter((id) => id !== preferred)]
        : orderIds;
    const leftNow = ids.reduce((sum, id) => sum + (Number(remMap.get(id)) || 0), 0);
    const take = takePlantsFromOrdersFifo(plants, ids, remMap);
    if (take.unassigned > 0) {
      return {
        ok: false,
        note: `This variety needs only ${fmt(leftNow)} more plants on this vehicle`,
        selections: [],
      };
    }
    for (const part of take.allocations) {
      out.push({ batchId: item.batchId, orderId: part.orderId, plants: part.plants });
    }
  }
  if (!out.length) return { ok: false, note: "No sow selections", selections: [] };
  return { ok: true, selections: out };
}

async function applySowingSelections(dispatchDoc, row, options, selections, remarks) {
  const expanded = expandSelectionsAcrossOrders(selections, options);
  if (!expanded.ok) return { ok: false, note: expanded.note };
  const result = await applySowSelections({
    dispatchId: dispatchDoc._id,
    plantRowIndex: row.plantRowIndex,
    selections: expanded.selections,
    remarks,
  });
  return { ok: true, result };
}

function fullCratePlantCount(dispatchDoc, row) {
  const pieces = piecesFromCrates((dispatchDoc.plantsDetails || [])[row.plantRowIndex]?.crates);
  let per = 0;
  for (const piece of pieces) {
    const crates = Number(piece.crates) || 0;
    const plants = Number(piece.plants) || 0;
    if (crates < 1 || plants < 1) continue;
    per = Math.max(per, Math.round(plants / crates));
  }
  return per;
}

/** "1 19 krate + 106" is variety 1, 19 full crates plus 106 loose plants. */
async function applyCrateAndLooseLoad({ dispatchDoc, openRows, line, sowOptionCache }) {
  const index = Number(line.varietyIndex) || (openRows.length === 1 ? 1 : 0);
  const row = openRows[index - 1];
  if (!row) {
    const choices = openRows.map((item, i) => `${i + 1} ${item.subtypeName || item.plantName}`).join(", ");
    return `❌ which variety? ${choices || "none left"}`;
  }
  const per = fullCratePlantCount(dispatchDoc, row);
  const crates = Math.max(0, Number(line.crateCount) || 0);
  const loose = Math.max(0, Number(line.loosePlants) || 0);
  if (per < 1) return `❌ ${lineLabel(row, line)} — crate size is missing`;
  const qty = crates * per + loose;
  if (qty < 1) return `❌ ${lineLabel(row, line)} — how many plants?`;
  const label = `${crates} crates + ${loose}`;
  if (!row.sowingAllowed) {
    return `❌ ${lineLabel(row, line)} — send the batch, e.g. पुरंदर RB1811 ${qty}`;
  }
  let options;
  try {
    const cached = sowOptionCache?.get(row.plantRowIndex);
    if (cached instanceof Error) throw cached;
    options =
      cached || (await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex));
  } catch (err) {
    return `❌ ${lineLabel(row, line)} — ${err?.message || err}`;
  }
    const batches = options.batches || [];
    const allocated = takeFromBatches(batches, qty);
  if (!allocated.ok) return `❌ ${lineLabel(row, line)} — ${allocated.note}`;
  try {
    const saved = await applySowingSelections(dispatchDoc, row, options, allocated.selections, `WA crates ${line.raw || ""}`);
    if (!saved.ok) return `❌ ${lineLabel(row, line)} — ${saved.note}`;
    return `✅ ${lineLabel(row, line)}\n${label} — ${fmt(qty)}`;
  } catch (err) {
    return `❌ ${lineLabel(row, line)} — ${err?.message || err}`;
  }
}

/**
 * Load the vehicle from the message that follows D <transport id>.
 * Banana uses the batch. Sowing crops use dates, and "ready" is ready stock.
 */
export async function applyCrateFollowLoad({ transportId, lines }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}` };
  if (vehicleIsCancelled(dispatchDoc)) return { reply: cancelledFillReply(dispatchDoc) };
  // Open vehicle thread still receives "कोंढाणा SB 4000". Resolve SB before looking the batch up.
  const resolvedLines = [];
  for (const line of lines || []) {
    if (!isBareBatchPrefix(line?.batchNumber)) {
      resolvedLines.push(line);
      continue;
    }
    const choices = await listBatchesMatchingPrefix({
      prefix: line.batchNumber,
      shed: line.shed || "",
      stockLabel: line.stockLabel || "",
      qty: line.qty || 0,
    });
    if (!choices.length) {
      return {
        reply: `TID ${dispatchDoc.transportId}\n❌ ${line.batchNumber} बॅच सापडले नाहीत`,
        transportId: String(dispatchDoc.transportId || transportId || ""),
        dispatchId: String(dispatchDoc._id),
        fullyLoaded: false,
      };
    }
    if (choices.length > 1) {
      return {
        reply: formatBatchPrefixPickReply({
          shed: line.shed || "",
          prefix: line.batchNumber,
          qty: line.qty,
          choices,
        }),
        batchPrefixPick: {
          pendingLine: { ...line },
          choices,
        },
        transportId: String(dispatchDoc.transportId || transportId || ""),
        dispatchId: String(dispatchDoc._id),
        fullyLoaded: false,
      };
    }
    resolvedLines.push({ ...line, batchNumber: choices[0].batchNumber });
  }
  lines = resolvedLines;
  const [plantRows, loadedPack] = await Promise.all([
    plantRowsForDispatch(dispatchDoc),
    collectLoadedOutwardLinesForDispatch(dispatchDoc._id),
  ]);
  const notes = [];
  let plantRowPick = null;
  const { lines: loadedLines } = loadedPack;
  const loadedByRow = new Map();
  for (const loaded of loadedLines || []) {
    const index = Number(loaded.plantRowIndex);
    loadedByRow.set(index, (loadedByRow.get(index) || 0) + (Number(loaded.plants) || 0));
  }
  const openRows = plantRows.filter((row) => {
    const need = plantsOnDetail(dispatchDoc, row);
    const loaded = loadedByRow.get(row.plantRowIndex) || 0;
    return need > 0 && need - loaded > Math.floor(need * 0.02);
  });
  const needsSowingLookup = (lines || []).some(
    (line) =>
      line?.crateCount != null ||
      line?.loosePlants != null ||
      line?.picks?.length ||
      !line?.batchNumber
  );
  const sowOptionCache = new Map();
  if (needsSowingLookup) {
    await Promise.all(
      openRows
        .filter((row) => row.sowingAllowed)
        .map(async (row) => {
          try {
            sowOptionCache.set(
              row.plantRowIndex,
              await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex)
            );
          } catch (err) {
            sowOptionCache.set(row.plantRowIndex, err);
          }
        })
    );
  }

  const shortNotes = await shortVarietyLoadNotes(dispatchDoc, plantRows, loadedByRow, lines);
  if (shortNotes.length) {
    return {
      reply: [`TID ${dispatchDoc.transportId}`, ...shortNotes].join("\n\n"),
      transportId: String(dispatchDoc.transportId || transportId || ""),
      dispatchId: String(dispatchDoc._id),
      fullyLoaded: false,
    };
  }

  for (const line of lines || []) {
    if (line.crateCount != null || line.loosePlants != null) {
      const note = await applyCrateAndLooseLoad({
        dispatchDoc,
        plantRows,
        openRows,
        line,
        sowOptionCache,
      });
      notes.push(note);
      continue;
    }
    let loadLine = line;
    if (!line.plant && line.batchNumber) {
      const fromBatch = await plantRowForBatch(plantRows, line.batchNumber, {
        dispatchDoc,
        loadedByRow,
        qty: line.qty,
      });
      if (fromBatch.needPick) {
        plantRowPick = {
          transportId: dispatchDoc.transportId,
          dispatchId: String(dispatchDoc._id),
          pendingLine: { ...line },
          candidates: fromBatch.candidates || [],
        };
        continue;
      }
      if (!fromBatch.ok) {
        notes.push(`❌ ${fromBatch.note}`);
        continue;
      }
      loadLine = {
        ...line,
        plant: fromBatch.row.plantName,
        variety: fromBatch.row.subtypeName,
        qty: line.qty || fromBatch.remaining || 0,
      };
    }
    let { row, candidates } = matchPlantRow(plantRows, loadLine);
    if (!row && !loadLine.plant) {
      const sowingRows = plantRows.filter((item) => item.sowingAllowed);
      if (sowingRows.length === 1) row = sowingRows[0];
    }
    if (!row) {
      const choices = (candidates || []).map((item) => item.subtypeName || item.plantName).filter(Boolean);
      notes.push(
        choices.length
          ? `❌ ${line.plant || "Plant"} — which variety? ${choices.join(", ")}`
          : `❌ ${loadLine.plant || "Plant"} ${loadLine.variety || ""} is not on TID ${dispatchDoc.transportId}`.trim()
      );
      continue;
    }

    const rowGap = pendingGapForRow(dispatchDoc, row);
    const typedForGap = explicitTypedQty(loadLine);
    if (rowGap < 0 && typedForGap > 0 && typedForGap === -rowGap) {
      notes.push(await unloadPendingGapLine(dispatchDoc, loadLine, typedForGap));
      continue;
    }

    await consumePositivePlantGap(dispatchDoc, row, loadLine);

    const banana =
      isBananaPlantName(row.plantName) ||
      isBananaPlantName(loadLine.plant) ||
      (!row.sowingAllowed && Boolean(loadLine.batchNumber));

    if (banana || loadLine.batchNumber) {
      if (!loadLine.batchNumber) {
        notes.push(`❌ ${lineLabel(row, loadLine)} — send the batch, e.g. R123`);
        continue;
      }
      const qty = loadLine.qty || plantsOnDetail(dispatchDoc, row);
      if (qty < 1) {
        notes.push(`❌ ${lineLabel(row, loadLine)} — how many plants from ${loadLine.batchNumber}?`);
        continue;
      }
      if (isBareBatchPrefix(loadLine.batchNumber)) {
        const choices = await listBatchesMatchingPrefix({
          prefix: loadLine.batchNumber,
          shed: loadLine.shed || "",
          stockLabel: loadLine.stockLabel || "",
          qty,
        });
        if (!choices.length) {
          notes.push(`❌ ${loadLine.batchNumber} बॅच सापडले नाहीत`);
          continue;
        }
        if (choices.length === 1) {
          loadLine = { ...loadLine, batchNumber: choices[0].batchNumber };
        } else {
          return {
            reply: formatBatchPrefixPickReply({
              shed: loadLine.shed || "",
              prefix: loadLine.batchNumber,
              qty,
              choices,
            }),
            batchPrefixPick: {
              pendingLine: { ...loadLine, qty },
              choices,
            },
            transportId: String(dispatchDoc.transportId || transportId || ""),
            dispatchId: String(dispatchDoc._id),
            fullyLoaded: false,
          };
        }
      }
      try {
        const resolved = await resolveLoadLine(dispatchDoc, plantRows, {
          plant: loadLine.plant || row.plantName,
          variety: loadLine.variety || row.subtypeName,
          qty,
          batchNumber: loadLine.batchNumber,
          shed: loadLine.shed || "",
          stockLabel: loadLine.stockLabel || "",
          dateIso: "",
          rawLine: loadLine.raw || "",
        });
        if (resolved.status === "applied") {
          const bookedShed = String(resolved.applied?.[0]?.shed || "").trim();
          const fromShed = bookedShed ? `${bookedShed} · ` : "";
          notes.push(`✅ ${lineLabel(row, loadLine)}\n${fromShed}Batch ${loadLine.batchNumber} — ${fmt(qty)}`);
        } else {
          notes.push(`❌ ${lineLabel(row, loadLine)} — ${resolved.note || "Batch load needs ERP"}`);
        }
      } catch (err) {
        notes.push(`❌ ${lineLabel(row, loadLine)} — ${err?.message || err}`);
      }
      continue;
    }

    if (!row.sowingAllowed) {
      notes.push(`❌ ${lineLabel(row, line)} — this crop needs a batch number`);
      continue;
    }
    const rowNeed = Math.max(
      0,
      plantsOnDetail(dispatchDoc, row) - (loadedByRow.get(row.plantRowIndex) || 0)
    );
    if (!line.picks?.length) {
      notes.push(`❌ ${lineLabel(row, line)} — send sowing dates, e.g. 26/11 1200, or reply Sowing`);
      continue;
    }

    let options;
    try {
      const cached = sowOptionCache.get(row.plantRowIndex);
      if (cached instanceof Error) throw cached;
      options =
        cached || (await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex));
    } catch (err) {
      notes.push(`❌ ${lineLabel(row, line)} — ${err?.message || err}`);
      continue;
    }
    const wantsGh = lineWantsGh(line);
    const allForLine = filterBatchesForLine(options.batches || [], {
      ...line,
      dateIso: "",
    });
    const ghFiltered = wantsGh
      ? allForLine.filter((b) => isGhSowingBatch(b))
      : allForLine.filter((b) => !isGhSowingBatch(b));
    // FIFO / ready stay on the typed variety. Date picks may fall back to GH ready.
    const batches = ghFiltered;

    // Variety + qty with no date (fifo) → numbered sowing list; do not auto-pick.
    // Named hint already given (MJ / fresh / old / cup) → fill that sowing, no सोइंग बदला.
    // Slip option 1 keeps autoFifo so linked fill is undisturbed.
    if (
      !loadLine.autoFifo &&
      !String(loadLine.nameHint || line.nameHint || "").trim() &&
      (line.picks || []).some((pick) => pick.kind === "fifo")
    ) {
      const fifoPick = (line.picks || []).find((pick) => pick.kind === "fifo");
      const expectedQty =
        Math.max(0, Math.floor(Number(fifoPick?.qty) || 0)) || rowNeed;
      const crop = lineLabel(row, loadLine);
      const listed = await listDispatchActiveSowings({
        transportId: dispatchDoc.transportId,
        plant: row.plantName || loadLine.plant || "",
        variety: row.subtypeName || loadLine.variety || "",
        needLine: expectedQty > 0 ? `${crop} — *${fmt(expectedQty)}*` : "",
      });
      const tid = String(dispatchDoc.transportId || transportId || "");
      return {
        reply: listed.reply || `TID ${tid}\nNo remaining sowing to load on this vehicle.`,
        sowingMenu: {
          candidates: listed.candidates || [],
          expectedQty,
          plantRowIndex: row.plantRowIndex,
        },
        transportId: tid,
        dispatchId: String(listed.dispatchId || dispatchDoc._id),
        fullyLoaded: false,
      };
    }

    if (!loadLine.coverChoice) {
      const loadedByBatch = loadedPlantsByBatch(loadedLines);
      for (const pick of line.picks || []) {
        if (pick.kind !== "date" || !pick.dateIso) continue;
        const askWant = Math.max(0, Math.floor(Number(pick.qty) || 0)) || rowNeed;
        const decision = coveredSowingDateDecision({
          pickDateIso: pick.dateIso,
          want: askWant,
          datedBatches: batchesOnSowingDateForLine(allForLine, pick.dateIso, wantsGh),
          covered: coveredSowingsFromOptions(options),
          loadedByBatch,
        });
        if (decision.action !== "ask") continue;
        return {
          reply: formatCoverSowingChoiceReply({
            transportId: dispatchDoc.transportId,
            crop: loadLine.variety || line.variety || lineLabel(row, loadLine),
            decision,
          }),
          coverChoice: {
            ...decision,
            pendingLine: { ...loadLine, picks: line.picks || [] },
          },
          transportId: String(dispatchDoc.transportId || transportId || ""),
          dispatchId: String(dispatchDoc._id),
        };
      }
    }

    // Pre-validate ALL picks before applying ANY of them.
    // If even 1 pick is missing or short, do NOT proceed with any pick.
    const planned = [];
    const pickErrors = [];
    const usedByBatchId = new Map();
    const withRemaining = (list) =>
      (list || []).map((b) => {
        const id = String(b._id || b.sowingEntryId || b.batchId || "");
        const base = Number(b.availablePlants ?? b.freePlants) || 0;
        const rem = base - (usedByBatchId.get(id) || 0);
        return { ...b, availablePlants: rem, freePlants: rem };
      });

    for (const pick of line.picks) {
      const want = Math.max(0, Math.floor(Number(pick.qty) || 0)) || rowNeed;
      if (want < 1) {
        pickErrors.push("how many plants?");
        continue;
      }
      if (pick.kind === "ready") {
        const ready = withRemaining(batches).filter((batch) => isReadyBatch(batch));
        const allocated = takeFromBatches(ready, want);
        if (!allocated.ok) {
          pickErrors.push(`ready — ${allocated.note}`);
          continue;
        }
        for (const s of allocated.selections) {
          const id = String(s.sowingEntryId || s.batchId || "");
          usedByBatchId.set(id, (usedByBatchId.get(id) || 0) + (Number(s.plants) || 0));
        }
        planned.push({ pick, want, selections: allocated.selections, label: "ready", notePrefix: "WA ready" });
        continue;
      }
      if (pick.kind === "fifo") {
        const pool = withRemaining(batches);
        const allocated = takeFromBatches(pool, want);
        if (!allocated.ok) {
          pickErrors.push(wantsGh ? `GH — ${allocated.note}` : allocated.note);
          continue;
        }
        for (const s of allocated.selections) {
          const id = String(s.sowingEntryId || s.batchId || "");
          usedByBatchId.set(id, (usedByBatchId.get(id) || 0) + (Number(s.plants) || 0));
        }
        const labels = allocated.selections.map((sel) => {
          const batch = pool.find((item) => String(item.batchId || "") === String(sel.batchId || ""));
          const date = shortLoadedDate(batch?.sowingDate || batch?.outDate || batch?.plantReadyDate || "");
          const name = String(batch?.sowingName || "").trim();
          return [name, date].filter(Boolean).join(" ") || "sowing";
        });
        planned.push({
          pick,
          want,
          selections: allocated.selections,
          label: [...new Set(labels)].join(", "),
          notePrefix: "WA fifo",
        });
        continue;
      }
      if (loadLine.coverChoice === "order") {
        const coveredIds = new Set(coveredSowingsFromOptions(options).map((item) => item.batchId));
        const pool = withRemaining(options.batches || []).filter((batch) =>
          coveredIds.has(String(batch.batchId || ""))
        );
        const allocated = takeFromBatches(pool, want);
        if (!allocated.ok) {
          pickErrors.push(`order sowing — ${allocated.note}`);
          continue;
        }
        for (const s of allocated.selections) {
          const id = String(s.sowingEntryId || s.batchId || "");
          usedByBatchId.set(id, (usedByBatchId.get(id) || 0) + (Number(s.plants) || 0));
        }
        const labels = [
          ...new Set(
            coveredSowingsFromOptions(options)
              .map((item) => dayMonthLabel(item.sowingDate))
              .filter(Boolean)
          ),
        ].join(", ");
        planned.push({
          pick,
          want,
          selections: allocated.selections,
          label: labels,
          notePrefix: "WA order sowing",
        });
        continue;
      }
      const dateLabel = `${pick.dateIso.slice(8)}/${pick.dateIso.slice(5, 7)}`;
      const dated = withRemaining(batchesOnSowingDateForLine(allForLine, pick.dateIso, wantsGh));
      if (!dated.length) {
        pickErrors.push(`${dateLabel} — ${wantsGh ? "GH " : ""}sowing not found`);
        continue;
      }
      const allocated = takeFromBatches(dated, want);
      if (!allocated.ok) {
        pickErrors.push(`${dateLabel} — ${allocated.note}`);
        continue;
      }
      for (const s of allocated.selections) {
        const id = String(s.sowingEntryId || s.batchId || "");
        usedByBatchId.set(id, (usedByBatchId.get(id) || 0) + (Number(s.plants) || 0));
      }
      planned.push({
        pick,
        want,
        selections: allocated.selections,
        label: dateLabel,
        notePrefix: `WA sowing ${pick.dateIso}`,
      });
    }

    if (pickErrors.length) {
      const hadDatePick = (line.picks || []).some((pick) => pick.kind === "date" && pick.dateIso);
      if (hadDatePick) {
        const expectedQty =
          (line.picks || []).reduce((sum, pick) => sum + (Math.floor(Number(pick.qty) || 0)), 0) ||
          rowNeed;
        const crop = lineLabel(row, loadLine);
        const listed = await listDispatchActiveSowings({
          transportId: dispatchDoc.transportId,
          plant: row.plantName || loadLine.plant || "",
          variety: row.subtypeName || loadLine.variety || "",
          needLine: `❌ ${pickErrors.join(" · ")} — खाली योग्य तारीख निवडा`,
        });
        const tid = String(dispatchDoc.transportId || transportId || "");
        return {
          reply:
            listed.reply ||
            `TID ${tid}\nNo remaining sowing to load on this vehicle.`,
          sowingMenu: {
            candidates: listed.candidates || [],
            expectedQty,
            plantRowIndex: row.plantRowIndex,
          },
          transportId: tid,
          dispatchId: String(listed.dispatchId || dispatchDoc._id),
          fullyLoaded: false,
        };
      }
      const avail = (options.batches || [])
        .filter((b) => (Number(b.availablePlants ?? b.freePlants) || 0) > 0)
        .slice(0, 12)
        .map((b) => {
          const dt = String(b.sowingDate || "").match(/(\d{4})-(\d{2})-(\d{2})/);
          const dStr = dt ? `${dt[3]}/${dt[2]}` : b.sowingDate || "";
          const name = [b.sowingName, b.shedName].filter(Boolean).join(" · ");
          const left = Number(b.availablePlants ?? b.freePlants) || 0;
          return `• ${[dStr, name].filter(Boolean).join(" — ")} (${fmt(left)})`;
        });
      const availBlock = avail.length ? `\nउपलब्ध सोइंग:\n${avail.join("\n")}` : "\nउपलब्ध सोइंग नाहीत";
      notes.push(`❌ ${lineLabel(row, line)}\n${pickErrors.join("\n")}${availBlock}`);
      continue;
    }

    const done = [];
    for (const plan of planned) {
      try {
        const saved = await applySowingSelections(
          dispatchDoc,
          row,
          options,
          plan.selections,
          `${plan.notePrefix} ${line.raw || ""}`
        );
        const bit = plan.label
          ? saved.ok
            ? `${plan.label} — ${fmt(plan.want)}`
            : `${plan.label} — ${saved.note}`
          : saved.ok
            ? fmt(plan.want)
            : saved.note;
        done.push(bit);
        if (saved.ok) loadedByRow.set(row.plantRowIndex, (loadedByRow.get(row.plantRowIndex) || 0) + plan.want);
      } catch (err) {
        done.push(err?.message || String(err));
      }
    }
    const ok = done.some((bit) => /—\s*[\d,]/.test(bit) && !/no |only |not /i.test(bit)) || done.every((bit) => /^[\d,]+$/.test(bit));
    notes.push(`${ok ? "✅" : "❌"} ${lineLabel(row, line)}\n${done.join("\n")}`);
  }

  if (plantRowPick) {
    return {
      reply: formatPlantRowPickList(
        plantRowPick.transportId,
        plantRowPick.pendingLine?.batchNumber || "",
        plantRowPick.pendingLine?.shed || "",
        plantRowPick.pendingLine?.qty || 0,
        plantRowPick.candidates
      ),
      plantRowPick,
      transportId: String(dispatchDoc.transportId || transportId || ""),
      dispatchId: String(dispatchDoc._id),
    };
  }
  if (!notes.length) {
    return {
      reply: "Send a batch, sowing dates, or Sowing.",
      transportId: String(dispatchDoc.transportId || transportId || ""),
      dispatchId: String(dispatchDoc._id),
    };
  }
  const anyOk = notes.some((note) => note.startsWith("✅"));
  let fullyLoaded = false;
  if (anyOk) {
    const loadedSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
    fullyLoaded = isVehicleLoadCompleteByRows(dispatchDoc, loadedSums);
    void notifyAdminsOfHardeningLoad(dispatchDoc).catch((err) =>
      console.error("[WhatsApp] admin load slip failed:", err?.message || err)
    );
  }
  const batchNotOnVehicle =
    !anyOk && notes.some((note) => /is not on this vehicle/i.test(String(note || "")));
  const varietyNotOnVehicle =
    !anyOk && notes.some((note) => /is not on TID/i.test(String(note || "")));
  return {
    reply: loadReplyWithPhotoAsk(dispatchDoc.transportId, notes, { askPhoto: anyOk }),
    fullyLoaded,
    batchNotOnVehicle,
    varietyNotOnVehicle,
    transportId: String(dispatchDoc.transportId || transportId || ""),
    dispatchId: String(dispatchDoc._id),
  };
}

/** Fill from stock, then put whatever is still short on one sowing so it can go minus. */
export function takeFromBatches(batches, qty) {
  const need = Math.max(0, Math.floor(Number(qty) || 0));
  if (need < 1) return { ok: false, note: "quantity missing" };
  const list = (batches || []).filter((batch) => batch?.batchId);
  if (!list.length) return { ok: false, note: "sowing not found" };
  let left = need;
  const selections = [];
  for (const batch of list) {
    if (left < 1) break;
    const avail = Math.max(0, Number(batch.availablePlants ?? batch.freePlants) || 0);
    const take = Math.min(left, avail);
    if (take < 1) continue;
    selections.push({ batchId: batch.batchId, plants: take });
    left -= take;
  }
  if (left > 0) {
    if (selections.length) {
      selections[selections.length - 1].plants += left;
    } else {
      const host = [...list].sort(
        (a, b) =>
          (Number(b.availablePlants ?? b.freePlants) || 0) -
          (Number(a.availablePlants ?? a.freePlants) || 0)
      )[0];
      selections.push({ batchId: host.batchId, plants: left });
    }
  }
  return { ok: true, selections };
}

/** Active sowings for varieties still short on this vehicle. */
export async function listDispatchActiveSowings({
  transportId,
  plant = "",
  variety = "",
  needLine = "",
}) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}`, candidates: [] };
  if (vehicleIsCancelled(dispatchDoc)) return { reply: cancelledFillReply(dispatchDoc), candidates: [] };
  const [plantRows, loadedSums] = await Promise.all([
    plantRowsForDispatch(dispatchDoc),
    sumPlantsLoadedOnDispatch(dispatchDoc._id),
  ]);
  const candidates = [];
  const shown = [];
  const optionRows = plantRows.filter((row) => {
    const banana =
      isBananaPlantName(row.plantName) ||
      isBananaPlantName(row.name) ||
      isBananaPlantName(row.subtypeName);
    if (banana || !row.sowingAllowed) return false;
    const need = plantsOnDetail(dispatchDoc, row);
    const loaded = Number(loadedSums.byRow?.get(row.plantRowIndex) || 0);
    const plantOk = !plant || namesLooseMatch(row.plantName, plant) || namesLooseMatch(row.subtypeName, plant);
    const varietyOk = !variety || varietyLooseMatch(row.subtypeName, variety) || varietyLooseMatch(row.plantName, variety);
    if (!plantOk || !varietyOk) return false;
    if (need >= 1 && need - loaded <= Math.floor(need * 0.02)) return false;
    return need >= 1;
  });
  const sowOptions = new Map();
  await Promise.all(
    optionRows.map(async (row) => {
      try {
        sowOptions.set(
          row.plantRowIndex,
          await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex)
        );
      } catch {
        sowOptions.set(row.plantRowIndex, null);
      }
    })
  );

  for (const row of plantRows) {
    const banana =
      isBananaPlantName(row.plantName) ||
      isBananaPlantName(row.name) ||
      isBananaPlantName(row.subtypeName);
    if (banana || !row.sowingAllowed) continue;
    const need = plantsOnDetail(dispatchDoc, row);
    const loaded = Number(loadedSums.byRow?.get(row.plantRowIndex) || 0);
    const crop = [row.plantName, row.subtypeName].filter(Boolean).join(" · ");
    const cavity = rowCavityName(dispatchDoc, row);
    const plantOk = !plant || namesLooseMatch(row.plantName, plant) || namesLooseMatch(row.subtypeName, plant);
    const varietyOk = !variety || varietyLooseMatch(row.subtypeName, variety) || varietyLooseMatch(row.plantName, variety);
    if (!plantOk || !varietyOk) continue;
    if (need >= 1 && need - loaded <= Math.floor(need * 0.02)) {
      shown.push({ filled: true, cavity, crop });
      continue;
    }
    if (need < 1) continue;
    const options = sowOptions.get(row.plantRowIndex);
    if (!options) continue;
    const eligible = pickSowingsForList(row.plantName, options.batches || []);
    eligible.sort(compareSowingList);
    for (const batch of eligible) {
      const available = Number(batch.availablePlants ?? batch.freePlants) || 0;
      const rawDisplayDate = shortLoadedDate(batch.sowingDate || batch.outDate || batch.plantReadyDate || "");
      const ghReady = isReadyBatch(batch) && isGhSowingBatch(batch);
      const displayName = ghReady
        ? "GH ready"
        : isGhSowingBatch(batch)
        ? formatGhSowingTitle(rawDisplayDate)
        : /^fresh\b/i.test(String(batch.sowingName || ""))
        ? String(batch.sowingName || "").replace(/^fresh\b/i, "Fresh").trim() || "Fresh"
        : String(batch.sowingName || "").trim();
      // GH ready is the label; don't also print its date beside it.
      const displayDate = ghReady ? "" : rawDisplayDate;
      const detail = (dispatchDoc.plantsDetails || [])[row.plantRowIndex];
      const item = {
        index: candidates.length + 1,
        cavity,
        crop,
        label: formatSowingChangeLine(candidates.length + 1, {
          name: displayName,
          date: displayDate,
          available,
        }),
        displayName,
        displayDate,
        pieces: piecesFromCrates(detail?.crates),
        perCrate: fullCratePlantCount(dispatchDoc, row),
        batchId: batch.batchId,
        plantRowIndex: row.plantRowIndex,
        orderId: pickOrderId(options, available),
        available,
        loaded,
      };
      candidates.push(item);
      shown.push(item);
    }
  }

  const bananaQty = singleBananaRemaining(dispatchDoc, plantRows, loadedSums.byRow);
  if (!candidates.length && bananaQty < 1) {
    return {
      reply: `TID ${dispatchDoc.transportId}\nNo remaining sowing to load on this vehicle.`,
      candidates: [],
    };
  }
  return {
    reply: formatCavitySowingList(dispatchDoc.transportId, shown, {
      bananaQty,
      needLine,
    }),
    candidates,
    dispatchId: String(dispatchDoc._id),
    transportId: String(dispatchDoc.transportId || transportId),
  };
}

function shortLoadedDate(value) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${Number(iso[3])}/${Number(iso[2])}`;
  const dmy = text.match(/^(\d{1,2})[./-](\d{1,2})/);
  if (dmy) return `${Number(dmy[1])}/${Number(dmy[2])}`;
  return text;
}

function loadedSourceLabel(line) {
  const bucket = String(line?.sowBucket || "").trim();
  if (/ready|रेडी/i.test(bucket) || String(line?.stockSource || "").toUpperCase() === "SOW_READY") {
    return "ready";
  }
  if (line?.sowingDate) return shortLoadedDate(line.sowingDate);
  if (line?.batchNumber) return String(line.batchNumber);
  if (bucket) return bucket;
  return line?.pollyhouse || "load";
}

/** Plants already on the vehicle, grouped for the WhatsApp slip. */
export async function loadedVehicleSlip(transportId, mode = "menu") {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) {
    return { loaded: false, reply: `❌ Transport not found: ${transportId}`, lines: [], total: 0 };
  }
  const { lines, totalPlants } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const grouped = new Map();
  const slim = [];
  for (const line of lines || []) {
    const row = plantRows[Number(line.plantRowIndex)] || null;
    const plant = row?.name || [row?.plantName, row?.subtypeName].filter(Boolean).join(" · ") || "Variety";
    const label = loadedSourceLabel(line);
    const key = plant;
    const group = grouped.get(key) || { plant, sources: [] };
    const existing = group.sources.find((source) => source.label === label);
    if (existing) existing.plants += line.plants;
    else group.sources.push({ label, plants: line.plants });
    grouped.set(key, group);
    slim.push({
      label: `${plant} · ${label}`,
      plants: line.plants,
      secondaryOutwardId: line.secondaryOutwardId,
      batchId: line.batchId,
    });
  }
  const total = Number(totalPlants) || 0;
  const loadedSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  const fullyLoaded = total > 0 && isVehicleLoadCompleteByRows(dispatchDoc, loadedSums);
  let reply = formatLoadedVehicleReply({
    transportId: dispatchDoc.transportId || transportId,
    groups: [...grouped.values()],
    total,
    mode: fullyLoaded || mode === "photo" ? mode : "partial",
  });
  if (total > 0 && !fullyLoaded && mode !== "photo") {
    const remainingRows = [];
    for (const row of plantRows) {
      const need = plantsOnDetail(dispatchDoc, row);
      const loaded = Number(loadedSums.byRow?.get(row.plantRowIndex) || 0);
      const left = need - loaded;
      if (need < 1 || left <= Math.floor(need * 0.02)) continue;
      const detail = (dispatchDoc.plantsDetails || [])[row.plantRowIndex];
      let pieces = piecesFromCrates(detail?.crates);
      if (!pieces.length && need > 0) pieces = [{ cavityName: "", crates: 0, plants: need }];
      remainingRows.push({
        plant: row.plantName,
        variety: row.subtypeName,
        pieces: loaded > 0 ? piecesForRemainingPlants(pieces, left) : pieces,
      });
    }
    const driverName = String(dispatchDoc.driverName || "").trim();
    const driverMobile = String(dispatchDoc.driverMobile || "").trim();
    reply = formatPartialVehicleStatusReply({
      transportId: dispatchDoc.transportId || transportId,
      vehicleNumber: dispatchDoc.vehicleNumber || "",
      driverName:
        driverMobile && driverName && !driverName.includes(driverMobile)
          ? `${driverName} (${driverMobile})`
          : driverName || driverMobile,
      loadedGroups: [...grouped.values()],
      loadedTotal: total,
      remainingRows,
    });
  }
  return {
    loaded: total > 0,
    fullyLoaded,
    total,
    lines: slim,
    dispatchId: String(dispatchDoc._id),
    transportId: String(dispatchDoc.transportId || transportId),
    reply,
    reduceReply: formatReducePlantList(dispatchDoc.transportId || transportId, slim),
  };
}

function piecesForRemainingPlants(pieces, leftPlants) {
  const total = (pieces || []).reduce((sum, piece) => sum + (Number(piece.plants) || 0), 0);
  const left = Math.max(0, Math.floor(Number(leftPlants) || 0));
  if (left >= total) return pieces;
  const per = Math.max(
    0,
    ...(pieces || []).map((piece) => {
      const crates = Number(piece.crates) || 0;
      const plants = Number(piece.plants) || 0;
      return crates > 0 && plants > 0 ? Math.round(plants / crates) : 0;
    })
  );
  if (per < 1) return [{ cavityName: "", crates: 0, plants: left }];
  const full = Math.floor(left / per);
  const loose = left % per;
  const out = [];
  if (full > 0) out.push({ cavityName: "", crates: full, plants: full * per });
  if (loose > 0) out.push({ cavityName: "", crates: 1, plants: loose });
  return out;
}

/** गाडी भरली slip text once the vehicle is fully loaded (WhatsApp + admin numbers). */
export async function buildFilledLoadSlipMessage(transportId) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return "";
  const loadedSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  if (!isVehicleLoadCompleteByRows(dispatchDoc, loadedSums)) return "";
  const { lines, totalPlants } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const entries = await sowingEntriesByBatch(lines);
  const { buildLoadSlipMessage, villagesOfForDispatch } = await import("../../utility/adminLoadWhatsApp.js");
  const villages = await villagesOfForDispatch(dispatchDoc);
  return buildLoadSlipMessage(dispatchDoc, {
    plants: totalPlants,
    detail: adminLoadDetail(lines, plantRows, entries),
    villages,
  });
}

async function notifyAdminsOfHardeningLoad(dispatchDoc) {
  const loadedSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  // Partial vehicle already gets one remaining slip, quoted on the load message.
  if (!isVehicleLoadCompleteByRows(dispatchDoc, loadedSums)) return;
  const { lines, totalPlants } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const entries = await sowingEntriesByBatch(lines);
  scheduleAdminLoadWhatsApp(dispatchDoc, {
    plants: totalPlants,
    detail: adminLoadDetail(lines, plantRows, entries),
    adminsOnly: true,
  });
}

function isGenericReadyShed(shed) {
  const text = String(shed || "").trim();
  return /^sow\s*ready$/i.test(text) || /^office$/i.test(text);
}

function readyPlaceLabel(line, entry) {
  const subtype = String(entry?.subtypeName || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  const date = shortLoadedDate(line?.sowingDate || entry?.sowingDate || "");
  if (subtype === "gh15" || subtype === "ghtaiwan") return date ? `GH-${date}` : "GH";
  const rawName = String(entry?.sowingName || "").trim();
  const name = /^(fresh|free|ready|sow\s*ready)$/i.test(rawName) ? "" : rawName;
  return [name, date].filter(Boolean).join(" ") || date || "SowReady";
}

async function sowingEntriesByBatch(lines) {
  const ids = [
    ...new Set(
      (lines || [])
        .map((line) => String(line?.sowingBatchId || ""))
        .filter((id) => mongoose.isValidObjectId(id))
    ),
  ];
  if (!ids.length) return new Map();
  const docs = await SowingEntry.find({ sourceBatchId: { $in: ids } })
    .select("sourceBatchId sowingName sowingDate subtypeName")
    .lean();
  return new Map(docs.map((doc) => [String(doc.sourceBatchId), doc]));
}

function adminLoadDetail(lines, plantRows, entriesByBatch = new Map()) {
  return (lines || [])
    .map((line) => {
      const row = plantRows[Number(line.plantRowIndex)] || {};
      const plant = row.plantName || "रोपे";
      const variety = row.subtypeName || "";
      const entry = entriesByBatch.get(String(line.sowingBatchId || ""));
      const shed = isGenericReadyShed(line.pollyhouse)
        ? readyPlaceLabel(line, entry)
        : line.pollyhouse || "Kondhana";
      const batch =
        isGenericReadyShed(line.pollyhouse) || isInternalReadyBatchNumber(line.batchNumber)
          ? "SOWREADY-x"
          : line.batchNumber || loadedSourceLabel(line);
      const head = [plant, variety].filter(Boolean).join(" · ");
      return `${head} · ${shed}/${batch}:${line.plants}`;
    })
    .join("\n");
}

function isInternalReadyBatchNumber(raw) {
  return /^SOWREADY-/i.test(String(raw || "").trim());
}

export async function saveDispatchLoadPhoto({ transportId, buffer }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}` };
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { reply: "❌ Photo was empty" };
  const { urls } = await appendVehicleLoadPhotos({
    dispatchId: dispatchDoc._id,
    files: [buffer],
    remarks: "WhatsApp load photo",
  });
  if (!urls.length) return { reply: `❌ Photo not saved for TID ${dispatchDoc.transportId}`, saved: false };
  const slip = await loadedVehicleSlip(dispatchDoc.transportId, "photo");
  const { lines, totalPlants } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const entries = await sowingEntriesByBatch(lines);
  scheduleAdminLoadWhatsApp(dispatchDoc, {
    plants: totalPlants,
    detail: adminLoadDetail(lines, plantRows, entries),
    photos: [{ buffer, mimetype: "image/jpeg", originalname: "load.jpg" }],
    adminsOnly: true,
  });
  const base = slip.reply || `TID ${dispatchDoc.transportId}`;
  return { reply: withPhotoSaved(base), saved: true };
}

/** Pick loaded outward lines for a कमी message. Named batch, shed, or sowing date narrows the lines. */
export function selectGapUnloadLines(loadedLines, line, qty) {
  const want = Math.max(0, Math.floor(Number(qty) || 0));
  let pool = Array.isArray(loadedLines) ? loadedLines.filter((row) => (Number(row?.plants) || 0) > 0) : [];
  if (want < 1) return { ok: false, note: "किती कमी?" };
  if (line?.batchNumber) {
    const byBatch = pool.filter((row) => batchNumbersMatch(row.batchNumber, line.batchNumber));
    if (!byBatch.length) return { ok: false, note: `❌ *${line.batchNumber}* या गाडीवर नाही` };
    pool = byBatch;
  }
  if (line?.shed) {
    const byShed = pool.filter((row) => pollyhouseMatchesFilter(row.pollyhouse, line.shed));
    if (byShed.length) pool = byShed;
  }
  const dateIsos = (line?.picks || [])
    .filter((pick) => pick?.kind === "date" && pick.dateIso)
    .map((pick) => String(pick.dateIso).slice(0, 10));
  if (dateIsos.length) {
    const byDate = pool.filter((row) =>
      dateIsos.some((iso) => datesMatchLoose(row.sowingDate, iso))
    );
    if (!byDate.length) return { ok: false, note: "❌ ती sowing या गाडीवर नाही" };
    pool = byDate;
  }
  if (!pool.length) return { ok: false, note: "❌ गाडीवर रोपे नाहीत" };
  let left = want;
  const selections = [];
  for (const row of pool) {
    if (left < 1) break;
    const take = Math.min(Math.floor(Number(row.plants) || 0), left);
    if (take < 1) continue;
    selections.push({
      secondaryOutwardId: row.secondaryOutwardId,
      batchId: row.batchId,
      plants: take,
    });
    left -= take;
  }
  if (left > 0) {
    const have = want - left;
    const name = line?.batchNumber || "या लाईन";
    return {
      ok: false,
      note: `❌ *${name}* वर *${fmt(have)}* रोपे आहेत\nतुम्ही *${fmt(want)}* कमी करत आहात`,
    };
  }
  return { ok: true, selections };
}

/** One row per shed + batch already on the vehicle. */
export function batchChoicesFromLoadedLines(lines) {
  const grouped = new Map();
  for (const line of lines || []) {
    const plants = Math.floor(Number(line?.plants) || 0);
    if (plants < 1) continue;
    const batchNumber = String(line.batchNumber || "").trim();
    const shed = String(line.pollyhouse || line.shed || "").trim();
    const key = `${batchNumber}|${shed}`;
    const row = grouped.get(key) || { batchNumber, shed, plants: 0 };
    row.plants += plants;
    grouped.set(key, row);
  }
  return [...grouped.values()].map((row) => {
    const batch = String(row.batchNumber || "").replace(/^RB\s+/i, "");
    return {
      ...row,
      label: [row.shed, batch].filter(Boolean).join(" ") || "बॅच",
    };
  });
}

export function formatGapBatchPick({ transportId, qty, choices }) {
  return [
    `TID ${transportId}`,
    `कमी करा *${fmt(qty)}*`,
    SOWING_PICK_HEADING,
    "",
    ...(choices || []).map((row, index) => `${index + 1}) ${row.label} —> *${fmt(row.plants)}*`),
    "",
    "------",
  ].join("\n");
}

function negativeGapQty(dispatchDoc, qty) {
  const asked = Math.floor(Number(qty) || 0);
  if (asked > 0) return asked;
  const gaps = (dispatchDoc?.orderDispatchDetails || [])
    .map((detail) => openPlantGap(detail))
    .filter((gap) => gap < 0);
  return gaps.length ? Math.abs(gaps[0]) : 0;
}

async function unloadGapBatch(dispatchDoc, choice, qty) {
  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const picked = selectGapUnloadLines(
    lines,
    { batchNumber: choice.batchNumber, shed: choice.shed },
    qty
  );
  if (!picked.ok) return picked.note;
  await executeSecondaryVehicleUnload({
    dispatchId: dispatchDoc._id,
    outwardSelections: picked.selections,
  });
  const unloaded = picked.selections.reduce((sum, item) => sum + (Number(item.plants) || 0), 0);
  const fresh = await Dispatch.findById(dispatchDoc._id);
  if (fresh) await consumeNegativePlantGap(fresh, unloaded);
  await writeStockLog({
    action: "gap_minus",
    qty: unloaded,
    label: choice.label,
    transportId: dispatchDoc.transportId,
    dispatchId: String(dispatchDoc._id),
    batchNumber: choice.batchNumber || "",
    shed: choice.shed || "",
    kind: "batch",
    stockChange: unloaded,
    note: "Vehicle decrease. Stock increased by the same quantity.",
  });
  return [`✅ *${fmt(unloaded)}* कमी`, `*${choice.label}*`, `स्टॉक +*${fmt(unloaded)}*`].join("\n");
}

/**
 * कमी करा + reply 1. One loaded batch is unloaded now.
 * Several batches wait for a number.
 */
export async function beginNegativeGapUnload({ transportId, qty = 0 }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { skip: true };
  const want = negativeGapQty(dispatchDoc, qty);
  if (want < 1) return { skip: true };
  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const choices = batchChoicesFromLoadedLines(lines);
  const transport = String(dispatchDoc.transportId || transportId);
  const dispatchId = String(dispatchDoc._id);
  if (!choices.length) {
    return { skip: false, reply: `TID ${transport}\nगाडीवर रोपे नाहीत`, transportId: transport, dispatchId };
  }
  if (choices.length === 1) {
    return {
      skip: false,
      done: true,
      reply: await unloadGapBatch(dispatchDoc, choices[0], want),
      transportId: transport,
      dispatchId,
    };
  }
  return {
    skip: false,
    pick: true,
    qty: want,
    choices,
    transportId: transport,
    dispatchId,
    reply: formatGapBatchPick({ transportId: transport, qty: want, choices }),
  };
}

export async function unloadGapBatchChoice({ transportId, choice, qty }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ TID ${transportId} सापडला नाही` };
  return {
    reply: await unloadGapBatch(dispatchDoc, choice, qty),
    transportId: String(dispatchDoc.transportId || transportId),
    dispatchId: String(dispatchDoc._id),
  };
}

export function formatGapAddPick({ transportId, qty, choices }) {
  return [
    `TID ${transportId}`,
    `वाढवा *${fmt(qty)}*`,
    SOWING_PICK_HEADING,
    "",
    ...(choices || []).map((row, index) => `${index + 1}) ${row.label} —> *${fmt(row.plants)}*`),
    "",
    "------",
  ].join("\n");
}

function positiveGapQty(dispatchDoc, qty) {
  const asked = Math.floor(Number(qty) || 0);
  if (asked > 0) return asked;
  const gaps = (dispatchDoc?.orderDispatchDetails || [])
    .map((detail) => openPlantGap(detail))
    .filter((gap) => gap > 0);
  return gaps.length ? gaps[0] : 0;
}

function rowForPositiveGap(dispatchDoc, plantRows, want) {
  const rows = plantRows || [];
  const exact = rows.find((row) => openPlantGap(detailOfRow(dispatchDoc, row)) === want);
  if (exact) return exact;
  return rows.find((row) => openPlantGap(detailOfRow(dispatchDoc, row)) > 0) || null;
}

function detailOfRow(dispatchDoc, row) {
  const details = dispatchDoc?.orderDispatchDetails || [];
  const orderId = String(row?.orderId || "");
  return (orderId && details.find((item) => String(item?.orderId || "") === orderId)) || details[row?.plantRowIndex] || null;
}

async function stockBatchChoices(row, want) {
  const plantId = row?.plantId;
  if (!plantId) return [];
  const subtypeId = row.subTypeId;
  let batches = await DispatchBatch.find({
    isActive: { $ne: false },
    plantCmsId: plantId,
    ...(subtypeId ? { plantSubtypeId: subtypeId } : {}),
  })
    .select("_id batchNumber")
    .lean();
  if (!batches.length && subtypeId) {
    batches = await DispatchBatch.find({ isActive: { $ne: false }, plantCmsId: plantId })
      .select("_id batchNumber")
      .lean();
  }
  if (!batches.length) return [];
  const numberOf = new Map(batches.map((batch) => [String(batch._id), String(batch.batchNumber || "")]));
  const docs = await PlantOutward.find({ batchId: { $in: batches.map((batch) => batch._id) } })
    .select("batchId secondaryInward.pollyhouse secondaryInward.availableQuantity secondaryInward.isReturn")
    .lean();
  const grouped = new Map();
  for (const doc of docs) {
    const batchNumber = numberOf.get(String(doc.batchId)) || "";
    for (const line of doc.secondaryInward || []) {
      if (line.isReturn) continue;
      const plants = Math.max(0, Math.floor(Number(line.availableQuantity) || 0));
      if (plants < 1) continue;
      const shed = String(line.pollyhouse || "").trim();
      const key = `${batchNumber}|${shed}`;
      const choice = grouped.get(key) || { kind: "batch", batchNumber, shed, plants: 0 };
      choice.plants += plants;
      grouped.set(key, choice);
    }
  }
  return [...grouped.values()]
    .filter((choice) => choice.plants >= want)
    .map((choice) => ({
      ...choice,
      label:
        [choice.shed, String(choice.batchNumber || "").replace(/^RB\s+/i, "")].filter(Boolean).join(" ") ||
        "बॅच",
    }));
}

async function sowingStockChoices(dispatchDoc, row, want) {
  let options;
  try {
    options = await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex);
  } catch {
    return [];
  }
  const choices = [];
  for (const batch of options?.batches || []) {
    const plants = Math.max(0, Math.floor(Number(batch.availablePlants ?? batch.freePlants) || 0));
    if (plants < want) continue;
    const raw = String(batch.sowDay || batch.sowingDate || "").trim();
    const dateIso = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : parseLooseSowingDate(raw) || "";
    if (!dateIso) continue;
    const day = `${Number(dateIso.slice(8))}/${Number(dateIso.slice(5, 7))}`;
    const name = String(batch.sowingName || row.subtypeName || "").trim();
    choices.push({
      kind: "sowing",
      plant: row.plantName || "",
      variety: row.subtypeName || "",
      dateIso,
      plants,
      label: `${name} ${day}`.trim(),
    });
  }
  return choices;
}

function gapAddLine(choice, row, qty) {
  if (choice.kind === "sowing") {
    return {
      plant: choice.plant || row.plantName || "",
      variety: choice.variety || row.subtypeName || "",
      qty: 0,
      picks: [{ kind: "date", dateIso: choice.dateIso, qty }],
    };
  }
  return {
    shed: choice.shed || "",
    batchNumber: choice.batchNumber || "",
    qty,
    plant: row.plantName || "",
    variety: row.subtypeName || "",
  };
}

/**
 * वाढवा + reply 2.
 * Sowing crops: same numbered सोइंग बदला list as variety+qty (1 / 1-200 3-400).
 * Banana / shed: batch pick as before.
 */
export async function beginPositiveGapLoad({ transportId, qty = 0 }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { skip: true };
  const want = positiveGapQty(dispatchDoc, qty);
  if (want < 1) return { skip: true };
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const row = rowForPositiveGap(dispatchDoc, plantRows, want);
  if (!row) return { skip: true };
  const banana =
    isBananaPlantName(row.plantName) ||
    isBananaPlantName(row.name) ||
    isBananaPlantName(row.subtypeName) ||
    !row.sowingAllowed;
  const transport = String(dispatchDoc.transportId || transportId);
  const dispatchId = String(dispatchDoc._id);

  if (!banana) {
    const crop = [row.plantName, row.subtypeName].filter(Boolean).join(" · ") || "Variety";
    const listed = await listDispatchActiveSowings({
      transportId: transport,
      plant: row.plantName || "",
      variety: row.subtypeName || "",
      needLine: `${crop} — *${fmt(want)}*`,
    });
    if (!(listed.candidates || []).length) {
      return {
        skip: false,
        reply: `TID ${transport}\nवाढवा *${fmt(want)}*\nएवढे रोपे सापडले नाहीत`,
        transportId: transport,
        dispatchId,
      };
    }
    return {
      skip: false,
      sowingMenu: {
        candidates: listed.candidates || [],
        expectedQty: want,
        plantRowIndex: row.plantRowIndex,
      },
      reply: listed.reply,
      transportId: transport,
      dispatchId: String(listed.dispatchId || dispatchId),
      qty: want,
    };
  }

  const choices = await stockBatchChoices(row, want);
  if (!choices.length) {
    return {
      skip: false,
      reply: `TID ${transport}\nवाढवा *${fmt(want)}*\nएवढे रोपे सापडले नाहीत`,
      transportId: transport,
      dispatchId,
    };
  }
  if (choices.length === 1) {
    const applied = await applyCrateFollowLoad({
      transportId: transport,
      lines: [gapAddLine(choices[0], row, want)],
    });
    if (!String(applied.reply || "").includes("❌")) {
      await writeStockLog({
        action: "gap_add",
        qty: want,
        label: choices[0].label,
        transportId: transport,
        dispatchId,
        batchNumber: choices[0].batchNumber || "",
        shed: choices[0].shed || "",
        sowingDate: choices[0].dateIso || "",
        kind: choices[0].kind || "",
        excessChange: -want,
        stockChange: -want,
        note: "Vehicle increase. Taken from excess and released onto the vehicle.",
      });
    }
    return {
      skip: false,
      done: true,
      qty: want,
      reply: `${applied.reply}\nexcess -*${fmt(want)}* released`,
      transportId: applied.transportId || transport,
      dispatchId: applied.dispatchId || dispatchId,
      plantRowPick: applied.plantRowPick || null,
    };
  }
  return {
    skip: false,
    pick: true,
    add: true,
    qty: want,
    choices,
    row: { plantName: row.plantName || "", subtypeName: row.subtypeName || "" },
    transportId: transport,
    dispatchId,
    reply: formatGapAddPick({ transportId: transport, qty: want, choices }),
  };
}

export async function loadGapBatchChoice({ transportId, choice, qty, row = {} }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ TID ${transportId} सापडला नाही` };
  const applied = await applyCrateFollowLoad({
    transportId: dispatchDoc.transportId || transportId,
    lines: [gapAddLine(choice, row, qty)],
  });
  const taken = Math.floor(Number(qty) || 0);
  if (!String(applied.reply || "").includes("❌")) {
    await writeStockLog({
      action: "gap_add",
      qty: taken,
      label: choice.label,
      transportId: dispatchDoc.transportId,
      dispatchId: String(dispatchDoc._id),
      batchNumber: choice.batchNumber || "",
      shed: choice.shed || "",
      sowingDate: choice.dateIso || "",
      kind: choice.kind || "",
      excessChange: -taken,
      stockChange: -taken,
      note: "Vehicle increase. Taken from excess and released onto the vehicle.",
    });
  }
  return {
    reply: `${applied.reply}\nexcess -*${fmt(taken)}* released`,
    transportId: applied.transportId || String(dispatchDoc.transportId || transportId),
    dispatchId: applied.dispatchId || String(dispatchDoc._id),
    plantRowPick: applied.plantRowPick || null,
  };
}

/** The only open vehicle that still has a कमी करा gap. */
export async function findSoleNegativeGap() {
  const rows = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "LOADED", "IN_TRANSIT"] },
    "orderDispatchDetails.pendingPlantDelta": { $lt: 0 },
  })
    .select("transportId orderDispatchDetails")
    .limit(8);
  const hits = [];
  for (const doc of rows) {
    for (const detail of doc.orderDispatchDetails || []) {
      const gap = openPlantGap(detail);
      if (gap < 0) hits.push({ transportId: String(doc.transportId), gap });
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

export async function findSolePositiveGap() {
  const rows = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "LOADED", "IN_TRANSIT"] },
    "orderDispatchDetails.pendingPlantDelta": { $gt: 0 },
  })
    .select("transportId orderDispatchDetails")
    .limit(8);
  const hits = [];
  for (const doc of rows) {
    for (const detail of doc.orderDispatchDetails || []) {
      const gap = openPlantGap(detail);
      if (gap > 0) hits.push({ transportId: String(doc.transportId), gap });
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

async function unloadPendingGapLine(dispatchDoc, line, qty) {
  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const picked = selectGapUnloadLines(lines, line, qty);
  if (!picked.ok) return picked.note;
  await executeSecondaryVehicleUnload({
    dispatchId: dispatchDoc._id,
    outwardSelections: picked.selections,
  });
  const unloaded = picked.selections.reduce((sum, item) => sum + (Number(item.plants) || 0), 0);
  await consumeNegativePlantGap(dispatchDoc, unloaded);
  return `✅ *${fmt(unloaded)}* कमी`;
}

export async function reduceLoadedPlants({ transportId, lines, picks }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}` };
  const selections = [];
  for (const pick of picks || []) {
    const line = (lines || [])[pick.index - 1];
    if (!line) return { reply: `❌ No line ${pick.index}` };
    const qty = Math.floor(Number(pick.qty) || 0);
    if (qty < 1) return { reply: `किती कमी? Reply ${pick.index} 500` };
    if (qty > line.plants) return { reply: `❌ लाईन ${pick.index} वर ${fmt(line.plants)} रोपे आहेत` };
    selections.push({
      secondaryOutwardId: line.secondaryOutwardId,
      batchId: line.batchId,
      plants: qty,
    });
  }
  if (!selections.length) return { reply: "Reply 1 500" };
  await executeSecondaryVehicleUnload({
    dispatchId: dispatchDoc._id,
    outwardSelections: selections,
  });
  const unloaded = selections.reduce((sum, item) => sum + (Number(item.plants) || 0), 0);
  await consumeNegativePlantGap(dispatchDoc, unloaded);
  const slip = await loadedVehicleSlip(dispatchDoc.transportId, "menu");
  const done = selections.map((item) => `${fmt(item.plants)} कमी`).join("\n");
  if (!slip.loaded) {
    return { reply: `TID ${dispatchDoc.transportId}\n${done}\nगाडी खाली आहे`, lines: [], loaded: false };
  }
  return { reply: `${done}\n\n${slip.reply}`, lines: slip.lines, loaded: true };
}

/**
 * Empty a loaded vehicle.
 * `afterReply(reply)` runs before the unload commit so WhatsApp can ack in ~1–2s.
 */
export async function emptyLoadedVehicle(transportId, { afterReply } = {}) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}` };
  const { lines, totalPlants } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id, null, {
    includeBatchNumbers: false,
  });
  if (!lines.length) {
    const reply = `TID ${dispatchDoc.transportId}\nगाडीवर रोपे नाहीत`;
    if (typeof afterReply === "function") await afterReply(reply);
    return { reply };
  }
  const freePlants = (dispatchDoc.orderDispatchDetails || []).reduce((sum, row) => {
    if (Math.floor(Number(row?.shedLoadedQuantity) || 0) < 1) return sum;
    return sum + Math.floor(Number(row?.freePlantsLoaded) || 0);
  }, 0);
  const reply = [
    `TID ${dispatchDoc.transportId}`,
    "पूर्ण गाडी खाली केली",
    `${fmt(totalPlants + freePlants)} रोपे परत`,
    freePlants > 0 ? `मोफत ${fmt(freePlants)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  if (typeof afterReply === "function") await afterReply(reply);
  await executeSecondaryVehicleUnload({
    dispatchId: dispatchDoc._id,
    dispatchDoc,
    loadedLines: lines,
    outwardSelections: lines.map((line) => ({
      secondaryOutwardId: line.secondaryOutwardId,
      batchId: line.batchId,
      plants: line.plants,
    })),
  });
  return { reply };
}

/**
 * A direct load must finish the variety. 90 when 100 is still open is rejected.
 * An order-edit gap of the same amount is the extra plants, not a short load.
 * Several varieties can be finished one after another. Each one in the message must be complete.
 */
export function incompleteVarietyLoadError(crop, need, typed, gap = 0) {
  const want = Math.max(0, Math.floor(Number(need) || 0));
  const got = Math.max(0, Math.floor(Number(typed) || 0));
  const extra = Math.floor(Number(gap) || 0);
  if (want < 1 || got < 1 || got >= want) return "";
  if (extra > 0 && got === extra) return "";
  if (extra < 0 && got === -extra) return "";
  const name = String(crop || "variety").trim() || "variety";
  return [`❌ ${name}`, `*${fmt(want)}* भरायचे होते`, `तुम्ही *${fmt(got)}* च भरले`].join("\n");
}

function explicitTypedQty(line) {
  if (line?.batchNumber && Math.floor(Number(line.qty) || 0) > 0) {
    return Math.floor(Number(line.qty) || 0);
  }
  const picks = Array.isArray(line?.picks) ? line.picks : [];
  const explicit = picks.filter((pick) => Math.floor(Number(pick?.qty) || 0) > 0);
  if (!explicit.length) return 0;
  return explicit.reduce((sum, pick) => sum + Math.floor(Number(pick.qty) || 0), 0);
}

async function shortVarietyLoadNotes(dispatchDoc, plantRows, loadedByRow, lines) {
  const grouped = new Map();
  for (const line of lines || []) {
    if (line?.crateCount != null || line?.loosePlants != null) continue;
    const typed = explicitTypedQty(line);
    if (typed < 1) continue;
    let loadLine = line;
    if (!line.plant && line.batchNumber) {
      const fromBatch = await plantRowForBatch(plantRows, line.batchNumber, {
        dispatchDoc,
        loadedByRow,
        qty: line.qty,
      });
      if (!fromBatch.ok || fromBatch.needPick) continue;
      loadLine = {
        ...line,
        plant: fromBatch.row.plantName,
        variety: fromBatch.row.subtypeName,
      };
    }
    let { row } = matchPlantRow(plantRows, loadLine);
    if (!row && !loadLine.plant) {
      const sowingRows = plantRows.filter((item) => item.sowingAllowed);
      if (sowingRows.length === 1) row = sowingRows[0];
    }
    if (!row) continue;
    const key = row.plantRowIndex;
    const current = grouped.get(key) || {
      crop: lineLabel(row, loadLine),
      need: remainingNeedForRow(dispatchDoc, row, loadedByRow),
      typed: 0,
      gap: pendingGapForRow(dispatchDoc, row),
    };
    current.typed += typed;
    grouped.set(key, current);
  }
  const notes = [];
  for (const group of grouped.values()) {
    const note = incompleteVarietyLoadError(group.crop, group.need, group.typed, group.gap);
    if (note) notes.push(note);
  }
  return notes;
}

/** A short hyphen qty is a partial load. More than the vehicle still needs is an error. */
export function sowingVarietyQtyError(items, need) {
  if (!items?.some((item) => item.explicit)) return "";
  const total = items.reduce((sum, item) => sum + (Math.floor(Number(item.qty)) || 0), 0);
  const want = Math.max(0, Math.floor(Number(need) || 0));
  if (total <= want) return "";
  const crop = String(items[0].crop || "variety").trim() || "variety";
  const wrote = items.map((item) => `${item.index}-${Math.floor(Number(item.qty)) || 0}`).join(" ");
  return [
    `❌ ${crop} चे प्रमाण जुळत नाही`,
    `गाडीला *${fmt(want)}* हवे`,
    `तुम्ही *${fmt(total)}* लिहिले — ${wrote}`,
  ].join("\n");
}

/**
 * After "Pandurang 4300", hyphen picks must add up to that qty (capped by remaining).
 * Bare "1" means all of that target from sowing #1 — no exact-sum check.
 */
export function sowingExpectedQtyError(items, expectedQty, need) {
  const asked = Math.max(0, Math.floor(Number(expectedQty) || 0));
  if (asked < 1) return "";
  if (!items?.length) return "";
  if (!items.some((item) => item.explicit)) return "";
  const rem = Math.max(0, Math.floor(Number(need) || 0));
  const target = rem > 0 ? Math.min(asked, rem) : asked;
  const total = items.reduce((sum, item) => sum + (Math.floor(Number(item.qty)) || 0), 0);
  if (total === target) return "";
  const crop = String(items[0].crop || "variety").trim() || "variety";
  const wrote = items.map((item) => `${item.index}-${Math.floor(Number(item.qty)) || 0}`).join(" ");
  return [
    `❌ ${crop} चे प्रमाण जुळत नाही`,
    `हवे *${fmt(target)}*`,
    `तुम्ही *${fmt(total)}* लिहिले — ${wrote}`,
    `उदा. 1-${target} किंवा 1-200 3-400`,
  ].join("\n");
}

/** "1 5 4 13" or "2-3000 4-500" after the sowing list. */
export async function applyNumberedSowingPicks({ transportId, candidates, picks, expectedQty = 0 }) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { reply: `❌ Transport not found: ${transportId}` };
  if (vehicleIsCancelled(dispatchDoc)) return { reply: cancelledFillReply(dispatchDoc) };
  const plantRows = await plantRowsForDispatch(dispatchDoc);
  const loadedSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
  const expected = Math.max(0, Math.floor(Number(expectedQty) || 0));
  const chosen = [];
  for (const pick of picks || []) {
    const candidate = (candidates || [])[pick.index - 1];
    if (!candidate) return { reply: `❌ No sowing number ${pick.index}` };
    const row = plantRows[Number(candidate.plantRowIndex)];
    const need = row
      ? Math.max(
          0,
          plantsOnDetail(dispatchDoc, row) - (Number(loadedSums.byRow?.get(row.plantRowIndex) || 0))
        )
      : 0;
    const asked = pick.qty == null || pick.qty === "" ? null : Math.floor(Number(pick.qty) || 0);
    let qty = 0;
    if (asked == null) {
      if (need < 1) {
        return { reply: `TID ${dispatchDoc.transportId}\n❌ Nothing left to load for that variety` };
      }
      // Bare "1" = all remaining for that variety (capped by the qty from the ask).
      qty = expected > 0 ? Math.min(need, expected) : need;
    } else {
      if (asked < 1) return { reply: `❌ Sowing ${pick.index} needs a quantity` };
      qty = asked;
    }
    chosen.push({ ...candidate, qty, explicit: asked != null });
  }
  if (!chosen.length) return { reply: "1 5 4 13\nकिंवा 2-3000 4-500" };

  const byRow = new Map();
  for (const item of chosen) {
    const list = byRow.get(item.plantRowIndex) || [];
    list.push(item);
    byRow.set(item.plantRowIndex, list);
  }
  for (const items of byRow.values()) {
    if (items.length > 1 && items.some((item) => !item.explicit)) {
      const nums = items.map((item) => item.index).join(" ");
      const sample = items.map((item, i) => `${item.index}-${i === 0 ? 300 : 500}`).join(" ");
      return {
        reply: `TID ${dispatchDoc.transportId}\n❌ ${nums} एका variety चे आहेत\nप्रमाण द्या — ${sample}`,
      };
    }
    const row = plantRows[Number(items[0].plantRowIndex)];
    const need = row
      ? Math.max(
          0,
          plantsOnDetail(dispatchDoc, row) -
            Number(loadedSums.byRow?.get(row.plantRowIndex) || 0)
        )
      : 0;
    const expectedMiss = sowingExpectedQtyError(items, expected, need);
    if (expectedMiss) return { reply: `TID ${dispatchDoc.transportId}\n${expectedMiss}` };
    const mismatch = sowingVarietyQtyError(items, need);
    if (mismatch) return { reply: `TID ${dispatchDoc.transportId}\n${mismatch}` };
  }
  const notes = [];
  for (const [plantRowIndex, items] of byRow) {
    try {
      await applyLoadLinePicks({
        dispatchDoc,
        plantRowIndex,
        picks: items,
        line: { rawLine: "sowing list" },
        orderId: items.find((item) => item.orderId)?.orderId || "",
      });
      notes.push(...items.map((item) => `✅ ${item.label} — ${fmt(item.qty)}`));
    } catch (err) {
      notes.push(`❌ ${err?.message || err}`);
    }
  }
  let fullyLoaded = false;
  if (notes.some((note) => note.startsWith("✅"))) {
    const afterSums = await sumPlantsLoadedOnDispatch(dispatchDoc._id);
    fullyLoaded = isVehicleLoadCompleteByRows(dispatchDoc, afterSums);
    void notifyAdminsOfHardeningLoad(dispatchDoc).catch((err) =>
      console.error("[WhatsApp] admin load slip failed:", err?.message || err)
    );
  }
  return {
    reply: loadReplyWithPhotoAsk(dispatchDoc.transportId, notes, {
      askPhoto: notes.some((note) => note.startsWith("✅")),
    }),
    fullyLoaded,
    transportId: String(dispatchDoc.transportId || transportId || ""),
    dispatchId: String(dispatchDoc._id),
  };
}

/** Ask for load photo only while the vehicle is still partial — not after गाडी भरली. */
function loadReplyWithPhotoAsk(transportId, notes, { askPhoto = true } = {}) {
  const lines = [`TID ${transportId}`, ...(notes || [])];
  const wantPhoto =
    askPhoto && (notes || []).some((note) => String(note).startsWith("✅"));
  if (wantPhoto) lines.push("फोटो पाठवा");
  return lines.join("\n");
}

let batchCatalog = { at: 0, rows: [] };

/** Batch names rarely change. Reuse them so every shed line does not scan the collection. */
async function activeBatchCatalog() {
  if (batchCatalog.rows.length && Date.now() - batchCatalog.at < 15000) return batchCatalog.rows;
  const rows = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber plantCmsId plantSubtypeId secondaryPlantReadyDays")
    .lean();
  batchCatalog = { at: Date.now(), rows };
  return rows;
}

async function findBatchDocForNumber(batchNumber) {
  const batches = await activeBatchCatalog();
  const matches = batches.filter((batch) => batchNumbersMatch(batch.batchNumber, batchNumber));
  if (!matches.length) return { ok: false, note: `Batch not found: ${batchNumber}` };
  if (matches.length > 1) return { ok: false, note: `Multiple batches match ${batchNumber}` };
  const batch = matches[0];
  if (!batch.plantCmsId) return { ok: false, note: `Batch ${batch.batchNumber} has no plant` };
  return { ok: true, batch };
}

function batchNumberHasPrefix(batchNumber, prefix) {
  const pref = String(prefix || "")
    .trim()
    .toUpperCase();
  const raw = String(batchNumber || "").trim();
  if (!pref || !raw) return false;
  return new RegExp(`^${pref}(?:\\s|[_-]|\\d|$)`, "i").test(raw);
}

/** Missing shed stock: list available batches with no quantity. */
export function formatAvailableBatchPickReply({ shed = "", batchNumber = "", choices = [] } = {}) {
  const named = String(batchNumber || "").trim();
  const place = String(shed || "").trim();
  const missing = [named, place ? `${place} वर नाही.` : "उपलब्ध नाही."].filter(Boolean).join(" ");
  return [
    missing,
    "उपलब्ध बॅच:",
    ...(choices || []).map((row, index) => `${index + 1}. ${row.label || row.batchNumber}`),
    "",
    "कशातून भरायचे select करा",
  ].join("\n");
}

export function formatBatchPrefixPickReply({ shed = "", prefix = "", qty = 0, choices = [] }) {
  const head = [shed, prefix, qty > 0 ? fmt(qty) : ""].filter(Boolean).join(" ");
  const pref = String(prefix || "").trim().toUpperCase() || "SB";
  return [
    head ? `*${head}*` : "बॅच निवडा",
    "कोणता बॅच?",
    "",
    ...(choices || []).map(
      (row, index) =>
        `${index + 1}) ${row.label || row.batchNumber}${
          row.plants > 0 ? ` — *${fmt(row.plants)}*` : ""
        }`
    ),
    "",
    `1 किंवा Mix / ${pref} Mix / 249`,
    "------",
  ].join("\n");
}

/**
 * Reply on the SB/RB pick list: "1", "Mix", "SB Mix", "249", "SB 249".
 */
export function resolveBatchPrefixPick(text, choices = [], prefix = "") {
  const raw = String(text || "").trim();
  if (!raw || !choices.length) return null;
  const pref = String(prefix || choices[0]?.batchNumber || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z].*$/, "") || "SB";

  const asNumber = raw.match(/^(\d+)$/);
  if (asNumber) {
    const index = parseInt(asNumber[1], 10);
    if (index >= 1 && index <= choices.length) return choices[index - 1];
  }

  const candidates = [raw];
  if (/^(?:mix|मिक्स)$/i.test(raw)) candidates.push(`${pref} Mix`, `${pref}Mix`);
  else if (/^(?:old|जुने)$/i.test(raw)) candidates.push(`${pref} Old`, `${pref}Old`);
  else if (/^\d{2,6}$/.test(raw)) candidates.push(`${pref} ${raw}`, `${pref}${raw}`, `${pref}_${raw}`);
  else if (new RegExp(`^${pref}\\s*(?:mix|मिक्स)$`, "i").test(raw)) candidates.push(`${pref} Mix`);
  else if (new RegExp(`^${pref}\\s*(?:old|जुने)$`, "i").test(raw)) candidates.push(`${pref} Old`);

  for (const cand of candidates) {
    const hit = choices.find(
      (row) =>
        batchNumbersMatch(row.batchNumber, cand) ||
        batchNumbersMatch(row.label, cand) ||
        String(row.batchNumber || "").toLowerCase() === String(cand).toLowerCase() ||
        String(row.label || "").toLowerCase() === String(cand).toLowerCase()
    );
    if (hit) return hit;
  }

  // "249" already tried with prefix; also match trailing digits on listed rows.
  const digits = raw.match(/(\d{2,6})\s*$/);
  if (digits) {
    const hit = choices.find((row) => {
      const n = String(row.batchNumber || "").match(/(\d{2,6})\s*$/);
      return n && n[1] === digits[1];
    });
    if (hit) return hit;
  }

  // Mix/Old may be missing from the list when that shed has 0 stock — still accept the name.
  if (/^(?:mix|मिक्स)$/i.test(raw) || new RegExp(`^${pref}\\s*(?:mix|मिक्स)$`, "i").test(raw)) {
    return { batchNumber: `${pref} Mix`, label: `${pref} Mix`, plants: 0 };
  }
  if (/^(?:old|जुने)$/i.test(raw) || new RegExp(`^${pref}\\s*(?:old|जुने)$`, "i").test(raw)) {
    return { batchNumber: `${pref} Old`, label: `${pref} Old`, plants: 0 };
  }
  return null;
}

/** Spoken ellipot / ellepot is the same shed label. */
export function isEllepotStockLabel(value) {
  return /ell+i?e?pot/i.test(String(value || ""));
}

/** Ready SB Cup inward label (spoken cup / कप). */
export function isCupStockLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  if (/^(?:cup|कप)$/i.test(raw)) return true;
  return /\bcup\b/i.test(raw) || /\bकप\b/.test(raw);
}

function inwardCountsForStock(line, shedName) {
  if (!line || line.isReturn) return 0;
  if (/^waste$/i.test(String(line.label || "").trim())) return 0;
  const qty = Math.max(0, Math.floor(Number(line.availableQuantity) || 0));
  if (qty < 1) return 0;
  if (shedName && !pollyhouseMatchesFilter(line.pollyhouse, shedName)) return 0;
  return qty;
}

/** Ellepot lines at this shed, counted on their own batch. SB and CB both use this stock. */
async function listEllepotBatchesAtShed(shed) {
  const shedName = String(shed || "").trim();
  const batches = await activeBatchCatalog();
  const docs = await PlantOutward.find({ batchId: { $in: batches.map((batch) => batch._id) } })
    .select(
      "batchId secondaryInward.pollyhouse secondaryInward.availableQuantity secondaryInward.isReturn secondaryInward.label secondaryInward.remarks"
    )
    .lean();
  const byBatch = new Map(docs.map((doc) => [String(doc.batchId), doc]));
  const choices = [];
  for (const batch of batches) {
    const po = byBatch.get(String(batch._id));
    let plants = 0;
    for (const line of po?.secondaryInward || []) {
      const qty = inwardCountsForStock(line, shedName);
      if (qty < 1) continue;
      const tagged = String(line.label || "").trim() || String(line.remarks || "");
      if (!isEllepotStockLabel(tagged)) continue;
      plants += qty;
    }
    if (plants < 1) continue;
    const batchNumber = String(batch.batchNumber || "").trim();
    choices.push({
      batchNumber,
      batchId: String(batch._id),
      plants,
      label: batchNumber,
    });
  }
  choices.sort((a, b) => b.plants - a.plants || String(a.batchNumber).localeCompare(String(b.batchNumber)));
  return choices;
}

/** Cup-tagged inward lines at this shed (Ready SB unload). */
async function listCupBatchesAtShed(shed) {
  const shedName = String(shed || "").trim();
  const batches = await activeBatchCatalog();
  const docs = await PlantOutward.find({ batchId: { $in: batches.map((batch) => batch._id) } })
    .select(
      "batchId secondaryInward.pollyhouse secondaryInward.availableQuantity secondaryInward.isReturn secondaryInward.label secondaryInward.remarks"
    )
    .lean();
  const byBatch = new Map(docs.map((doc) => [String(doc.batchId), doc]));
  const choices = [];
  for (const batch of batches) {
    const po = byBatch.get(String(batch._id));
    let plants = 0;
    for (const line of po?.secondaryInward || []) {
      const qty = inwardCountsForStock(line, shedName);
      if (qty < 1) continue;
      const tagged = String(line.label || "").trim() || String(line.remarks || "");
      if (!isCupStockLabel(tagged)) continue;
      plants += qty;
    }
    if (plants < 1) continue;
    const batchNumber = String(batch.batchNumber || "").trim();
    choices.push({
      batchNumber,
      batchId: String(batch._id),
      plants,
      label: batchNumber,
    });
  }
  choices.sort((a, b) => b.plants - a.plants || String(a.batchNumber).localeCompare(String(b.batchNumber)));
  return choices;
}

/**
 * Bare "SB" / "RB" on a shed line → list every matching active batch (SB Mix, SB 128, …).
 * Prefer rows with stock at the named shed; still list others with 0 at that shed.
 * SB or CB with an Ellepot label, or a quantity the prefix stock cannot cover, uses the Ellepot line.
 */
export async function listBatchesMatchingPrefix({ prefix, shed = "", stockLabel = "", qty = 0 }) {
  const pref = String(prefix || "")
    .trim()
    .toUpperCase();
  if (!isBareBatchPrefix(pref)) return [];
  const batches = await activeBatchCatalog();
  const matched = batches.filter((batch) => batchNumberHasPrefix(batch.batchNumber, pref));
  if (!matched.length) return [];
  const docs = await PlantOutward.find({ batchId: { $in: matched.map((batch) => batch._id) } })
    .select("batchId secondaryInward.pollyhouse secondaryInward.availableQuantity secondaryInward.isReturn secondaryInward.label")
    .lean();
  const byBatch = new Map(docs.map((doc) => [String(doc.batchId), doc]));
  const shedName = String(shed || "").trim();
  const choices = [];
  for (const batch of matched) {
    const po = byBatch.get(String(batch._id));
    let plants = 0;
    for (const line of po?.secondaryInward || []) {
      plants += inwardCountsForStock(line, shedName);
    }
    choices.push({
      batchNumber: String(batch.batchNumber || "").trim(),
      batchId: String(batch._id),
      plants,
      label: String(batch.batchNumber || "").trim(),
    });
  }
  choices.sort((a, b) => b.plants - a.plants || String(a.batchNumber).localeCompare(String(b.batchNumber)));
  const withStock = choices.filter((row) => row.plants > 0);
  const prefixChoices = withStock.length ? withStock : choices;
  const mixedPrefix = pref === "SB" || pref === "CB";
  if (!mixedPrefix || !shedName) return prefixChoices;

  const ellepot = await listEllepotBatchesAtShed(shedName);
  const cup = await listCupBatchesAtShed(shedName);
  if (isCupStockLabel(stockLabel)) return cup.length ? cup : prefixChoices;
  if (isEllepotStockLabel(stockLabel)) return ellepot.length ? ellepot : prefixChoices;

  const want = Math.max(0, Math.floor(Number(qty) || 0));
  const prefixCovers = withStock.some((row) => row.plants >= want);
  if (want > 0 && !prefixCovers) {
    const covering = [...cup, ...ellepot].filter((row) => row.plants >= want);
    if (covering.length === 1) return covering;
  }
  return prefixChoices;
}

/** Batches that still have plants at this shed. Waste rows stay out. */
export async function listStockedBatchesAtShed(shed) {
  const shedName = String(shed || "").trim();
  if (!shedName) return [];
  const batches = await activeBatchCatalog();
  const docs = await PlantOutward.find({ batchId: { $in: batches.map((batch) => batch._id) } })
    .select("batchId secondaryInward.pollyhouse secondaryInward.availableQuantity secondaryInward.isReturn secondaryInward.label")
    .lean();
  const byBatch = new Map(docs.map((doc) => [String(doc.batchId), doc]));
  const choices = [];
  for (const batch of batches) {
    const po = byBatch.get(String(batch._id));
    let plants = 0;
    for (const line of po?.secondaryInward || []) {
      if (line?.isReturn) continue;
      if (/^waste$/i.test(String(line?.label || "").trim())) continue;
      const qty = Math.max(0, Math.floor(Number(line.availableQuantity) || 0));
      if (qty < 1) continue;
      if (!pollyhouseMatchesFilter(line.pollyhouse, shedName)) continue;
      plants += qty;
    }
    if (plants < 1) continue;
    const batchNumber = String(batch.batchNumber || "").trim();
    choices.push({
      batchNumber,
      batchId: String(batch._id),
      plants,
      label: batchNumber,
    });
  }
  choices.sort((a, b) => b.plants - a.plants || String(a.batchNumber).localeCompare(String(b.batchNumber)));
  return choices;
}

/** Plant rows on this vehicle that belong to the batch's crop (subtype soft-match). */
function plantRowsMatchingBatch(plantRows, batch) {
  const samePlant = (plantRows || []).filter(
    (row) => String(row.plantId || "") === String(batch.plantCmsId)
  );
  if (!samePlant.length) return [];
  if (!batch.plantSubtypeId) return samePlant;
  const sameSubtype = samePlant.filter(
    (row) => String(row.subTypeId || "") === String(batch.plantSubtypeId)
  );
  return sameSubtype.length ? sameSubtype : samePlant;
}

function remainingNeedForRow(dispatchDoc, row, loadedByRow) {
  const need = plantsOnDetail(dispatchDoc, row);
  const loaded = Number(loadedByRow?.get?.(row.plantRowIndex) || 0);
  return Math.max(0, need - loaded);
}

/**
 * Which plant row a shed-load line belongs to.
 * Order plant/subtype wins when several order lines share one crop row.
 * Array index is only a fallback when the order line count matches the row count.
 */
function plantRowIndexForLoadedDetail(rows, detail, detailIndex, detailCount, plantOfOrder) {
  if (detail?.plantRowIndex != null && detail.plantRowIndex !== "") {
    const idx = Number(detail.plantRowIndex);
    if (Number.isFinite(idx)) return idx;
  }
  const meta = plantOfOrder?.get?.(String(detail?.orderId || ""));
  if (meta?.plantId) {
    const matches = [];
    rows.forEach((row, index) => {
      if (String(row.plantId || "") !== meta.plantId) return;
      const rowSub = String(row.subTypeId || "");
      const orderSub = String(meta.subTypeId || "");
      if (!rowSub || !orderSub || rowSub === orderSub) matches.push(index);
    });
    if (matches.length) return matches[0];
    return -1;
  }
  if (rows.length <= 1) return 0;
  if (detailCount === rows.length) return detailIndex;
  return rows.length ? detailIndex : -1;
}

/**
 * Shed-loaded plants per plant row. Several order lines on one Banana row
 * (no plantRowIndex) all count toward that single row — not array index i.
 * Pass order plant ids so a later papaya row is not charged with banana loads.
 */
export function loadedByRowFromDispatch(dispatchDoc, plantOfOrder = null) {
  const map = new Map();
  const rows = dispatchDoc?.plantsDetails || [];
  const details = dispatchDoc?.orderDispatchDetails || [];
  details.forEach((detail, i) => {
    const idx = plantRowIndexForLoadedDetail(rows, detail, i, details.length, plantOfOrder);
    if (!Number.isFinite(idx) || idx < 0) return;
    map.set(idx, (map.get(idx) || 0) + (Number(detail.shedLoadedQuantity) || 0));
  });
  return map;
}

async function plantOfOrdersForDispatches(dispatchDocs) {
  const ids = new Set();
  for (const doc of dispatchDocs || []) {
    for (const detail of doc?.orderDispatchDetails || []) {
      const id = String(detail?.orderId || "");
      if (mongoose.isValidObjectId(id)) ids.add(id);
    }
  }
  if (!ids.size) return new Map();
  const orders = await Order.find({ _id: { $in: [...ids] } })
    .select("plantName plantSubtype")
    .lean();
  return new Map(
    orders.map((order) => [
      String(order._id),
      { plantId: String(order.plantName || ""), subTypeId: String(order.plantSubtype || "") },
    ])
  );
}

/** Start of a calendar day in IST (Asia/Kolkata), as a UTC Date. daysAgo: 0=today, 1=yesterday. */
function startOfIstDay(daysAgo = 0, now = new Date()) {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate() - Math.max(0, Math.floor(Number(daysAgo) || 0));
  return new Date(Date.UTC(y, m, d, 0, 0, 0) - 5.5 * 60 * 60 * 1000);
}

/** Sunday 00:00 IST of the week that contains `now`. Sunday itself stays that Sunday. */
export function startOfIstSunday(now = new Date()) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
  }).format(now);
  const daysFromSunday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday] ?? 0;
  return startOfIstDay(daysFromSunday, now);
}

/**
 * WhatsApp no-D / qty match window (IST).
 * Looks from this week's Sunday, and always includes yesterday so Sunday still
 * sees Saturday's open vehicles after the week rolls forward.
 */
export function whatsappDispatchMatchSince(now = new Date()) {
  const sunday = startOfIstSunday(now);
  const yesterday = startOfIstDay(1, now);
  return sunday.getTime() <= yesterday.getTime() ? sunday : yesterday;
}

/** @deprecated Use whatsappDispatchMatchSince(). Kept so older imports still resolve. */
export const WHATSAPP_DISPATCH_MATCH_SINCE = new Date("2026-12-11T00:00:00+05:30");

/** Instant-pickup TIDs (INSTANT-5127) are never auto-matched from WhatsApp load lines. */
export function isInstantTransportId(transportId) {
  return /^INSTANT[-_]/i.test(String(transportId || "").trim());
}

/**
 * No-D auto match: find open unloaded vehicles where remaining equals WA qty.
 * Exact remaining only — vehicles created from this week's Sunday or yesterday (IST). Instant TIDs skipped.
 */
export async function findDispatchesMatchingBatchQtyExact({ batchNumber, qty }) {
  const want = Math.max(0, Math.floor(Number(qty) || 0));
  if (!batchNumber || want < 1) return { ok: false, note: "Need batch + qty", hits: [] };
  const found = await findBatchDocForNumber(batchNumber);
  if (!found.ok) return { ok: false, note: found.note, hits: [] };
  const { batch } = found;
  const plantId = String(batch.plantCmsId);
  const since = whatsappDispatchMatchSince();

  const dispatches = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "IN_TRANSIT", "LOADED"] },
    "plantsDetails.plantId": batch.plantCmsId,
    createdAt: { $gte: since },
    transportId: { $not: /^INSTANT[-_]/i },
  })
    .select("transportId vehicleNumber driverName transportStatus plantsDetails orderDispatchDetails createdAt")
    .lean();

  const hits = [];
  const [rowsByDispatch, plantOfOrder] = await Promise.all([
    plantRowsForDispatches(dispatches),
    plantOfOrdersForDispatches(dispatches),
  ]);
  for (const d of dispatches) {
    const hasPlant = (d.plantsDetails || []).some((p) => String(p.plantId || "") === plantId);
    if (!hasPlant) continue;
    const plantRows = rowsByDispatch.get(String(d._id)) || [];
    const rows = plantRowsMatchingBatch(plantRows, batch);
    if (!rows.length) continue;
    const loadedByRow = loadedByRowFromDispatch(d, plantOfOrder);
    for (const row of rows) {
      const need = plantsOnDetail(d, row);
      const remaining = remainingNeedForRow(d, row, loadedByRow);
      if (remaining <= Math.floor(need * 0.02)) continue;
      // Typed qty must equal plants still left — not original need (partial loads).
      if (remaining !== want) continue;
      hits.push({
        transportId: d.transportId,
        vehicleNumber: d.vehicleNumber || "",
        driverName: d.driverName || "",
        dispatchId: String(d._id),
        plantRowIndex: row.plantRowIndex,
        plantName: row.plantName || "",
        subtypeName: row.subtypeName || "",
        remaining,
        need,
        publicOrderCode: row.publicOrderCode || "",
      });
    }
  }
  return { ok: true, batch, hits };
}

function pendingGapForRow(dispatchDoc, row) {
  const details = dispatchDoc?.orderDispatchDetails || [];
  const orderId = String(row?.orderId || "");
  const linked =
    (orderId && details.find((item) => String(item?.orderId || "") === orderId)) ||
    details[row?.plantRowIndex];
  return openPlantGap(linked);
}

/**
 * Open vehicles whose order was edited by exactly `qty` and not yet applied.
 * Batch lines match the batch crop. Sowing lines match the variety name.
 */
export async function findDispatchesMatchingPendingGap({
  batchNumber = "",
  plant = "",
  variety = "",
  qty,
}) {
  const want = Math.max(0, Math.floor(Number(qty) || 0));
  if (want < 1) return { ok: false, hits: [] };
  let batch = null;
  if (batchNumber) {
    const found = await findBatchDocForNumber(batchNumber);
    if (found.ok) batch = found.batch;
  }
  const since = whatsappDispatchMatchSince();
  const dispatches = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "IN_TRANSIT", "LOADED"] },
    "orderDispatchDetails.pendingPlantDelta": { $ne: 0 },
    createdAt: { $gte: since },
    transportId: { $not: /^INSTANT[-_]/i },
  })
    .select("transportId vehicleNumber driverName transportStatus plantsDetails orderDispatchDetails createdAt")
    .lean();

  const hits = [];
  const rowsByDispatch = await plantRowsForDispatches(dispatches);
  for (const dispatchDoc of dispatches) {
    const plantRows = rowsByDispatch.get(String(dispatchDoc._id)) || [];
    const rows = batch ? plantRowsMatchingBatch(plantRows, batch) : plantRows;
    for (const row of rows) {
      const gap = pendingGapForRow(dispatchDoc, row);
      if (Math.abs(gap) !== want || gap === 0) continue;
      if (!batch) {
        if (plant && !namesLooseMatch(row.plantName, plant) && !namesLooseMatch(row.name, plant)) continue;
        if (
          variety &&
          !varietyLooseMatch(row.subtypeName, variety) &&
          !varietyLooseMatch(row.name, variety) &&
          !varietyLooseMatch(row.plantName, variety)
        ) {
          continue;
        }
        if (!plant && !variety) continue;
      }
      hits.push({
        transportId: dispatchDoc.transportId,
        vehicleNumber: dispatchDoc.vehicleNumber || "",
        driverName: dispatchDoc.driverName || "",
        dispatchId: String(dispatchDoc._id),
        plantRowIndex: row.plantRowIndex,
        plantName: row.plantName || "",
        subtypeName: row.subtypeName || "",
        remaining: want,
        need: want,
        direction: gap < 0 ? "minus" : "add",
        publicOrderCode: row.publicOrderCode || "",
      });
    }
  }
  return { ok: true, hits };
}

/**
 * The typed quantity must equal plants still left on that vehicle.
 * Original need alone must not match a partial load (2900 need / 2500 left ≠ 2900 typed).
 * A date only keeps the match when that sowing exists.
 */
export function varietyQtyMatchesVehicle({ remaining, need, want, dated = false, hasDateSowing = false } = {}) {
  const left = Math.max(0, Math.floor(Number(remaining) || 0));
  const full = Math.max(0, Math.floor(Number(need) || 0));
  const qty = Math.max(0, Math.floor(Number(want) || 0));
  if (full < 1 || qty < 1 || left <= Math.floor(full * 0.02)) return false;
  if (left !== qty) return false;
  if (dated) return hasDateSowing;
  return true;
}

async function sowingKeysOnDate(dateIso) {
  const iso = String(dateIso || "").slice(0, 10);
  const mm = iso.slice(5, 7);
  const dd = iso.slice(8, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return new Set();
  const day = String(Number(dd));
  const month = String(Number(mm));
  const dmy = `^0?${day}[./-]0?${month}(?:[./-]|$)`;
  const entries = await SowingEntry.find({
    isIrrelevant: { $ne: true },
    $or: [
      { sowingDate: { $regex: `^${iso}` } },
      { sowingDate: { $regex: dmy } },
      { sowDay: { $regex: `^${iso}` } },
      { sowDay: { $regex: dmy } },
    ],
  })
    .select("plantId subtypeId subtypeName sowingDate sowDay")
    .lean();
  const keys = new Set();
  for (const entry of entries) {
    if (!datesMatchLoose(entry.sowingDate || entry.sowDay, iso)) continue;
    const plantId = String(entry.plantId || "");
    const subtypeId = String(entry.subtypeId || "");
    if (plantId && subtypeId) keys.add(`${plantId}\0${subtypeId}`);
    // Pandurang orders load from GH15 sowings, and Taiwan orders from GH Taiwan.
    if (plantId && isPandurangFamily(entry.subtypeName)) keys.add(`${plantId}\0pandurang`);
    if (plantId && isTaiwanFamily(entry.subtypeName)) keys.add(`${plantId}\0taiwan`);
  }
  return keys;
}

function dateSowingFitsRow(keys, row) {
  const plantId = String(row?.plantId || "");
  const subtypeId = String(row?.subTypeId || "");
  if (plantId && subtypeId && keys.has(`${plantId}\0${subtypeId}`)) return true;
  if (plantId && isPandurangFamily(row?.subtypeName) && keys.has(`${plantId}\0pandurang`)) return true;
  if (plantId && isTaiwanFamily(row?.subtypeName) && keys.has(`${plantId}\0taiwan`)) return true;
  return false;
}

/**
 * Find open dispatches created from this week's Sunday or yesterday (IST) for a variety.
 * Remaining or full need must equal `qty`. Instant TIDs skipped.
 * With a date, that sowing must also exist. A bigger remaining quantity does not match.
 */
export async function findDispatchesMatchingVarietyQtyExact({
  plant = "",
  variety = "",
  qty,
  dateIsos = [],
}) {
  const want = Math.max(0, Math.floor(Number(qty) || 0));
  if ((!variety && !plant) || want < 1) return { ok: false, note: "Need variety + qty", hits: [] };
  const dates = [...new Set((dateIsos || []).map((d) => String(d || "").slice(0, 10)).filter(Boolean))];
  const dateKeySets = await Promise.all(dates.map((dateIso) => sowingKeysOnDate(dateIso)));
  const since = whatsappDispatchMatchSince();

  const dispatches = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "IN_TRANSIT", "LOADED"] },
    createdAt: { $gte: since },
    transportId: { $not: /^INSTANT[-_]/i },
  })
    .select("transportId vehicleNumber driverName transportStatus plantsDetails orderDispatchDetails createdAt")
    .lean();

  const hits = [];
  let sawVariety = false;
  let dateOnVariety = false;
  const [rowsByDispatch, plantOfOrder] = await Promise.all([
    plantRowsForDispatches(dispatches),
    plantOfOrdersForDispatches(dispatches),
  ]);
  for (const d of dispatches) {
    const plantRows = rowsByDispatch.get(String(d._id)) || [];
    if (!plantRows.length) continue;
    const loadedByRow = loadedByRowFromDispatch(d, plantOfOrder);
    for (const row of plantRows) {
      if (plant && !namesLooseMatch(row.plantName, plant)) continue;
      if (variety && !varietyLooseMatch(row.subtypeName, variety) && !varietyLooseMatch(row.plantName, variety)) {
        continue;
      }
      const need = plantsOnDetail(d, row);
      const remaining = remainingNeedForRow(d, row, loadedByRow);
      const hasDateSowing = dates.length > 0 && dateKeySets.every((keys) => dateSowingFitsRow(keys, row));
      if (dates.length && remaining > Math.floor(need * 0.02)) {
        sawVariety = true;
        if (hasDateSowing) dateOnVariety = true;
      }
      if (
        !varietyQtyMatchesVehicle({
          remaining,
          need,
          want,
          dated: dates.length > 0,
          hasDateSowing,
        })
      ) {
        continue;
      }
      hits.push({
        transportId: d.transportId,
        vehicleNumber: d.vehicleNumber || "",
        driverName: d.driverName || "",
        dispatchId: String(d._id),
        plantRowIndex: row.plantRowIndex,
        plantName: row.plantName || "",
        subtypeName: row.subtypeName || "",
        remaining,
        need,
        publicOrderCode: row.publicOrderCode || "",
      });
    }
  }
  return { ok: true, hits, missingDate: dates.length > 0 && sawVariety && !dateOnVariety };
}

/**
 * All open dispatches created on one IST day (dayIso YYYY-MM-DD) that still have plants left to load.
 */
export async function listRemainingDispatchesForDay({ dayIso }) {
  const start = new Date(`${dayIso}T00:00:00+05:30`);
  if (!dayIso || Number.isNaN(start.getTime())) return { ok: false, rows: [] };
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

  const dispatches = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: { $in: ["PENDING", "IN_TRANSIT", "LOADED"] },
    createdAt: { $gte: start, $lt: end },
  })
    .select("transportId transportStatus plantsDetails orderDispatchDetails createdAt")
    .sort({ createdAt: 1 })
    .lean();

  const rows = [];
  const [rowsByDispatch, plantOfOrder] = await Promise.all([
    plantRowsForDispatches(dispatches),
    plantOfOrdersForDispatches(dispatches),
  ]);
  for (const d of dispatches) {
    const plantRows = rowsByDispatch.get(String(d._id)) || [];
    const loadedByRow = loadedByRowFromDispatch(d, plantOfOrder);
    const crops = [];
    let totalRemaining = 0;
    for (const row of plantRows) {
      const need = plantsOnDetail(d, row);
      const remaining = remainingNeedForRow(d, row, loadedByRow);
      if (remaining <= Math.floor(need * 0.02)) continue;
      totalRemaining += remaining;
      crops.push({
        plantName: row.plantName || "",
        subtypeName: row.subtypeName || "",
        remaining,
        need,
      });
    }
    if (!crops.length) continue;
    const orderCode = plantRows.find((r) => r.publicOrderCode)?.publicOrderCode || "";
    rows.push({
      transportId: d.transportId,
      publicOrderCode: orderCode,
      transportStatus: d.transportStatus,
      crops,
      totalRemaining,
    });
  }
  return { ok: true, rows };
}

export function formatRemainingDispatchesReply(dayIso, rows) {
  const [y, m, d] = String(dayIso || "").split("-");
  const title = `📋 बाकी डिस्पॅच — ${d}/${m}/${y}`;
  if (!rows.length) return `${title}\nकोणतीही बाकी गाडी नाही.`;
  const total = rows.reduce((s, r) => s + r.totalRemaining, 0);
  const lines = rows.map((r, i) => {
    const ord = r.publicOrderCode ? ` #${r.publicOrderCode}` : "";
    const crop = r.crops
      .map((c) => `   ${[c.plantName, c.subtypeName].filter(Boolean).join(" · ")} — बाकी ${fmt(c.remaining)} / ${fmt(c.need)}`)
      .join("\n");
    return `${i + 1}) TID ${r.transportId}${ord} (${r.transportStatus})\n${crop}`;
  });
  return [title, `गाड्या: ${rows.length} · एकूण बाकी: ${fmt(total)}`, ...lines].join("\n");
}

export function formatDispatchQtyPickList(title, shed, qty, hits) {
  const head = [String(title || "").trim(), shed ? `· ${shed}` : "", qty > 0 ? `— *${fmt(qty)}*` : ""]
    .filter(Boolean)
    .join(" ");
  const lines = [
    head || "गाडी निवडा",
    "कोणती गाडी?",
    "",
  ];
  (hits || []).forEach((h, i) => {
    const crop = [h.plantName, h.subtypeName].filter(Boolean).join(" · ");
    const ord = h.publicOrderCode ? ` #${h.publicOrderCode}` : "";
    const vehicle = String(h.vehicleNumber || "").trim();
    const vehicleBit = vehicle ? ` *${vehicle}*` : "";
    // Saved as "Kiran Barela (7558391080)" — the list only needs the name.
    const driver = String(h.driverName || "").replace(/\s*\(\+?[\d\s-]+\)\s*$/, "").trim();
    const driverBit = driver ? ` · ${driver}` : "";
    lines.push(
      `${i + 1}) TID ${h.transportId}${ord}${vehicleBit}${driverBit} — ${crop || "Order"} — बाकी *${fmt(h.remaining)}*`
    );
  });
  lines.push("");
  lines.push("1 किंवा TID 1536");
  lines.push("------");
  return lines.join("\n");
}

/** Reply on multi-vehicle list: "1", "1536", "TID 1536". */
export function resolveDispatchQtyPick(text, hits = []) {
  const raw = String(text || "").trim();
  if (!raw || !hits.length) return null;
  const asIndex = raw.match(/^(\d+)$/);
  if (asIndex) {
    const index = parseInt(asIndex[1], 10);
    if (index >= 1 && index <= hits.length) return hits[index - 1];
  }
  const tid = raw.match(/^(?:TID\s*)?#?([A-Za-z0-9][A-Za-z0-9_\-./]*)$/i);
  if (tid) {
    const want = String(tid[1] || "").trim();
    const hit = hits.find((row) => String(row.transportId || "") === want);
    if (hit) return hit;
  }
  return null;
}

/**
 * Prefer the order whose remaining dispatch qty equals the WA qty.
 * If several match, caller shows a 1/2/3 list.
 */
function selectPlantRowByDispatchQty(rows, dispatchDoc, loadedByRow, qty) {
  const want = Math.max(0, Math.floor(Number(qty) || 0));
  const open = (rows || [])
    .map((row) => ({
      row,
      remaining: remainingNeedForRow(dispatchDoc, row, loadedByRow),
      need: plantsOnDetail(dispatchDoc, row),
    }))
    .filter((item) => item.remaining > Math.floor(item.need * 0.02));

  if (!open.length) {
    return { ok: false, note: "Batch crop is not open on this vehicle (already loaded or missing)" };
  }

  const exact =
    want > 0 ? open.filter((item) => item.remaining === want || item.need === want) : [];
  const pool = exact.length ? exact : want > 0 ? open.filter((item) => item.remaining >= want) : open;

  if (!pool.length) {
    const shown = open
      .map((item) => `${item.row.plantName || ""} ${item.row.subtypeName || ""} — बाकी ${fmt(item.remaining)}`.trim())
      .join("; ");
    return {
      ok: false,
      note: `Qty ${fmt(want)} does not match any open line (${shown || "none"})`,
    };
  }
  if (pool.length === 1) {
    return { ok: true, row: pool[0].row, remaining: pool[0].remaining };
  }
  return {
    ok: false,
    needPick: true,
    candidates: pool.map((item) => ({
      plantRowIndex: item.row.plantRowIndex,
      plantName: item.row.plantName || "",
      subtypeName: item.row.subtypeName || "",
      remaining: item.remaining,
      need: item.need,
      orderId: item.row.orderId || item.row.orderObjectId || "",
      publicOrderCode: item.row.publicOrderCode || item.row.orderCode || "",
    })),
  };
}

function formatPlantRowPickList(transportId, batchNumber, shed, qty, candidates) {
  const lines = [
    `TID ${transportId}`,
    `Batch ${batchNumber}${shed ? ` · ${shed}` : ""} — ${fmt(qty)}`,
    "एकापेक्षा जास्त ऑर्डर जुळल्या — नंबर reply करा:",
  ];
  (candidates || []).forEach((c, i) => {
    const crop = [c.plantName, c.subtypeName].filter(Boolean).join(" · ");
    const ord = c.publicOrderCode ? ` #${c.publicOrderCode}` : "";
    lines.push(`${i + 1}) ${crop || "Order"}${ord} — बाकी ${fmt(c.remaining)}`);
  });
  return lines.join("\n");
}

async function plantRowForBatch(plantRows, batchNumber, opts = {}) {
  const found = await findBatchDocForNumber(batchNumber);
  if (!found.ok) return found;
  const { batch } = found;
  const rows = plantRowsMatchingBatch(plantRows, batch);
  if (!rows.length) {
    return { ok: false, note: `Batch ${batch.batchNumber} is not on this vehicle` };
  }
  if (rows.length === 1 && !(opts.qty > 0 && opts.dispatchDoc)) {
    return { ok: true, batch, row: rows[0] };
  }
  if (opts.dispatchDoc) {
    const picked = selectPlantRowByDispatchQty(
      rows,
      opts.dispatchDoc,
      opts.loadedByRow || new Map(),
      opts.qty
    );
    if (picked.needPick) {
      return { ok: false, needPick: true, batch, candidates: picked.candidates };
    }
    if (!picked.ok) return { ok: false, note: picked.note, batch };
    return { ok: true, batch, row: picked.row, remaining: picked.remaining };
  }
  if (rows.length !== 1) {
    return {
      ok: false,
      needPick: true,
      batch,
      candidates: rows.map((row) => ({
        plantRowIndex: row.plantRowIndex,
        plantName: row.plantName || "",
        subtypeName: row.subtypeName || "",
        remaining: 0,
        need: 0,
      })),
    };
  }
  return { ok: true, batch, row: rows[0] };
}

function matchPlantRow(rows, line) {
  const plant = String(line?.plant || "").trim();
  const variety = String(line?.variety || "").trim();
  const hits = (rows || []).filter((row) => {
    const plantOk = !plant || namesLooseMatch(row.plantName, plant) || namesLooseMatch(row.name, plant);
    const varietyOk =
      !variety || varietyLooseMatch(row.subtypeName, variety) || varietyLooseMatch(row.name, variety);
    return plantOk && varietyOk;
  });
  if (hits.length === 1) return { row: hits[0], candidates: hits };
  if (!hits.length && plant) {
    const byPlant = (rows || []).filter((row) => namesLooseMatch(row.plantName, plant));
    return { row: byPlant.length === 1 ? byPlant[0] : null, candidates: byPlant };
  }
  return { row: null, candidates: hits };
}

function filterBatchesForLine(batches, line) {
  let list = [...(batches || [])];
  if (line.dateIso) {
    const dated = list.filter(
      (b) =>
        datesMatchLoose(b.sowingDate, line.dateIso) ||
        datesMatchLoose(b.outDate, line.dateIso) ||
        datesMatchLoose(b.plantReadyDate, line.dateIso)
    );
    if (dated.length) list = dated;
  }
  if (line.nameHint === "fresh") {
    const fresh = list.filter((b) => /^fresh\b/i.test(String(b.sowingName || "")));
    if (fresh.length) list = fresh;
  } else if (line.nameHint === "cup") {
    const cup = list.filter((b) => isCupSowingName(b.sowingName));
    if (cup.length) list = cup;
  } else if (line.nameHint === "old") {
    const old = list.filter(
      (b) => b.oldBatch || /old|june|जुन/i.test(String(b.sowingName || ""))
    );
    if (old.length) list = old;
  } else if (line.nameHint) {
    const hinted = list.filter(
      (b) =>
        varietyLooseMatch(b.sowingName, line.nameHint) ||
        varietyLooseMatch(line.nameHint, b.sowingName) ||
        norm(b.sowingName).includes(norm(line.nameHint)) ||
        norm(line.nameHint).includes(norm(b.sowingName))
    );
    if (hinted.length) list = hinted;
  }
  if (line.shed) {
    const shed = list.filter(
      (b) => !b.shedName || pollyhouseMatchesFilter(b.shedName, line.shed) || norm(b.shedName).includes(norm(line.shed))
    );
    if (shed.length) list = shed;
  }
  if (line.variety) {
    const named = list.filter(
      (b) =>
        varietyLooseMatch(b.sowingName, line.variety) ||
        (b.sowingName && norm(line.variety).includes(norm(b.sowingName)))
    );
    if (named.length) list = named;
  }
  return list;
}

function pickOrderId(options, plantsNeeded) {
  const orders = options?.orders || [];
  const withRem = orders
    .map((o) => ({
      orderId: String(o.orderId || ""),
      rem: Math.max(0, Number(o.remainingOnVehicle) || 0),
    }))
    .filter((o) => o.orderId && o.rem > 0)
    .sort((a, b) => b.rem - a.rem);
  if (!withRem.length) return orders[0]?.orderId ? String(orders[0].orderId) : "";
  // Prefer an order that can take the full amount, else largest remaining
  const full = withRem.find((o) => o.rem >= plantsNeeded);
  return (full || withRem[0]).orderId;
}

/**
 * Build candidate list for WA ask prompt.
 */
export function buildSowingAskText(line, candidates, needQty) {
  const header = `⏳ ${line.plant} ${line.variety || ""} — कोणती sowing?`.replace(/\s+/g, " ").trim();
  const rows = candidates.map((c, i) => {
    const avail = Number(c.availablePlants ?? c.freePlants) || 0;
    return `${i + 1}) ${c.label || labelSowing(c)} — ${fmt(avail)}`;
  });
  return [
    header,
    ...rows,
    `Need ${fmt(needQty)}.`,
    `Reply: 2`,
    `or multi: 1 4000 2 3200`,
  ].join("\n");
}

async function applySowSelections({ dispatchId, plantRowIndex, selections, remarks }) {
  if (!selections.length) throw new Error("No sow selections");
  return executeSowBatchVehicleLoad({
    dispatchId,
    plantRowIndex,
    sowBatchSelections: selections,
    remarks: remarks || "WhatsApp hardening load",
    deferAdminWhatsApp: true,
  });
}

/**
 * Resolve one LOAD line. Returns { status, ask?, applied?, note?, candidates? }
 */
export async function resolveLoadLine(dispatchDoc, plantRows, line) {
  const { row, candidates: rowCandidates } = matchPlantRow(plantRows, line);
  if (!row) {
    return {
      status: "ask_or_pending",
      note: rowCandidates.length
        ? "Multiple plant rows match"
        : `Plant row not found for ${line.plant} ${line.variety || ""}`,
      candidates: rowCandidates.map((r, i) => ({
        index: i + 1,
        label: `${r.plantName} / ${r.subtypeName}`,
        plantRowIndex: r.plantRowIndex,
        availablePlants: r.quantity,
      })),
    };
  }

  const banana =
    isBananaPlantName(row.plantName) ||
    isBananaPlantName(line.plant) ||
    (!row.sowingAllowed && isBananaPlantName(line.plant));

  // Banana / shed path — batch number is required.
  if (banana || (!row.sowingAllowed && line.batchNumber)) {
    if (!line.batchNumber) {
      return {
        status: "pending",
        note: "Banana/shed load needs Batch number (e.g. Batch RB_1601)",
        plantRowIndex: row.plantRowIndex,
        candidates: [],
      };
    }
    return applyBananaOrShedLoad({ dispatchDoc, row, line });
  }

  if (!row.sowingAllowed) {
    return {
      status: "pending",
      note: "Shed-stock load from WhatsApp needs ERP approval (non-sowing crop) — include Batch number",
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }

  const options = await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex);
  const batches = filterBatchesForLine(options.batches || [], line).map((b) => ({
    ...b,
    label: labelSowing(b),
  }));

  if (!batches.length) {
    return {
      status: "pending",
      note: `No available sowing for ${line.plant} ${line.variety || ""} ${line.dateIso || ""}`.trim(),
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }

  // Exact: one batch covers qty
  if (batches.length === 1) {
    const b = batches[0];
    const orderId = pickOrderId(options, line.qty);
    if (!orderId) {
      return { status: "pending", note: "No order remaining on this plant row", plantRowIndex: row.plantRowIndex };
    }
    const result = await applySowSelections({
      dispatchId: dispatchDoc._id,
      plantRowIndex: row.plantRowIndex,
      selections: [{ orderId, batchId: b.batchId, plants: line.qty }],
      remarks: `WA LOAD ${line.rawLine}`,
    });
    return {
      status: "applied",
      plantRowIndex: row.plantRowIndex,
      applied: [{ batchId: b.batchId, orderId, plants: line.qty, label: b.label }],
      result,
      touchedBatchIds: [b.batchId],
    };
  }

  // Multiple — need ask (or date should have narrowed to one)
  return {
    status: "ask",
    ask: true,
    plantRowIndex: row.plantRowIndex,
    note: "Multiple sowings — pick one or multi",
    candidates: batches.map((x, i) => ({
      index: i + 1,
      label: x.label,
      batchId: x.batchId,
      sowingDate: x.sowingDate || "",
      sowingName: x.sowingName || "",
      availablePlants: Number(x.availablePlants ?? x.freePlants) || 0,
      plantRowIndex: row.plantRowIndex,
      orderId: pickOrderId(options, line.qty),
    })),
    optionsOrderId: pickOrderId(options, line.qty),
  };
}

/**
 * Apply user sow picks to a previously asked line.
 */
export async function applyLoadLinePicks({ dispatchDoc, plantRowIndex, picks, line, orderId }) {
  const options = await listSowBatchOptionsForDispatch(dispatchDoc._id, plantRowIndex);
  const expanded = expandSelectionsAcrossOrders(
    (picks || []).map((p) => ({
      orderId: p.orderId || orderId,
      batchId: p.batchId,
      plants: p.qty,
    })),
    options
  );
  if (!expanded.ok) throw new Error(expanded.note || "No sow selections");
  const result = await applySowSelections({
    dispatchId: dispatchDoc._id,
    plantRowIndex,
    selections: expanded.selections,
    remarks: `WA LOAD pick ${line?.rawLine || ""}`,
  });
  return {
    status: "applied",
    applied: picks.map((p) => ({
      batchId: p.batchId,
      orderId: p.orderId || orderId,
      plants: p.qty,
      label: p.label || "",
    })),
    result,
    touchedBatchIds: picks.map((p) => p.batchId),
  };
}

const KONDHANA_POLLYHOUSE = "Kondhana (कोंढाणा) (23)";
const RB_MIX_BATCH = "RB Mix";

function isRbMixBatch(batchNumber) {
  return batchNumbersMatch(batchNumber, RB_MIX_BATCH);
}

/**
 * RB Mix may go negative only on Kondhana.
 * A named shed such as पुरंदर is never rewritten to Kondhana.
 * No shed named → Kondhana, same as before.
 */
export function rbMixUsesKondhanaBucket(batchNumber, shed) {
  if (!isRbMixBatch(batchNumber)) return false;
  const named = String(shed || "").trim().toLowerCase();
  if (!named) return true;
  return named.includes("kondh") || named.includes("कोंढ");
}

function shedReplyName(raw) {
  const text = String(raw || "").trim();
  const marathi = text.match(/\(([^)]*[\u0900-\u097F][^)]*)\)/);
  if (marathi) return marathi[1].trim();
  return text.replace(/\s*\([^)]*\)/g, "").trim();
}

/**
 * RB Mix has no Kondhana stock. Keep one Kondhana line that may go negative.
 * Other batches are unchanged.
 */
async function ensureRbMixKondhanaInward(batchId) {
  const po = await PlantOutward.findOne({ batchId }).select("secondaryInward").lean();
  if (!po) return null;
  const existing = (po.secondaryInward || []).find(
    (si) =>
      !si?.oldStock &&
      (pollyhouseMatchesFilter(si.pollyhouse, "Kondhana") ||
        pollyhouseMatchesFilter(si.pollyhouse, "कोंढाणा"))
  );
  if (existing) {
    if (!existing.allowNegativeStock) {
      await PlantOutward.updateOne(
        { batchId, "secondaryInward._id": existing._id },
        {
          $set: {
            "secondaryInward.$.allowNegativeStock": true,
            "secondaryInward.$.readinessBypassAt": existing.readinessBypassAt || new Date(),
            "secondaryInward.$.readinessBypassReason":
              existing.readinessBypassReason || "RB Mix Kondhana — negative stock allowed",
          },
        }
      );
    }
    return String(existing._id);
  }

  const now = new Date();
  const updated = await PlantOutward.findOneAndUpdate(
    { batchId },
    {
      $push: {
        secondaryInward: {
          secondaryInwardDate: now,
          numberOfBottles: 1,
          size: "R1",
          cavity: 126,
          numberOfTrays: 1,
          totalQuantity: 0,
          availableQuantity: 0,
          allowNegativeStock: true,
          pollyhouse: KONDHANA_POLLYHOUSE,
          laboursEngaged: 1,
          transferStatus: "available",
          dateOfDispatch: now,
          expectedReadyDate: now,
          readinessBypassAt: now,
          readinessBypassReason: "RB Mix Kondhana — negative stock allowed",
          slotStockSyncedPlants: 0,
        },
      },
    },
    { new: true }
  );
  const line = (updated?.secondaryInward || []).find((si) => si.allowNegativeStock && !si.oldStock);
  return line?._id ? String(line._id) : null;
}

async function suggestionsForPickedInwards(ids) {
  const wanted = new Set((ids || []).map((id) => String(id || "").trim()).filter(Boolean));
  if (!wanted.size) return { suggestions: [] };
  const oids = [...wanted]
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  const pos = await PlantOutward.find({ "secondaryInward._id": { $in: oids } })
    .select("batchId secondaryInward")
    .lean();
  const batchIds = [...new Set(pos.map((p) => String(p.batchId)).filter(Boolean))];
  const batches = batchIds.length
    ? await DispatchBatch.find({
        _id: { $in: batchIds.filter((id) => mongoose.isValidObjectId(id)) },
      })
        .select("_id batchNumber secondaryPlantReadyDays")
        .lean()
    : [];
  const batchMap = new Map(batches.map((b) => [String(b._id), b]));
  const todayStart = moment().startOf("day");
  const suggestions = [];
  for (const po of pos) {
    const batch = batchMap.get(String(po.batchId));
    for (const si of po.secondaryInward || []) {
      if (!si || si.oldStock || !wanted.has(String(si._id))) continue;
      const negative = Boolean(si.allowNegativeStock);
      const raw = Math.trunc(Number(si.availableQuantity) || 0);
      if (!negative && raw < 1) continue;
      if (!negative && (si.transferStatus || "available") === "fully_transferred") continue;
      const secDays = Number(batch?.secondaryPlantReadyDays) || 0;
      const elig = computeSecondaryDispatchEligibility(si, secDays, todayStart);
      suggestions.push({
        secondaryInwardId: String(si._id),
        batchId: String(po.batchId),
        batchNumber: batch?.batchNumber || "",
        remainingPlants: negative ? raw : Math.max(0, raw),
        availableQuantity: negative ? raw : Math.max(0, raw),
        // WA shed load must not block on calendar readiness.
        dispatchEligible: true,
        allowNegativeStock: negative,
        cavity: si.cavity,
        size: si.size || "R1",
        pollyhouse: si.pollyhouse || "",
        numberOfBottles: si.numberOfBottles,
        numberOfTrays: si.numberOfTrays,
      });
    }
  }
  return { suggestions };
}

/**
 * Fill from shed lines that still have plants. The rest stays on the line
 * marked allowNegativeStock, so a mix batch can go below zero.
 */
/** Spoken label "10 cav" matches stock label "10 cav gattu". */
export function stockLabelMatches(spoken, stored) {
  const normLabel = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/ell+i?e?pot/g, "ellepot")
      .replace(/[^a-z0-9\u0900-\u097f]+/g, " ")
      .trim();
  const a = normLabel(spoken);
  const b = normLabel(stored);
  if (!a || !b) return false;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  const spokenTokens = a.split(/\s+/).filter(Boolean);
  const storedTokens = b.split(/\s+/).filter(Boolean);
  return spokenTokens.every((token) =>
    storedTokens.some((part) => part === token || part.includes(token) || token.includes(part))
  );
}

export function allocateShedInwardQty(inwards, qty) {
  let left = Math.max(0, Math.floor(Number(qty) || 0));
  const selections = [];
  for (const si of inwards || []) {
    if (left < 1) break;
    const have = Math.floor(Number(si.plants) || 0);
    if (have < 1) continue;
    const take = Math.min(left, have);
    selections.push({
      secondaryInwardId: si.secondaryInwardId,
      batchId: si.batchId,
      plants: take,
    });
    left -= take;
  }
  if (left > 0) {
    const host = (inwards || []).find((si) => si.allowNegativeStock);
    if (host) {
      const existing = selections.find((sel) => sel.secondaryInwardId === host.secondaryInwardId);
      if (existing) {
        existing.plants += left;
        existing.allowNegativeStock = true;
      } else {
        selections.push({
          secondaryInwardId: host.secondaryInwardId,
          batchId: host.batchId,
          plants: left,
          allowNegativeStock: true,
        });
      }
      left = 0;
    }
  }
  return { selections, short: left };
}

/**
 * Banana / shed LOAD using DispatchBatch number + shed inward.
 */
async function applyBananaOrShedLoad({ dispatchDoc, row, line }) {
  // Match RB_1601 / RB 1601 / rb-1601 / 1601 (default RB) case-insensitively.
  const batches = await activeBatchCatalog();
  const matched = batches.filter((b) => batchNumbersMatch(b.batchNumber, line.batchNumber));
  if (!matched.length) {
    return {
      status: "pending",
      note: `Batch not found: ${line.batchNumber}`,
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }
  if (matched.length > 1) {
    return {
      status: "ask",
      ask: true,
      note: "Multiple batches match that number",
      plantRowIndex: row.plantRowIndex,
      candidates: matched.map((b, i) => ({
        index: i + 1,
        label: `Batch ${b.batchNumber}`,
        batchId: String(b._id),
        availablePlants: 0,
        plantRowIndex: row.plantRowIndex,
      })),
    };
  }

  const batchId = matched[0]._id;
  const negativeBatch = rbMixUsesKondhanaBucket(matched[0].batchNumber, line.shed);
  if (negativeBatch) {
    const inwardId = await ensureRbMixKondhanaInward(batchId);
    if (!inwardId) {
      return {
        status: "pending",
        note: `No plant outward for batch ${line.batchNumber}`,
        plantRowIndex: row.plantRowIndex,
      };
    }
    const result = await executeSecondaryVehicleLoad({
      dispatchId: dispatchDoc._id,
      plantRowIndex: row.plantRowIndex,
      inwardSelections: [
        {
          secondaryInwardId: inwardId,
          batchId: String(batchId),
          plants: line.qty,
          allowNegativeStock: true,
        },
      ],
      shedLoads: [{ pollyhouse: KONDHANA_POLLYHOUSE, plants: line.qty }],
      directShedLoad: true,
      remarks: `WA LOAD banana/shed ${line.rawLine}`,
      deferAdminWhatsApp: true,
      collectSuggestionsByIdsFn: suggestionsForPickedInwards,
    });
    return {
      status: "applied",
      plantRowIndex: row.plantRowIndex,
      applied: [
        {
          batchId: String(batchId),
          plants: line.qty,
          label: `Batch ${matched[0].batchNumber} · कोंढाणा`,
          shed: "कोंढाणा",
        },
      ],
      result,
      touchedBatchIds: [],
    };
  }

  const po = await PlantOutward.findOne({ batchId }).lean();
  if (!po) {
    return {
      status: "pending",
      note: `No plant outward for batch ${line.batchNumber}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  const secDays = Number(matched[0].secondaryPlantReadyDays) || 0;
  const todayStart = moment().startOf("day");
  let inwards = (po.secondaryInward || [])
    .filter(Boolean)
    .map((si) => {
      const negative = Boolean(si.allowNegativeStock);
      const raw = Math.trunc(Number(si.availableQuantity) || 0);
      const elig = computeSecondaryDispatchEligibility(si, secDays, todayStart);
      return {
        secondaryInwardId: String(si._id),
        batchId: String(batchId),
        plants: negative ? raw : Math.max(0, raw),
        allowNegativeStock: negative,
        pollyhouse: si.pollyhouse || "",
        label: String(si.label || "").trim(),
        dispatchEligible: Boolean(elig.dispatchEligible),
        inwardMs: moment(si.secondaryInwardDate || 0).valueOf(),
      };
    })
    .filter(
      (si) =>
        (si.plants > 0 || si.allowNegativeStock) &&
        (!line.shed || pollyhouseMatchesFilter(si.pollyhouse, line.shed))
    )
    // Ready first, then oldest inward — never drop not-ready stock.
    .sort((a, b) => {
      if (a.dispatchEligible !== b.dispatchEligible) return a.dispatchEligible ? -1 : 1;
      return a.inwardMs - b.inwardMs;
    });

  const spokenLabel = String(line.stockLabel || "").trim();
  if (spokenLabel && inwards.length) {
    const labeled = inwards.filter((si) => stockLabelMatches(spokenLabel, si.label));
    if (labeled.length) inwards = labeled;
    else {
      const labels = [...new Set(inwards.map((si) => si.label).filter(Boolean))];
      if (labels.length > 1) {
        return {
          status: "pending",
          note: `${String(line.shed || "या शेड").trim()} वर Batch ${matched[0].batchNumber} चे लेबल:\n${labels
            .map((label, index) => `${index + 1}) ${label}`)
            .join("\n")}`,
          plantRowIndex: row.plantRowIndex,
        };
      }
    }
  }

  const batchLabel = matched[0].batchNumber || line.batchNumber;
  if (!inwards.length) {
    const named = String(line.shed || "").trim();
    const shedLines = named
      ? (po.secondaryInward || []).filter(
          (si) => si && pollyhouseMatchesFilter(si.pollyhouse, named)
        )
      : [];
    const shedQty = shedLines.reduce(
      (sum, si) => sum + Math.max(0, Math.trunc(Number(si.availableQuantity) || 0)),
      0
    );
    const byShed = new Map();
    for (const si of po.secondaryInward || []) {
      if (!si) continue;
      const q = Math.max(0, Math.floor(Number(si?.availableQuantity) || 0));
      if (q < 1) continue;
      const ph = String(si?.pollyhouse || "").trim() || "Unknown shed";
      byShed.set(ph, (byShed.get(ph) || 0) + q);
    }
    const hint = byShed.size
      ? `\nAvailable sheds:\n${[...byShed.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([ph, q]) => `• ${ph} — ${fmt(q)}`)
          .join("\n")}`
      : "";
    const note = named && shedLines.length
      ? `${named} वर Batch ${batchLabel} च्या ${fmt(shedQty)} रोपे आहेत — ${fmt(line.qty)} भरले नाहीत`
      : named
        ? `${named} वर Batch ${batchLabel} नाही — load नाही झाला`
        : `No available shed stock for batch ${batchLabel}`;
    return {
      status: "pending",
      note: `${note}${hint}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  const allocated = allocateShedInwardQty(inwards, line.qty);
  const inwardSelections = allocated.selections;
  const left = allocated.short;
  if (left > 0) {
    return {
      status: "pending",
      note: `Only ${line.qty - left} available on batch ${batchLabel} at ${line.shed}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  const bookedShed = [
    ...new Set(
      inwardSelections
        .map((sel) => shedReplyName(inwards.find((si) => si.secondaryInwardId === sel.secondaryInwardId)?.pollyhouse))
        .filter(Boolean)
    ),
  ].join(", ");
  const result = await executeSecondaryVehicleLoad({
    dispatchId: dispatchDoc._id,
    plantRowIndex: row.plantRowIndex,
    inwardSelections,
    shedLoads: [{ pollyhouse: inwards[0].pollyhouse || line.shed, plants: line.qty }],
    directShedLoad: true,
    remarks: `WA LOAD banana/shed ${line.rawLine}`,
    deferAdminWhatsApp: true,
    collectSuggestionsByIdsFn: suggestionsForPickedInwards,
  });

  return {
    status: "applied",
    plantRowIndex: row.plantRowIndex,
    applied: [
      {
        batchId: String(batchId),
        plants: line.qty,
        label: `Batch ${matched[0].batchNumber}${bookedShed ? ` · ${bookedShed}` : ""}`,
        shed: bookedShed,
      },
    ],
    result,
    touchedBatchIds: [],
  };
}

async function resolveReturnLine(dispatchDoc, line) {
  const { lines: loaded } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const shed = line.shed;
  let matches = [...(loaded || [])];

  // Prefer sowing / SOW_READY lines — return adds back to sowing, not a new shed batch.
  const sowLines = matches.filter(
    (l) =>
      l.sowingBatchId ||
      String(l.stockSource || "").toUpperCase() === "SOW_READY" ||
      l.sowBucket
  );
  if (sowLines.length) matches = sowLines;

  if (line.dateIso) {
    matches = matches.filter(
      (l) =>
        datesMatchLoose(l.sowingDate, line.dateIso) ||
        datesMatchLoose(l.sowReadyPlantReadyDate, line.dateIso)
    );
  }
  if (line.batchNumber) {
    matches = matches.filter((l) => batchNumbersMatch(l.batchNumber, line.batchNumber));
  }

  if (line.plant || line.variety) {
    const enriched = [];
    for (const l of matches) {
      let plantName = "";
      let subtypeName = "";
      if (l.sowingBatchId && mongoose.isValidObjectId(l.sowingBatchId)) {
        const entry = await SowingEntry.findOne({ sourceBatchId: l.sowingBatchId })
          .select("plantName subtypeName")
          .lean();
        plantName = entry?.plantName || "";
        subtypeName = entry?.subtypeName || "";
      }
      const blob = `${plantName} ${subtypeName} ${l.batchNumber || ""} ${l.pollyhouse || ""}`;
      const plantOk =
        !line.plant || namesLooseMatch(plantName, line.plant) || namesLooseMatch(blob, line.plant);
      const varOk =
        !line.variety ||
        varietyLooseMatch(subtypeName, line.variety) ||
        varietyLooseMatch(blob, line.variety);
      if (plantOk && varOk) {
        enriched.push({
          ...l,
          plantName,
          subtypeName,
          label:
            `${plantName} ${subtypeName}`.trim() ||
            l.batchNumber ||
            l.secondaryOutwardId,
        });
      }
    }
    if (enriched.length) matches = enriched;
  }

  if (!matches.length) {
    return { status: "pending", note: "No loaded sowing/lines match this return", candidates: [] };
  }

  // Prefer lines that can cover the requested qty
  const needQty = Math.max(0, Math.floor(Number(line.qty) || 0));
  if (needQty > 0 && matches.length > 1) {
    const enough = matches.filter((l) => (Number(l.plants) || 0) >= needQty);
    if (enough.length === 1) matches = enough;
    else if (enough.length > 1) matches = enough;
  }

  // Same batch split over several lines (e.g. RB 1811: 2000 + 1000): it is one stock, no need to ask.
  if (matches.length > 1) {
    const keys = new Set(
      matches.map((l) => String(l.batchId || l.sowingBatchId || l.batchNumber || "")).filter(Boolean)
    );
    if (keys.size === 1) {
      const sorted = [...matches].sort((a, b) => (Number(b.plants) || 0) - (Number(a.plants) || 0));
      matches = [sorted.find((l) => (Number(l.plants) || 0) >= needQty) || sorted[0]];
    }
  }

  if (matches.length > 1 && !line.dateIso && !line.batchNumber) {
    // Exact remaining qty on one line → auto-pick
    const exact = matches.filter((l) => (Number(l.plants) || 0) === needQty);
    if (exact.length === 1) {
      matches = exact;
    } else {
      return {
        status: "ask",
        ask: true,
        note: "Multiple loaded lines",
        candidates: matches.map((l, i) => ({
          index: i + 1,
          label: l.label || `${l.batchNumber || l.sowingDate || l.secondaryOutwardId} (${l.plants})`,
          batchId: l.batchId,
          secondaryOutwardId: l.secondaryOutwardId,
          availablePlants: l.plants,
          sowingDate: l.sowingDate || "",
          shedName: shed,
          orderId: l.linkedOrderId || "",
        })),
      };
    }
  }

  const source = matches[0];
  if (needQty > 0 && (Number(source.plants) || 0) < needQty) {
    return {
      status: "pending",
      note: `Only ${Number(source.plants) || 0} of ${source.plantName || ""} ${source.subtypeName || line.variety || ""} on vehicle — cannot return ${needQty}`,
      candidates: [],
    };
  }
  const destShed =
    String(shed || "").trim() ||
    String(source.pollyhouse || source.shedName || "").trim() ||
    "Returned";
  const data = await returnPlantsFromVehicle({
    dispatchId: dispatchDoc._id,
    batchId: source.batchId,
    sourceOutwardId: source.secondaryOutwardId,
    orderId: source.linkedOrderId || undefined,
    pollyhouse: destShed,
    quantity: line.qty,
    reason: [
      `WhatsApp return → sowing ${line.rawLine}`,
      String(line.reason || "").trim(),
    ]
      .filter(Boolean)
      .join(" · "),
    source: "APP",
  });
  const toSowing =
    Boolean(source.sowingBatchId) ||
    String(source.stockSource || "").toUpperCase() === "SOW_READY" ||
    Boolean(data?.sowBucket);
  return {
    status: "applied",
    applied: [
      {
        batchId: source.batchId,
        plants: line.qty,
        secondaryOutwardId: source.secondaryOutwardId,
        label: source.label || destShed,
        plantName: source.plantName || line.plant || "",
        subtypeName: source.subtypeName || line.variety || "",
        restoredTo: toSowing ? "sowing" : "shed",
      },
    ],
    result: data,
  };
}

/** Rough Devanagari → Latin so आनंदा राठोड can match Ananda Rathod. */
function foldDriverName(s) {
  // Keys quoted: Devanagari vowel signs / virama are not valid bare identifiers.
  const map = {
    "आ": "a", "अ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u",
    "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "च": "ch", "छ": "chh",
    "ज": "j", "झ": "jh", "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n", "प": "p", "फ": "ph",
    "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h", "ळ": "l",
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai",
    "ो": "o", "ौ": "au", "ं": "n", "ँ": "n", "ः": "", "्": "",
  };
  let out = "";
  for (const ch of String(s || "")) {
    if (Object.prototype.hasOwnProperty.call(map, ch)) out += map[ch];
    else if (/[a-zA-Z0-9]/.test(ch)) out += ch.toLowerCase();
    else if (/\s/.test(ch)) out += " ";
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Match LOADED vehicle by driver name hint (आनंदा राठोड → Ananda Rathod …). */
export async function findDispatchByDriverNameHint(driverHint, { daysBack = 14 } = {}) {
  const hintRaw = String(driverHint || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hintFold = foldDriverName(hintRaw);
  const hint = hintFold || hintRaw;
  if (hint.length < 3) return null;
  const tokens = hint.split(" ").filter((t) => t.length >= 2);
  if (!tokens.length) return null;

  const since = new Date(Date.now() - Math.max(1, daysBack) * 24 * 60 * 60 * 1000);
  const docs = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: "LOADED",
    createdAt: { $gte: since },
  })
    .select("transportId driverName vehicleName createdAt")
    .sort({ createdAt: -1 })
    .limit(80)
    .lean();

  const score = (driverName) => {
    const blob = foldDriverName(driverName) || String(driverName || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .replace(/\s+/g, " ");
    if (!blob) return 0;
    let hit = 0;
    for (const t of tokens) {
      if (blob.includes(t)) hit += 1;
    }
    return hit;
  };

  let best = null;
  let bestScore = 0;
  for (const d of docs) {
    const s = score(d.driverName);
    if (s > bestScore && s >= Math.min(2, tokens.length)) {
      best = d;
      bestScore = s;
    }
  }
  // Single strong token match (e.g. unique surname) if only one candidate
  if (!best && tokens.length === 1) {
    const one = docs.filter((d) => score(d.driverName) >= 1);
    if (one.length === 1) best = one[0];
  }
  return best;
}

/**
 * Fallback when driver name fails: unique LOADED vehicle that has this plant/variety
 * with enough returnable plants.
 */
export async function findDispatchByReturnCropQty({ plant = "", variety = "", qty = 0, daysBack = 14 } = {}) {
  const need = Math.max(0, Math.floor(Number(qty) || 0));
  if (need < 1 || (!plant && !variety)) return null;
  const since = new Date(Date.now() - Math.max(1, daysBack) * 24 * 60 * 60 * 1000);
  const docs = await Dispatch.find({
    isDeleted: { $ne: true },
    transportStatus: "LOADED",
    createdAt: { $gte: since },
  })
    .select("transportId driverName createdAt")
    .sort({ createdAt: -1 })
    .limit(40)
    .lean();

  const hits = [];
  for (const d of docs) {
    try {
      const { lines: loaded } = await collectLoadedOutwardLinesForDispatch(d._id);
      let matches = [...(loaded || [])];
      const enriched = [];
      for (const l of matches) {
        let plantName = l.plantName || "";
        let subtypeName = l.subtypeName || "";
        if ((!plantName || !subtypeName) && l.sowingBatchId && mongoose.isValidObjectId(l.sowingBatchId)) {
          const entry = await SowingEntry.findOne({ sourceBatchId: l.sowingBatchId })
            .select("plantName subtypeName")
            .lean();
          plantName = plantName || entry?.plantName || "";
          subtypeName = subtypeName || entry?.subtypeName || "";
        }
        const plantOk = !plant || namesLooseMatch(plantName, plant);
        const varOk = !variety || varietyLooseMatch(subtypeName, variety);
        const plants = Number(l.plants) || 0;
        if (plantOk && varOk && plants >= need) {
          enriched.push(l);
        }
      }
      if (enriched.length) hits.push(d);
    } catch {
      /* skip */
    }
  }
  if (hits.length === 1) return hits[0];
  return null;
}

export async function processHardeningParsed({
  parsed,
  chatJid,
  senderPhone,
  whatsappMessageId,
  savePendingOnAsk = true,
}) {
  const transportId = parsed.transportId;
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) {
    return {
      ok: false,
      reply: `❌ Transport not found: ${transportId}`,
      sessions: [],
    };
  }

  if (!parsed.lines?.length) {
    return {
      ok: false,
      reply: `❌ No plant lines parsed for TID ${transportId}`,
      sessions: [],
    };
  }

  const plantRows = parsed.kind === "load" ? await plantRowsForDispatch(dispatchDoc) : [];
  const ackLines = [];
  const askSessions = [];
  const touchedBatchIds = [];
  const appliedLines = [];
  let anyApplied = false;
  let anyPending = false;
  const pendingLines = [];

  for (const line of parsed.lines) {
    try {
      const resolved =
        parsed.kind === "return"
          ? await resolveReturnLine(dispatchDoc, line)
          : await resolveLoadLine(dispatchDoc, plantRows, line);

      if (resolved.status === "applied") {
        anyApplied = true;
        for (const a of resolved.applied || []) {
          appliedLines.push({
            ...a,
            plantName: a.plantName || line.plant || "",
            subtypeName: a.subtypeName || line.variety || "",
            orderId: a.orderId || line.orderId || null,
          });
          const dateBit = line.dateIso ? line.dateIso.slice(5).replace("-", "/") : "";
          const batchBit = line.batchNumber ? `Batch ${line.batchNumber}` : "";
          const cropLabel = cleanAck(
            `${a.plantName || line.plant || ""} ${a.subtypeName || line.variety || ""}`
          );
          const where =
            parsed.kind === "return"
              ? a.restoredTo === "sowing"
                ? " → sowing (excess)"
                : " → shed"
              : "";
          ackLines.push(
            cleanAck(
              parsed.kind === "return"
                ? `• ${cropLabel || line.shed} — ${fmt(a.plants)} वापस${where}`
                : `• ${line.shed} — ${line.plant} ${line.variety || ""} ${batchBit} ${dateBit} — ${fmt(a.plants)}`
            )
          );
        }
        if (resolved.touchedBatchIds) touchedBatchIds.push(...resolved.touchedBatchIds);
        continue;
      }

      if (resolved.ask || resolved.status === "ask" || resolved.status === "ask_or_pending") {
        const cands = resolved.candidates || [];
        if (cands.length && resolved.ask !== false && resolved.status !== "pending") {
          const askText = buildSowingAskText(line, cands, line.qty);
          askSessions.push({
            type: parsed.kind === "return" ? "hardening_return_pick" : "hardening_sow_pick",
            transportId,
            dispatchId: String(dispatchDoc._id),
            line,
            candidates: cands,
            plantRowIndex: resolved.plantRowIndex ?? cands[0]?.plantRowIndex ?? 0,
            orderId: cands[0]?.orderId || resolved.optionsOrderId || "",
            askText,
          });
          ackLines.push(askText);
          continue;
        }
      }

      const note = resolved.note || "Needs ERP";
      const isHardFail = /only \d+|cannot return|not found|no loaded/i.test(note);
      if (isHardFail && parsed.kind === "return") {
        ackLines.push(`❌ ${note}`);
        continue;
      }
      anyPending = true;
      pendingLines.push({
        ...line,
        status: "pending",
        resolveNote: note,
        plantRowIndex: resolved.plantRowIndex ?? null,
        candidates: resolved.candidates || [],
      });
    } catch (err) {
      const msg = err?.message || String(err);
      if (parsed.kind === "return") {
        const challan = String(line.challanLabel || "").trim();
        const notLoaded = /loaded vehicles/i.test(msg);
        ackLines.push(notLoaded && challan ? `❌ चलन ${challan} — ${msg}` : `❌ ${msg}`);
        continue;
      }
      anyPending = true;
      pendingLines.push({
        ...line,
        status: "failed",
        resolveNote: msg,
        candidates: [],
      });
    }
  }

  let pendingDoc = null;
  if (anyPending && savePendingOnAsk) {
    pendingDoc = await WhatsAppHardeningLoadPending.create({
      kind: parsed.kind,
      status: "pending",
      transportId,
      dispatchId: dispatchDoc._id,
      whatsappMessageId: whatsappMessageId || undefined,
      chatJid: chatJid || "",
      senderPhone: senderPhone || "",
      rawMessage: parsed.raw || "",
      lines: pendingLines,
    });
    await alertAdmins(
      [
        `⏳ *WhatsApp hardening ${parsed.kind} — Pending*`,
        `TID: ${transportId}`,
        ...pendingLines.map((l) => `• ${l.shed} ${l.plant} ${l.variety} ${l.qty}: ${l.resolveNote}`),
        `Open ERP to approve.`,
      ].join("\n"),
      { tag: "whatsapp-hardening-pending" }
    ).catch(() => {});
  }

  let reply;
  if (anyApplied && !askSessions.length && !anyPending) {
    reply = [
      parsed.kind === "return" ? "✅ Return OK — sowing मध्ये जमा" : "✅ Load done",
      `TID: ${transportId}`,
      ...ackLines,
      parsed.kind === "return"
        ? "Quantity checked · excess/remaining sowing वाढले."
        : "Stock minus + outward updated.",
    ].join("\n");
  } else if (askSessions.length) {
    reply = ackLines.join("\n\n");
  } else if (anyPending) {
    reply = [
      `⏳ Pending ERP`,
      `TID: ${transportId}`,
      ...pendingLines.map((l) => `• ${l.plant} ${l.variety}: ${l.resolveNote}`),
      `Approve in ERP, then stock will update.`,
    ].join("\n");
  } else if (ackLines.some((l) => String(l).startsWith("❌"))) {
    reply = [`❌ Return failed`, `TID: ${transportId}`, ...ackLines].join("\n");
  } else {
    reply = `TID: ${transportId}\n${ackLines.join("\n") || "Nothing applied."}`;
  }

  return {
    ok: anyApplied || askSessions.length > 0 || anyPending,
    reply,
    sessions: askSessions,
    touchedBatchIds: [...new Set(touchedBatchIds)],
    dispatchId: String(dispatchDoc._id),
    transportId,
    kind: parsed.kind,
    pendingId: pendingDoc?._id ? String(pendingDoc._id) : null,
    anyApplied,
    appliedLines,
  };
}

/** After load: sowings with remaining &lt; 10% of sowed. */
export async function findSowingsNeedingClose(batchIds) {
  const ids = [...new Set((batchIds || []).filter((id) => mongoose.isValidObjectId(String(id))))];
  if (!ids.length) return [];
  const entries = await SowingEntry.find({
    sourceBatchId: { $in: ids },
    isIrrelevant: { $ne: true },
  })
    .select(
      "_id sourceBatchId requestNumber plantName subtypeName plantsSowed remainingPlants dispatchedPlants bufferPlants"
    )
    .lean();

  const out = [];
  for (const e of entries) {
    const sowed = Math.max(0, Number(e.plantsSowed) || 0);
    let left = Number(e.remainingPlants);
    if (!Number.isFinite(left)) {
      left = Math.max(0, sowed - (Number(e.dispatchedPlants) || 0));
    }
    if (left <= 0 || sowed <= 0) continue;
    if (left / sowed < 0.1) {
      out.push({
        entryId: String(e._id),
        batchId: String(e.sourceBatchId || ""),
        label: [e.requestNumber, e.plantName, e.subtypeName].filter(Boolean).join(" "),
        expected: left,
        sowed,
      });
    }
  }
  return out;
}

export async function closeSowingFromWhatsapp(entryId, plantsLeft) {
  return closeSowingStock(entryId, plantsLeft);
}

export async function unloadForEdit({ dispatchId, secondaryOutwardId, batchId, plants, performedBy }) {
  return executeSecondaryVehicleUnload({
    dispatchId,
    outwardSelections: [{ secondaryOutwardId, batchId, plants }],
    performedBy,
  });
}

export async function listLoadedForTransport(transportId) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { dispatchDoc: null, lines: [] };
  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  return { dispatchDoc, lines };
}

function stockNameHintMatches(doc, hint) {
  const raw = String(hint || "").trim();
  if (!raw) return true;
  const sowing = String(doc?.sowingName || "").trim();
  if (/^fresh$/i.test(raw)) return /^fresh\b/i.test(sowing);
  if (/^(?:old|june|जुने|जुना)$/i.test(raw)) {
    return Boolean(doc?.oldBatch) || /old|june|जुन/i.test(sowing);
  }
  if (/^(?:mj|mini[\s\-]*jumbo|minijumbo|मिनि[\s\-]*जम्बो)$/i.test(raw)) {
    return /mini\s*jumbo/i.test(sowing);
  }
  if (/^(?:jumbo|जम्बो)$/i.test(raw)) {
    return /^jumbo$/i.test(sowing) || (/jumbo/i.test(sowing) && !/mini/i.test(sowing));
  }
  if (/^(?:cup|कप)$/i.test(raw)) return isCupSowingName(sowing);
  if (/^(?:gh15|15no|gh)$/i.test(raw)) return isGhSowingBatch(doc);
  return varietyLooseMatch(sowing, raw);
}

function stockNameHintMongo(hint) {
  const raw = String(hint || "").trim();
  if (!raw) return null;
  if (/^fresh$/i.test(raw)) return { sowingName: /^fresh/i };
  if (/^(?:old|june|जुने|जुना)$/i.test(raw)) {
    return {
      $or: [{ oldBatch: true }, { sowingName: /old|june|जुन/i }],
    };
  }
  if (/^(?:mj|mini[\s\-]*jumbo|minijumbo|मिनि[\s\-]*जम्बो)$/i.test(raw)) {
    return { sowingName: /mini\s*jumbo/i };
  }
  if (/^(?:jumbo|जम्बो)$/i.test(raw)) {
    return { sowingName: /^jumbo$/i };
  }
  if (/^(?:cup|कप)$/i.test(raw)) return { sowingName: /cup|कप/i };
  return null;
}

let plantCmsStockCache = { at: 0, rows: null };
const STOCK_LIST_CACHE = new Map();

async function plantCmsForStock() {
  if (plantCmsStockCache.rows && Date.now() - plantCmsStockCache.at < 60_000) {
    return plantCmsStockCache.rows;
  }
  const rows = await PlantCms.find({})
    .select("name subtypes._id subtypes.name")
    .lean();
  plantCmsStockCache = { at: Date.now(), rows };
  return rows;
}

async function resolveStockEntryFilter({ plant = "", variety = "", nameHint = "", dateIso = "" } = {}) {
  const filter = {
    isIrrelevant: { $ne: true },
    remainingPlants: { $gt: 0 },
  };
  const wantDay = String(dateIso || "").trim();
  if (wantDay) {
    const [year, month, day] = wantDay.split("-");
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { sowDay: wantDay },
          { sowingDate: wantDay },
          { sowingDate: `${day}-${month}-${year}` },
          { sowingDate: `${Number(day)}-${Number(month)}-${year}` },
          { sowingDate: `${Number(day)}/${Number(month)}/${year}` },
        ],
      },
    ];
  }
  const hintFilter = stockNameHintMongo(nameHint);
  if (hintFilter) {
    filter.$and = [...(filter.$and || []), hintFilter];
  }

  const plantQ = String(plant || "").trim();
  const varietyQ = String(variety || "").trim();
  if (plantQ || varietyQ) {
    const cms = await plantCmsForStock();
    const plantIds = [];
    const subtypeIds = [];
    for (const row of cms) {
      const plantHit = plantQ ? namesLooseMatch(row.name, plantQ) : true;
      if (plantQ && !plantHit) continue;
      if (plantQ && plantHit) plantIds.push(row._id);
      for (const st of row.subtypes || []) {
        if (!varietyQ) continue;
        if (
          varietyLooseMatch(st.name, varietyQ) ||
          namesLooseMatch(st.name, varietyQ) ||
          varietyLooseMatch(row.name, varietyQ)
        ) {
          subtypeIds.push(st._id);
          if (!plantQ) plantIds.push(row._id);
        }
      }
    }
    const uniq = (ids) => {
      const seen = new Set();
      const out = [];
      for (const id of ids) {
        const key = String(id);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(id);
      }
      return out;
    };
    const plants = uniq(plantIds);
    const subtypes = uniq(subtypeIds);
    if (plantQ && !plants.length) return { filter: null };
    if (varietyQ && !subtypes.length) {
      // Fall back to name regex when CMS has no subtype match (typo / alias).
    } else {
      if (plants.length) filter.plantId = plants.length === 1 ? plants[0] : { $in: plants };
      if (subtypes.length) filter.subtypeId = subtypes.length === 1 ? subtypes[0] : { $in: subtypes };
    }
  }
  return { filter };
}

/**
 * List all active sowings (not irrelevant) matching plant/variety — Fresh + Old.
 * Variety-only query (e.g. प्रचंड) matches subtype across plants.
 * Optional nameHint (fresh/old/jumbo) and dateIso narrow to that sowing.
 */
export async function listActiveSowingsStock({ plant = "", variety = "", nameHint = "", dateIso = "" } = {}) {
  const cacheKey = JSON.stringify({
    p: String(plant || "").toLowerCase(),
    v: String(variety || "").toLowerCase(),
    h: String(nameHint || "").toLowerCase(),
    d: String(dateIso || ""),
  });
  const cached = STOCK_LIST_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.at < 15_000) return cached.rows;

  const { filter } = await resolveStockEntryFilter({ plant, variety, nameHint, dateIso });
  if (!filter) return [];

  const docs = await SowingEntry.find(filter)
    .select(
      "sourceBatchId requestNumber plantName subtypeName sowingDate sowDay sowingName plantReadyDate out shedName plantsSowed remainingPlants dispatchedPlants plantsTransferredOut bufferPlants oldBatch isMixBatch readyPlants readyPlantsReceived"
    )
    .sort({ sowDay: -1, createdAt: -1 })
    .limit(300)
    .lean();

  const wantDay = String(dateIso || "").trim();
  const rows = [];
  for (const doc of docs) {
    if (
      plant &&
      !namesLooseMatch(doc.plantName, plant) &&
      plantKey(doc.plantName) !== plantKey(plant)
    ) {
      continue;
    }
    if (
      variety &&
      !varietyLooseMatch(doc.subtypeName, variety) &&
      !varietyLooseMatch(doc.plantName, variety) &&
      !varietyLooseMatch(doc.sowingName, variety)
    ) {
      continue;
    }
    if (nameHint && !stockNameHintMatches(doc, nameHint)) continue;
    if (wantDay) {
      const sowDay = String(doc.sowDay || "").trim();
      let docDay = /^\d{4}-\d{2}-\d{2}$/.test(sowDay) ? sowDay : "";
      if (!docDay) {
        const m = String(doc.sowingDate || "").match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
        if (m) {
          const y = m[3].length === 2 ? `20${m[3]}` : m[3];
          docDay = `${y}-${String(m[2]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
        }
      }
      if (docDay !== wantDay) continue;
    }
    const sowed = Math.max(0, Math.floor(Number(doc.plantsSowed) || 0));
    const dispatched = Math.max(0, Math.floor(Number(doc.dispatchedPlants) || 0));
    const transferred = Math.max(0, Math.floor(Number(doc.plantsTransferredOut) || 0));
    let available = Number(doc.remainingPlants);
    if (!Number.isFinite(available)) available = sowed - dispatched - transferred;
    available = Math.trunc(available);
    if (available < 1) continue;
    const rawName = String(doc.sowingName || "").trim();
    const date = String(doc.sowingDate || doc.sowDay || "").trim();
    const displayDate = shortLoadedDate(date || doc.plantReadyDate || "");
    const displayName = isGhSowingBatch(doc)
      ? formatGhSowingTitle(displayDate)
      : /^fresh\b/i.test(rawName)
      ? rawName.replace(/^fresh\b/i, "Fresh").trim() || "Fresh"
      : rawName;
    const isFresh = /^fresh\b/i.test(rawName);
    const isOld = Boolean(doc.oldBatch) || /old|june|जुन/i.test(rawName);
    const kind = isFresh ? "Fresh" : isCupSowingName(rawName) ? "Cup" : isOld ? rawName || "Old" : rawName || "Active";
    rows.push({
      entryId: String(doc._id),
      batchId: String(doc.sourceBatchId || ""),
      requestNumber: doc.requestNumber || "",
      plantName: doc.plantName || "",
      subtypeName: doc.subtypeName || "",
      shedName: doc.shedName || "",
      sowingName: rawName,
      oldBatch: Boolean(doc.oldBatch),
      kind,
      displayName,
      displayDate,
      sowingDate: date,
      available,
      sowed,
      dispatched,
    });
  }

  rows.sort(compareSowingList);
  STOCK_LIST_CACHE.set(cacheKey, { at: Date.now(), rows });
  if (STOCK_LIST_CACHE.size > 80) {
    const oldest = STOCK_LIST_CACHE.keys().next().value;
    STOCK_LIST_CACHE.delete(oldest);
  }
  return rows;
}

export function formatActiveSowingsStockReply(query, rows) {
  const label = [query?.plant, query?.variety].filter(Boolean).join(" ").trim();
  const list = (rows || []).filter((r) => (Number(r?.available) || 0) > 0);
  if (!list.length) {
    return label ? `${label}\nसक्रिय सोइंग नाही.` : "सक्रिय सोइंग नाही.";
  }
  const byCrop = new Map();
  for (const r of list) {
    const crop = [r.plantName, r.subtypeName].filter(Boolean).join(" · ") || label || "Sowing";
    if (!byCrop.has(crop)) byCrop.set(crop, []);
    byCrop.get(crop).push(r);
  }
  const lines = [];
  let index = 0;
  let firstCrop = true;
  for (const [crop, items] of byCrop) {
    if (!firstCrop) {
      lines.push(SLIP_DIVIDER);
      lines.push("");
    }
    firstCrop = false;
    lines.push(crop);
    for (const r of items) {
      index += 1;
      const date =
        r.displayDate != null
          ? String(r.displayDate)
          : shortLoadedDate(r.sowingDate || r.plantReadyDate || "");
      const rawName = String(r.sowingName ?? (r.kind && r.kind !== "Active" ? r.kind : "")).trim();
      let name =
        r.displayName != null
          ? String(r.displayName)
          : isReadyBatch(r) && isGhSowingBatch(r)
          ? "GH ready"
          : isGhSowingBatch(r)
          ? formatGhSowingTitle(date)
          : /^fresh\b/i.test(rawName)
          ? rawName.replace(/^fresh\b/i, "Fresh").trim() || "Fresh"
          : rawName;
      if (!String(name || "").trim()) name = "sowing";
      lines.push(
        formatStockSowingLine(index, {
          name,
          date,
          available: r.available,
          sowed: r.sowed,
        })
      );
    }
  }
  const totalLeft = list.reduce((sum, r) => sum + (Number(r.available) || 0), 0);
  const totalSowed = list.reduce((sum, r) => sum + (Number(r.sowed) || 0), 0);
  lines.push("");
  if (totalSowed > 0) lines.push(`एकूण sowed *${fmt(totalSowed)}* · उरले *${fmt(totalLeft)}*`);
  else lines.push(`एकूण उरले *${fmt(totalLeft)}*`);
  lines.push("set: 2-8000");
  return lines.join("\n");
}

export { namesLooseMatch, varietyLooseMatch, labelSowing, fmt, billedQtyFromOrderRow };
