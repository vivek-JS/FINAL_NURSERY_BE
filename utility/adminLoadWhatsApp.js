import Order from "../models/order.model.js";
import PlantCms from "../models/plantCms.model.js";
import Dispatch from "../models/dispatch.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import {
  formatVarietyBlock,
  formatVarietyCratesReply,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "../services/secondaryHardeningDispatch/parser.js";
import { SLIP_SOWING_CHOICE_FOOTER, slipChoiceVarieties } from "../services/secondaryHardeningDispatch/slipText.js";
import { cratePiecesForSlip, trayMapForCrateRows } from "../services/instantPickupDispatch.service.js";
import {
  getAdminNumbersFromEnv,
  sendWhatsAppMessage,
} from "../services/whatsappAlertService.js";
import {
  dispatchManagerDmTargets,
  vehicleSlipDmTargets,
} from "./whatsappSlipRouting.js";
import { sendWhatsAppMedia, sendWhatsAppText } from "../services/whatsapp/transport.js";
import {
  isWhatsAppReady,
  reportWhatsAppTransportFailure,
  waitUntilWhatsAppReady,
} from "../services/whatsapp/connection.js";

function line(label, value) {
  const text = String(value ?? "").trim();
  return text ? `${label}: ${text}` : "";
}

function isOfficeShed(raw) {
  return /^office$/i.test(String(raw || "").replace(/\s*\([^)]*\)/g, "").trim());
}

function isInternalReadyBatch(raw) {
  return /^SOWREADY-/i.test(String(raw || "").trim());
}

function shedMr(raw) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("panhal") || s.includes("पन्हाळ")) return "पन्हाळगड";
  if (s.includes("vishal") || s.includes("विशाळ")) return "विशाळगड";
  if (s.includes("salher") || s.includes("साळह")) return "साळहेर";
  if (s.includes("kondh") || s.includes("कोंढ")) return "कोंढाणा";
  return String(raw || "").replace(/\s*\([^)]*\)/g, "").trim();
}

function cropMr(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("water") || n.includes("टरब")) return "टरबुज";
  if (n.includes("musk") || n.includes("खरबू")) return "खरबूज";
  if (n.includes("papa") || n.includes("पप")) return "पपई";
  if (n.includes("banana") || n.includes("केळ")) return "केळी";
  if (n.includes("cucumber") || n.includes("काकड")) return "काकडी";
  if (n.includes("tomato") || n.includes("टोमॅ")) return "टोमॅटो";
  if (n.includes("chill") || n.includes("मिरच")) return "मिरची";
  return String(name || "").trim();
}

function varietyMr(name) {
  let text = String(name || "")
    .replace(/\b(\d+)\s*no\.?\b/gi, "$1 नंबर")
    .trim();
  if (/^prachand/i.test(text)) text = text.replace(/^prachand\w*/i, "प्रचंड");
  return text;
}

/** English shed-load remarks → one Marathi line per shed. */
export function parseLoadDetail(detail) {
  const text = String(detail || "").trim();
  if (!text) return { updated: false, lines: [] };
  let updated = false;
  const lines = [];
  for (const chunk of text.split(/\n+/)) {
    const row = chunk.trim();
    if (!row) continue;
    if (/^add load\b/i.test(row)) updated = true;
    const body = row.replace(/^(add load|shed load)\s*·\s*/i, "");
    const parts = body.split(" · ").map((part) => part.trim()).filter(Boolean);
    const names = [];
    const sheds = [];
    for (const part of parts) {
      if (part.includes(":")) sheds.push(part);
      else names.push(part);
    }
    const crop = cropMr(names[0] || "");
    const variety = varietyMr(names.slice(1).join(" "));
    const bits = sheds.flatMap((part) => part.split(/,\s*(?=[^,]+:\d+)/));
    if (!bits.length) {
      lines.push(body);
      continue;
    }
    for (const bit of bits) {
      const match = bit.match(/^(.*)\/([^/:]+):(\d+)/);
      if (!match) {
        lines.push(bit.trim());
        continue;
      }
      const shed = isOfficeShed(match[1]) ? "" : shedMr(match[1]);
      const batch = isInternalReadyBatch(match[2]) ? "" : match[2].trim();
      const qty = Number(match[3]) || 0;
      const tail = [crop, variety, batch].filter(Boolean).join(" ");
      const plants = `${qty} रोपे${tail ? ` ${tail}` : ""}`;
      lines.push((shed ? `${shed} मधून ${plants}` : plants).replace(/\s+/g, " ").trim());
    }
  }
  return { updated, lines };
}

