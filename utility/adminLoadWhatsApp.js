import Order from "../models/order.model.js";
import {
  formatVarietyCratesReply,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "../services/hardeningWhatsappLoadParser.service.js";
import {
  getAdminNumbersFromEnv,
  sendWhatsAppMessage,
} from "../services/whatsappAlertService.js";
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
      const match = bit.match(/^(.*?)\/([^:]+):(\d+)/);
      if (!match) {
        lines.push(bit.trim());
        continue;
      }
      const shed = shedMr(match[1]);
      const batch = match[2].trim();
      const qty = Number(match[3]) || 0;
      const tail = [crop, variety, batch].filter(Boolean).join(" ");
      lines.push(`${shed} मधून ${qty} रोपे ${tail}`.replace(/\s+/g, " ").trim());
    }
  }
  return { updated, lines };
}

export function buildLoadSlipMessage(
  dispatch,
  { plants = 0, detail = "", villages = [], updated = false } = {}
) {
  const parsed = parseLoadDetail(detail);
  const qty = Math.max(0, Math.floor(Number(plants) || 0));
  const name = String(dispatch?.driverName || "").trim();
  const mobile = String(dispatch?.driverMobile || "").trim();
  const driver = mobile && name && !name.includes(mobile) ? `${name} (${mobile})` : name || mobile;
  const places = [...new Set(villages.map((v) => String(v || "").trim()).filter(Boolean))];
  const loadLine = parsed.lines.join(", ");
  return [
    parsed.updated || updated ? "अपडेटेड गाडी" : "गाडी भरली",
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

async function villagesOf(dispatch) {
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

/** Vehicle, number, crates and plants for the admin WhatsApp. */
export function buildAdminDispatchMessage(dispatch, { cancelled = false } = {}) {
  const grouped = new Map();
  for (const row of dispatch?.plantsDetails || []) {
    const split = splitDispatchPlantLabel(row?.name);
    const plant = split.plant || "";
    const variety = split.variety || String(row?.name || "").trim();
    const key = `${plant}\0${variety}`;
    const pieces = piecesFromCrates(row?.crates);
    if (!pieces.length) {
      const plants = Number(row?.totalPlants ?? row?.quantity) || 0;
      if (plants > 0) pieces.push({ cavityName: "", crates: 0, plants });
    }
    if (!pieces.length) continue;
    const cur = grouped.get(key) || { plant, variety, pieces: [] };
    cur.pieces.push(...pieces);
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

function adminNumberTargets() {
  return getAdminNumbersFromEnv().filter((target) => !isGroupJid(target));
}

/** After create or cancel, tell the admin numbers. Never throws. */
export function scheduleAdminDispatchWhatsApp(dispatch, { cancelled = false } = {}) {
  const targets = adminNumberTargets();
  if (!targets.length || !dispatch) return;
  const body = buildAdminDispatchMessage(dispatch, { cancelled });
  setImmediate(() => {
    void Promise.all(targets.map((target) => sendSlip(target, body, []))).catch((err) => {
      reportWhatsAppTransportFailure(err, "admin-dispatch");
      console.error("[adminDispatchWhatsApp]", err?.message || err);
    });
  });
}

/** Test recipient only. The load group stays quiet until this is opened up. */
const LOAD_SLIP_TEST_NUMBER = "7588686453";

/** Load slip to the test admin number. Never the group. Never throws. */
export function scheduleAdminLoadWhatsApp(
  dispatch,
  { plants = 0, detail = "", photos = [] } = {}
) {
  const targets = [LOAD_SLIP_TEST_NUMBER];
  if (!targets.length) return;
  const images = photos.map(imageOf).filter(Boolean);
  setImmediate(() => {
    void (async () => {
      let villages = [];
      try {
        villages = await villagesOf(dispatch);
      } catch (err) {
        console.error("[adminLoadWhatsApp] village", err?.message || err);
      }
      const body = buildLoadSlipMessage(dispatch, { plants, detail, villages });
      await Promise.all(targets.map((target) => sendSlip(target, body, images)));
    })().catch((err) => {
      reportWhatsAppTransportFailure(err, "admin-load");
      console.error("[adminLoadWhatsApp]", err?.message || err);
    });
  });
}
