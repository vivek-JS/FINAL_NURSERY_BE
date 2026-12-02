import {
  getAdminNumbersFromEnv,
  sendWhatsAppMessage,
} from "../services/whatsappAlertService.js";
import {
  isWhatsAppReady,
  reportWhatsAppTransportFailure,
  waitUntilWhatsAppReady,
} from "../services/whatsapp/connection.js";

function shedMr(raw) {
  const s = String(raw || "").toLowerCase();
  if (!s || s.startsWith("pending")) return "";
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

function dayText(value) {
  const raw = String(value || "").trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}-${iso[2]}-${iso[1]}`;
  return raw;
}

/** Marathi note for a ready-plants entry, or for the truck that brought it. */
export function readyPlantsAdminMessage(info = {}) {
  const name = [cropMr(info.plant), varietyMr(info.variety)].filter(Boolean).join(" ");
  const plants = Math.max(0, Math.floor(Number(info.plants) || 0));
  const shed = shedMr(info.shed);
  const batch = String(info.batch || "").trim();
  const showBatch = batch && !/^PENDING-/i.test(batch) && !/^RCV-/i.test(batch);
  const ready = dayText(info.readyDate);
  const days = Number.isFinite(Number(info.readyDays))
    ? Math.max(0, Math.floor(Number(info.readyDays)))
    : null;
  const ladies = Math.max(0, Math.floor(Number(info.ladies) || 0));
  const gents = Math.max(0, Math.floor(Number(info.gents) || 0));
  const labour = [ladies ? `स्त्रिया ${ladies}` : "", gents ? `पुरुष ${gents}` : ""]
    .filter(Boolean)
    .join(" · ");
  const plantLine = plants && name ? `${plants} रोपे ${name}` : name || (plants ? `${plants} रोपे` : "");

  if (info.vehicle) {
    const from = shed ? `${shed} मधून ${plantLine}` : plantLine;
    return ["गाडी आली", from, showBatch ? `बॅच ${batch}` : "", ready ? `तयार ${ready}` : "", days != null ? `${days} दिवस` : "", labour]
      .filter(Boolean)
      .join("\n");
  }

  if (info.arrived) {
    const from = shed ? `${shed} मधून ${plantLine}` : plantLine;
    return ["तयार रोपे मिळाली", from, showBatch ? `बॅच ${batch}` : "", ready ? `तयार ${ready}` : "", days != null ? `${days} दिवस` : "", labour]
      .filter(Boolean)
      .join("\n");
  }

  return [
    "तयार रोपे नोंद",
    name,
    plants ? `${plants} रोपे` : "",
    ready ? `तयार ${ready}` : "",
    days != null ? `${days} दिवस` : "",
    "गाडी अजून आलेली नाही",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Admin WhatsApp. Never throws. */
export function scheduleAdminReadyPlantsWhatsApp(info) {
  const numbers = getAdminNumbersFromEnv();
  if (!numbers.length) return;
  const body = readyPlantsAdminMessage(info);
  if (!body) return;
  setImmediate(() => {
    void (async () => {
      if (process.env.WHATSAPP_ALERTS_ENABLED !== "true") return;
      if (!isWhatsAppReady) {
        const ready = await waitUntilWhatsAppReady(60000);
        if (!ready) return;
      }
      await Promise.all(numbers.map((number) => sendWhatsAppMessage(number, body)));
      console.log("[adminReadyPlantsWhatsApp] sent", info.vehicle ? "vehicle" : info.arrived ? "received" : "entry");
    })().catch((err) => {
      reportWhatsAppTransportFailure(err, "admin-ready-plants");
      console.error("[adminReadyPlantsWhatsApp]", err?.message || err);
    });
  });
}