export function buildLoadSlipMessage(
  dispatch,
  { plants = 0, detail = "", villages = [], updated = false, remaining = "" } = {}
) {
  const parsed = parseLoadDetail(detail);
  const qty = Math.max(0, Math.floor(Number(plants) || 0));
  const name = String(dispatch?.driverName || "").trim();
  const mobile = String(dispatch?.driverMobile || "").trim();
  const driver = mobile && name && !name.includes(mobile) ? `${name} (${mobile})` : name || mobile;
  const places = [...new Set(villages.map((v) => String(v || "").trim()).filter(Boolean))];
  const loadLine = parsed.lines.join("\n------\n");
  const left = String(remaining || "").trim();
  if (left) {
    return [
      "या गाडीत भरायचे बाकी",
      "------",
      line("टोकन", dispatch?.transportId),
      line("गाडी", dispatch?.vehicleNumber),
      "------",
      left,
      "------",
      SLIP_SOWING_CHOICE_FOOTER,
    ]
      .filter(Boolean)
      .join("\n");
  }
  const heading = parsed.updated || updated ? "अपडेटेड गाडी" : "गाडी भरली";
  return [
    heading,
    line("टोकन", dispatch?.transportId),
    line("गाडी", dispatch?.vehicleNumber),
    line("ड्रायव्हर", driver),
    places.length ? `गाव: ${places.join(", ")}` : "",
    loadLine,
    qty > 0 ? `एकूण ${qty} रोपे` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function plantsOnPieces(pieces) {
  return (pieces || []).reduce((sum, piece) => sum + (Number(piece.plants) || 0), 0);
}

function piecesForRemainingPlants(pieces, leftPlants) {
  const total = plantsOnPieces(pieces);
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

/** Varieties still short, as crate lines. Empty when the vehicle is full. */
export async function remainingVarietyCrates(dispatch) {
  const rows = Array.isArray(dispatch?.plantsDetails) ? dispatch.plantsDetails : [];
  const details = Array.isArray(dispatch?.orderDispatchDetails) ? dispatch.orderDispatchDetails : [];
  if (!rows.length) return { text: "", varieties: [] };
  const orderIds = details.map((row) => row?.orderId).filter(Boolean);
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } }).select("plantName plantSubtype").lean()
    : [];
  const plantOf = new Map(
    orders.map((order) => [
      String(order._id),
      { plantId: String(order.plantName || ""), subTypeId: String(order.plantSubtype || "") },
    ])
  );
  let sowingsByKey = new Map();
  try {
    sowingsByKey = await linkedSowingsByVarietyForDispatch(dispatch);
  } catch {
    sowingsByKey = new Map();
  }
  const blocks = [];
  const shortRows = [];
  rows.forEach((row, index) => {
    const plantId = String(row.plantId || "");
    const subTypeId = String(row.subTypeId || "");
    let loaded = 0;
    let matched = 0;
    for (const detail of details) {
      const meta = plantOf.get(String(detail?.orderId || ""));
      const samePlant = meta && plantId && meta.plantId === plantId && (!subTypeId || !meta.subTypeId || meta.subTypeId === subTypeId);
      const sameIndex = !meta && details.length === rows.length && details[index] === detail;
      if (!samePlant && !sameIndex) continue;
      matched += 1;
      loaded += Math.max(0, Number(detail?.shedLoadedQuantity) || 0);
    }
    if (!matched && details.length === rows.length) {
      loaded = Math.max(0, Number(details[index]?.shedLoadedQuantity) || 0);
    }
    const need = Math.max(0, Number(row.quantity ?? row.totalPlants) || 0);
    const left = need - loaded;
    if (need > 0 && left <= Math.floor(need * 0.02)) return;
    if (left <= 0) return;
    const pieces = piecesFromCrates(row.crates);
    const shown = loaded > 0 ? piecesForRemainingPlants(pieces, left) : pieces;
    const split = splitDispatchPlantLabel(row.name);
    const sowings = sowingsByKey.get(`${plantId}\0${subTypeId}`) || [];
    const block = formatVarietyBlock(split.plant || "", split.variety || "", shown, sowings);
    if (!block) return;
    blocks.push(block);
    shortRows.push({
      ...row,
      quantity: left,
      totalPlants: left,
      crates: shown.map((piece) => ({
        cavityName: piece.cavityName || "",
        crateCount: piece.crates,
        plantCount: piece.plants,
      })),
    });
  });
  return {
    text: blocks.join("\n------\n"),
    varieties: slipChoiceVarieties(shortRows, sowingsByKey),
  };
}

