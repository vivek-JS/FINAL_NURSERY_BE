/**
 * Inbound WhatsApp "आजची लागवड" (Secondary Lagwad) slip handler.
 * Parses shed blocks (R1/R2/R3), resolves batch from DispatchBatch (falling back
 * to Banana G9 if missing/unset), matches shed name against Shade, and saves a
 * pending slip for Office Admin / Super Admin approval.
 */
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantCms from "../models/plantCms.model.js";
import Shade from "../models/shadeSchema.model.js";
import WhatsAppLagwadPending from "../models/whatsappLagwadPending.model.js";
import {
  batchNumbersMatch,
  formatLagwadSaveReply,
  looksLikeLagwadSlipMessage,
  parseAnyLagwadSlip,
} from "./lagwadWhatsappSlipParser.service.js";
import { alertAdmins } from "./whatsappAlertService.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { splitLagwadQtyForSlot } from "../utility/lagwadSlotPlantsSplit.js";

const DEFAULT_CAVITY = 104;
const seenMessageIds = new Set();

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
}

function jidListFromEnv(...parts) {
  return parts
    .join(",")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function allowedLagwadGroupJids() {
  return [
    ...new Set(
      jidListFromEnv(
        process.env.WHATSAPP_ALLOWED_GROUP_JIDS,
        process.env.WHATSAPP_SOWING_GROUP_JID,
        process.env.WHATSAPP_HARDENING_GROUP_JIDS,
        process.env.WHATSAPP_LOAD_GROUP_JIDS
      )
    ),
  ];
}

async function isAllowedLagwadSource(chatJid) {
  const jid = String(chatJid || "").trim();
  if (!jid) return false;
  if (!jid.endsWith("@g.us")) {
    return String(process.env.WHATSAPP_LAGWAD_DM_ALLOWED || "true").toLowerCase() !== "false";
  }
  const allowed = new Set(allowedLagwadGroupJids());
  try {
    const { getAllowedGroupJids } = await import("./whatsapp/connection.js");
    for (const j of getAllowedGroupJids() || []) allowed.add(j);
  } catch (_) {
    // connection not ready during tests
  }
  return allowed.has(jid);
}

function matchShadeName(rawShed, shades) {
  const q = String(rawShed || "").trim().toLowerCase();
  if (!q) return "";
  const exact = shades.find((s) => String(s.name || "").trim().toLowerCase() === q);
  if (exact) return exact.name;
  const partial = shades.find((s) => String(s.name || "").toLowerCase().includes(q));
  if (partial) return partial.name;
  return rawShed;
}

async function replyChat(msg, text) {
  const jid = msg.chatJid || msg.from;
  const body = String(text || "").trim();
  if (!body || !jid) return null;
  try {
    if (typeof msg.reply === "function") {
      const r = await msg.reply(body);
      if (r?.ok !== false) return r?.messageId || r?.key?.id || "sent";
    }
  } catch {
    /* fall through */
  }
  const r = await sendWhatsAppText(jid, body);
  return r?.messageId || null;
}

async function loadBananaG9Default() {
  const banana = await PlantCms.findOne({ name: /^banana$/i })
    .select("_id name subtypes._id subtypes.name")
    .lean();
  if (!banana) return { plantId: null, plantName: "Banana", subtypeId: null, subtypeName: "G9" };
  const g9 = (banana.subtypes || []).find((st) => /^g\s*9$/i.test(String(st.name || "").trim()));
  return {
    plantId: banana._id,
    plantName: banana.name,
    subtypeId: g9?._id || banana.subtypes?.[0]?._id || null,
    subtypeName: g9?.name || banana.subtypes?.[0]?.name || "G9",
  };
}

export async function buildLagwadPendingItems(parsed) {
  const [batches, shades, plants, bananaG9] = await Promise.all([
    DispatchBatch.find({ isActive: { $ne: false } })
      .select("_id batchNumber plantCmsId plantSubtypeId")
      .lean(),
    Shade.find({ isActive: { $ne: false } }).select("name").lean(),
    PlantCms.find({}).select("_id name subtypes._id subtypes.name").lean(),
    loadBananaG9Default(),
  ]);

  const plantById = new Map(plants.map((p) => [String(p._id), p]));

  return (parsed.items || []).map((it) => {
    const matchedBatch = batches.find((b) => batchNumbersMatch(b.batchNumber, it.batchNumber)) || null;
    let plantId = matchedBatch?.plantCmsId || null;
    let subtypeId = matchedBatch?.plantSubtypeId || null;
    let plantName = "";
    let subtypeName = "";
    let defaultedToBananaG9 = false;

    if (plantId) {
      const p = plantById.get(String(plantId));
      plantName = p?.name || "";
      const st = (p?.subtypes || []).find((s) => String(s._id) === String(subtypeId));
      subtypeName = st?.name || "";
    }

    if (!plantId || !subtypeId) {
      plantId = bananaG9.plantId;
      plantName = bananaG9.plantName;
      subtypeId = bananaG9.subtypeId;
      subtypeName = bananaG9.subtypeName;
      defaultedToBananaG9 = true;
    }

    const r1 = Number(it.sizeSplit?.R1) || 0;
    const r2 = Number(it.sizeSplit?.R2) || 0;
    const r3 = Number(it.sizeSplit?.R3) || 0;
    const readyUnload = Boolean(it.readyUnload);
    const expected = readyUnload
      ? { expectedPlants: r1 + r2 + r3, expectedMortality: 0 }
      : ["R1", "R2", "R3"].reduce(
          (sum, code) => {
            const qty = code === "R1" ? r1 : code === "R2" ? r2 : r3;
            const split = splitLagwadQtyForSlot(qty, 10);
            return {
              expectedPlants: sum.expectedPlants + split.actualPlants,
              expectedMortality: sum.expectedMortality + split.expectedMortality,
            };
          },
          { expectedPlants: 0, expectedMortality: 0 }
        );

    return {
      rawLine: it.rawLine || "",
      rawShed: it.rawShed || "",
      pollyhouse: matchShadeName(it.rawShed, shades),
      batchNumber: matchedBatch?.batchNumber || it.batchNumber || "",
      batchId: matchedBatch?._id || null,
      batchFound: Boolean(matchedBatch),
      plantId,
      plantName,
      subtypeId,
      subtypeName,
      defaultedToBananaG9,
      sizeSplit: { R1: r1, R2: r2, R3: r3 },
      cupQty: Math.max(0, Math.floor(Number(it.cupQty) || 0)),
      ellipotQty: Math.max(0, Math.floor(Number(it.ellipotQty) || 0)),
      readyUnloadNote: String(it.readyUnloadNote || "").trim(),
      readyUnloadKind: String(it.readyUnloadKind || "").trim(),
      inwardLabel: String(it.inwardLabel || "").trim(),
      totalPlants: r1 + r2 + r3,
      expectedPlants: expected.expectedPlants,
      expectedMortality: expected.expectedMortality,
      mortalityPct: readyUnload ? 0 : 10,
      cavity: DEFAULT_CAVITY,
      recorded: false,
      recordError: "",
    };
  });
}

export async function handleLagwadSlipInboundMessage(msg) {
  const from = String(msg?.chatJid || msg?.from || "").trim();
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };

  const text = String(msg.body || "").trim();
  if (!looksLikeLagwadSlipMessage(text)) return { handled: false, reason: "not_lagwad_slip" };
  if (!(await isAllowedLagwadSource(from))) return { handled: false, reason: "source_not_allowed" };

  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate" };
  if (msgId) {
    const exists = await WhatsAppLagwadPending.exists({ whatsappMessageId: msgId });
    if (exists) {
      markSeen(msgId);
      return { handled: true, reason: "duplicate_db" };
    }
  }
  markSeen(msgId);

  const parsed = parseAnyLagwadSlip(text);
  if (!parsed?.items?.length) return { handled: false, reason: "no_items" };

  const items = await buildLagwadPendingItems(parsed);
  const inwardDate = parsed.inwardDate || new Date().toISOString().slice(0, 10);

  const doc = await WhatsAppLagwadPending.create({
    status: "pending",
    slipKind: parsed.slipKind || "standard",
    whatsappMessageId: msgId || undefined,
    groupJid: from,
    senderPhone: msg._data?.notifyName || "",
    rawMessage: text,
    inwardDate,
    laboursLadies: parsed.laboursLadies || 0,
    laboursGents: parsed.laboursGents || 0,
    reportedTotal: parsed.reportedTotal || 0,
    calculatedTotal: parsed.calculatedTotal || 0,
    items,
  });

  console.log(`[LagwadInbound] saved pending id=${doc._id} items=${items.length} date=${inwardDate}`);

  const readyTitle = parsed.slipKind === "ready_sb_unload" ? "Ready SB unload" : "Lagwad";
  const lines = [
    `🌱 *WhatsApp ${readyTitle} — Pending Approval*`,
    `Date: ${inwardDate} | Total: ${(parsed.calculatedTotal || 0).toLocaleString("en-IN")}`,
    ...items.map(
      (it) =>
        `• ${it.pollyhouse || it.rawShed} (${it.batchNumber || "No batch"}${it.batchFound ? "" : " ⚠ NOT FOUND"}): ${it.totalPlants.toLocaleString("en-IN")}`
    ),
    `Open ERP Plant Pipeline to review & approve.`,
  ];
  await alertAdmins(lines.join("\n"), { tag: "whatsapp-lagwad-pending" }).catch(() => {});
  await replyChat(msg, formatLagwadSaveReply(parsed, items)).catch(() => {});

  return { handled: true, pendingId: doc._id };
}