export async function villagesOfForDispatch(dispatch) {
  const ids = [
    ...(dispatch?.orderIds || []),
    ...(dispatch?.orderDispatchDetails || []).map((row) => row?.orderId),
  ]
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  if (!ids.length) return [];
  const orders = await Order.find({ _id: { $in: ids } })
    .select("orderFor.village")
    .populate("farmer", "village")
    .lean();
  return orders
    .map((order) => order?.farmer?.village || order?.orderFor?.village || "")
    .map((value) => String(value || "").trim())
    .filter(Boolean);
}

function imageOf(file) {
  const buffer = file?.buffer;
  if (!buffer?.length) return null;
  return {
    buffer,
    mimetype: file.mimetype || "image/jpeg",
    fileName: file.originalname || "load.jpg",
  };
}

const isGroupJid = (target) => String(target).endsWith("@g.us");

/** Admin numbers + load-slip groups (WHATSAPP_LOAD_GROUP_JIDS, comma-separated). */
export function loadSlipTargets() {
  const groups = String(process.env.WHATSAPP_LOAD_GROUP_JIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...getAdminNumbersFromEnv(), ...groups];
}

async function sendSlip(number, body, images) {
  if (!images.length) {
    return isGroupJid(number) ? sendWhatsAppText(number, body) : sendWhatsAppMessage(number, body);
  }
  if (process.env.WHATSAPP_ALERTS_ENABLED !== "true") return { ok: false, reason: "alerts_disabled" };
  if (!isWhatsAppReady) {
    const ready = await waitUntilWhatsAppReady(60000);
    if (!ready) return { ok: false, reason: "not_ready" };
  }
  const first = await sendWhatsAppMedia(number, { ...images[0], caption: body });
  for (const image of images.slice(1)) {
    await sendWhatsAppMedia(number, image);
  }
  return first;
}

function shortSowDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) return `${dmy[1]}/${dmy[2]}`;
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return `${ymd[3]}/${ymd[2]}`;
  return s;
}

/**
 * Map of `${plantId}\0${subtypeId}` -> [{ label, plants }] from orders' sowingCoverSources
 * (or sowingDoneRequestId fallback) on this dispatch. Multiple sowings stay separate.
 */
export async function linkedSowingsByVarietyForDispatch(dispatch) {
  const out = new Map();
  const ids = [
    ...(dispatch?.orderIds || []),
    ...(dispatch?.orderDispatchDetails || []).map((row) => row?.orderId),
  ]
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  if (!ids.length) return out;

  const orders = await Order.find({ _id: { $in: ids } })
    .select("plantName plantSubtype numberOfPlants additionalPlants sowingCoverSources sowingCoverReversedAt sowingDoneRequestId")
    .lean();

  const missingReqIds = new Set();
  for (const o of orders) {
    const hasCovers =
      !o?.sowingCoverReversedAt &&
      Array.isArray(o?.sowingCoverSources) &&
      o.sowingCoverSources.length > 0;
    if (!hasCovers && o?.sowingDoneRequestId) {
      missingReqIds.add(String(o.sowingDoneRequestId));
    }
  }
  const entryByReqId = new Map();
  if (missingReqIds.size) {
    const entries = await SowingEntry.find({ sowingRequestId: { $in: [...missingReqIds] } })
      .select("sowingRequestId sowingDate requestNumber shedName")
      .lean();
    for (const e of entries) {
      entryByReqId.set(String(e.sowingRequestId), e);
    }
  }

  const addEntry = (key, label, plants) => {
    const cleanLabel = String(label || "").trim();
    const qty = Math.max(0, Math.floor(Number(plants) || 0));
    if (!cleanLabel) return;
    const byLabel = out.get(key) || new Map();
    byLabel.set(cleanLabel, (byLabel.get(cleanLabel) || 0) + qty);
    out.set(key, byLabel);
  };

  for (const o of orders) {
    const plantId = String(o?.plantName || "").trim();
    const subId = String(o?.plantSubtype || "").trim();
    const key = `${plantId}\0${subId}`;
    const covers = o?.sowingCoverReversedAt ? [] : o?.sowingCoverSources || [];
    if (covers.length) {
      for (const src of covers) {
        const dt = shortSowDate(src?.sowingDate);
        const req = String(src?.requestNumber || "").trim();
        const label = dt || req || "Sowing";
        addEntry(key, label, src?.plants);
      }
    } else if (o?.sowingDoneRequestId) {
      const e = entryByReqId.get(String(o.sowingDoneRequestId));
      const dt = shortSowDate(e?.sowingDate);
      const req = String(e?.requestNumber || "").trim();
      const label = dt || req;
      const qty = (Number(o?.numberOfPlants) || 0) + (Number(o?.additionalPlants) || 0);
      if (label) addEntry(key, label, qty);
    }
  }

  const result = new Map();
  for (const [key, byLabel] of out.entries()) {
    result.set(
      key,
      [...byLabel.entries()].map(([label, plants]) => ({ label, plants }))
    );
  }
  return result;
}

/** Vehicle, number, crates and plants for the admin WhatsApp. */
export function buildAdminDispatchMessage(dispatch, { cancelled = false, sowingsByKey = null, trayById = null, freeByPlantId = null } = {}) {
  const grouped = new Map();
  for (const row of dispatch?.plantsDetails || []) {
    const split = splitDispatchPlantLabel(row?.name);
    const plant = split.plant || "";
    const variety = split.variety || String(row?.name || "").trim();
    const key = `${plant}\0${variety}`;
    const idKey = `${String(row?.plantId || "").trim()}\0${String(row?.subTypeId || "").trim()}`;
    const pieces = cratePiecesForSlip(row?.crates, trayById, {
      freePlantsPerCrate: freeByPlantId?.get?.(String(row?.plantId || "")) || 0,
      plantName: plant,
      orderQty: Number(row?.quantity ?? row?.totalPlants) || 0,
    });
    if (!pieces.length) {
      const plants = Number(row?.totalPlants ?? row?.quantity) || 0;
      if (plants > 0) pieces.push({ cavityName: "", crates: 0, plants });
    }
    if (!pieces.length) continue;
    const cur = grouped.get(key) || { plant, variety, pieces: [], sowings: [], freeBonus: 0 };
    cur.pieces.push(...pieces);
    cur.freeBonus = (cur.freeBonus || 0) + (Number(pieces.freeBonus) || 0);
    const linked = sowingsByKey instanceof Map ? sowingsByKey.get(idKey) : null;
    if (linked?.length && !cur.sowings.length) cur.sowings = linked;
    grouped.set(key, cur);
  }
  const slip = formatVarietyCratesReply(dispatch?.transportId || "", [...grouped.values()], {
    vehicleNumber: dispatch?.vehicleNumber || "",
    driverName: dispatch?.driverName || "",
  });
  return [
    cancelled ? "डिस्पॅच कॅन्सल" : "गाडी भरा",
    dispatch?.vehicleName ? `गाडी: ${dispatch.vehicleName}` : "",
    slip,
    cancelled ? "भरायची नाही" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function slipTargetsForBody(body) {
  const text = String(body || "").trim();
  if (text.startsWith("या गाडीत भरायचे बाकी")) {
    return { kind: "partial", targetsPromise: dispatchManagerDmTargets() };
  }
  return { kind: "vehicle", targets: vehicleSlipDmTargets() };
}

/** Instant farmer-pickup rows — no गाडी भरा / गाडी भरली admin slips. */
function isInstantDispatch(dispatch) {
  if (dispatch?.isInstantPickup) return true;
  return /^INSTANT[-_]/i.test(String(dispatch?.transportId || "").trim());
}

/** After create or cancel, tell the admin numbers. Never throws. */
export function scheduleAdminDispatchWhatsApp(dispatch, { cancelled = false } = {}) {
  const targets = vehicleSlipDmTargets();
  if (!targets.length || !dispatch) return;
  if (isInstantDispatch(dispatch)) return;
  setImmediate(() => {
    void (async () => {
      let sowingsByKey = null;
      if (!cancelled) {
        try {
          sowingsByKey = await linkedSowingsByVarietyForDispatch(dispatch);
        } catch (err) {
          console.error("[adminDispatchWhatsApp] sowings", err?.message || err);
        }
      }
      const trayById = await trayMapForCrateRows(
        (dispatch?.plantsDetails || []).map((row) => row?.crates)
      );
      const plantIds = [
        ...new Set((dispatch?.plantsDetails || []).map((row) => String(row?.plantId || "")).filter(Boolean)),
      ];
      const plantDocs = plantIds.length
        ? await PlantCms.find({ _id: { $in: plantIds } }).select("freePlantsPerCrate").lean()
        : [];
      const freeByPlantId = new Map(
        plantDocs.map((plant) => [String(plant._id), Math.max(0, Number(plant.freePlantsPerCrate) || 0)])
      );
      let body = buildAdminDispatchMessage(dispatch, { cancelled, sowingsByKey, trayById, freeByPlantId });
      if (!cancelled) {
        const varieties = slipChoiceVarieties(dispatch?.plantsDetails, sowingsByKey);
        if (varieties.length) {
          body = `${body}\n\n${SLIP_SOWING_CHOICE_FOOTER}`;
          const { rememberSlipChoice } = await import("../services/secondaryHardeningDispatch/inbound.js");
          rememberSlipChoice(targets, {
            type: "hardening_slip_choice",
            transportId: String(dispatch.transportId || ""),
            dispatchId: String(dispatch._id || ""),
            varieties,
          });
        }
      }
      await Promise.all(targets.map((target) => sendSlip(target, body, [])));
    })().catch((err) => {
      reportWhatsAppTransportFailure(err, "admin-dispatch");
      console.error("[adminDispatchWhatsApp]", err?.message || err);
    });
  });
}

const recentLoadSlips = new Map();

function loadGroupJids() {
  return String(process.env.WHATSAPP_LOAD_GROUP_JIDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((jid) => jid.endsWith("@g.us"));
}

/** Set WHATSAPP_LOAD_COMPLETE_GROUP=true to send गाडी भरली back to the load group. */
function loadCompleteGroupEnabled() {
  return String(process.env.WHATSAPP_LOAD_COMPLETE_GROUP || "").trim().toLowerCase() === "true";
}

function slipAlreadySent(key) {
  const now = Date.now();
  const prev = recentLoadSlips.get(key);
  if (prev && now - prev < 45000) return true;
  recentLoadSlips.set(key, now);
  if (recentLoadSlips.size > 200) recentLoadSlips.delete(recentLoadSlips.keys().next().value);
  return false;
}

/** Load slip to the test admin numbers. Group गाडी भरली stays off unless WHATSAPP_LOAD_COMPLETE_GROUP=true. Never throws. */
export function scheduleAdminLoadWhatsApp(
  dispatch,
  { plants = 0, detail = "", photos = [] } = {}
) {
  if (!dispatch) return;
  if (isInstantDispatch(dispatch)) return;
  const images = photos.map(imageOf).filter(Boolean);
  setImmediate(() => {
    void (async () => {
      let villages = [];
      let source = dispatch;
      let remaining = "";
      let varieties = [];
      try {
        const fresh = dispatch?._id ? await Dispatch.findById(dispatch._id).lean() : null;
        if (fresh) source = fresh;
        villages = await villagesOfForDispatch(source);
        const left = await remainingVarietyCrates(source);
        remaining = left?.text || "";
        varieties = left?.varieties || [];
      } catch (err) {
        console.error("[adminLoadWhatsApp] village", err?.message || err);
      }
      const body = buildLoadSlipMessage(source, { plants, detail, villages, remaining });
      const filled = body.startsWith("गाडी भरली");
      const route = slipTargetsForBody(body);
      let targets =
        route.kind === "partial"
          ? await route.targetsPromise
          : [...(route.targets || vehicleSlipDmTargets())];
      if (filled && loadCompleteGroupEnabled() && route.kind !== "partial") {
        targets.push(...loadGroupJids());
      }
      const slipKey = `${source?.transportId || ""}|${filled ? "full" : "part"}|${images.length ? "photo" : "text"}|${plants}|${String(detail).slice(0, 80)}`;
      if (slipAlreadySent(slipKey)) return;
      if (remaining && varieties.length) {
        const { rememberSlipChoice } = await import("../services/secondaryHardeningDispatch/inbound.js");
        rememberSlipChoice(targets, {
          type: "hardening_slip_choice",
          transportId: String(source?.transportId || ""),
          dispatchId: String(source?._id || ""),
          varieties,
        });
      }
      const unique = [...new Set(targets.map((target) => String(target).trim()).filter(Boolean))];
      if (!unique.length) return;
      await Promise.all(unique.map((target) => sendSlip(target, body, images)));
    })().catch((err) => {
      reportWhatsAppTransportFailure(err, "admin-load");
      console.error("[adminLoadWhatsApp]", err?.message || err);
    });
  });
}
