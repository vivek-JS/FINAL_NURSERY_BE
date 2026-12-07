/**
 * WhatsApp GH unload.
 * `gh` lists pending ready-plant sowings.
 * `gh ready` receives a matching pending row, or creates an already-arrived sowing.
 * `gh pending` creates a sowing that stays not received.
 * `ghtaiwan` is added on Papaya from GH 15 slot settings when it is missing.
 */
import PlantCms from "../models/plantCms.model.js";
import Shade from "../models/shadeSchema.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import User from "../models/user.model.js";
import { createSlotsForNewSubtype } from "../controllers/plantcms.controller.js";
import {
  submitReadyPlantsReceive,
  submitReadyPlantsSow,
} from "../controllers/adminDirectSow.controller.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { getAdminNumbersFromEnv } from "./whatsappAlertService.js";
import { ghCommandAllowed, parseGhWhatsappMessage, varietyKey } from "./ghWhatsappSlipParser.service.js";

const SESSION_TTL_MS = 30 * 60 * 1000;
const sessions = new Map();
const seenMessageIds = new Set();

function chatKeyOf(msg) {
  return String(msg?.chatJid || msg?.from || "").trim();
}

function pruneSessions() {
  const now = Date.now();
  for (const [key, session] of sessions) {
    if (now - (session.at || 0) > SESSION_TTL_MS) sessions.delete(key);
  }
}

function getSession(chatKey) {
  pruneSessions();
  return sessions.get(chatKey) || null;
}

function setSession(chatKey, data) {
  pruneSessions();
  sessions.set(chatKey, { ...data, at: Date.now() });
}

function markSeen(id) {
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 400) {
    const first = seenMessageIds.values().next().value;
    if (first) seenMessageIds.delete(first);
  }
  return false;
}

function allowedGroupJids() {
  return [
    process.env.WHATSAPP_SOWING_GROUP_JID,
    process.env.WHATSAPP_ALLOWED_GROUP_JIDS,
    process.env.WHATSAPP_LOAD_GROUP_JIDS,
  ]
    .flatMap((value) => String(value || "").split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

function adminPhones() {
  return [process.env.ADMIN_PHONE, ...getAdminNumbersFromEnv()]
    .flatMap((value) => String(value || "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

function isAllowedSource(msg) {
  return ghCommandAllowed({
    chatJid: msg?.chatJid,
    from: msg?.from,
    groupJids: allowedGroupJids(),
    adminPhones: adminPhones(),
  });
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function istToday() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
  const [day, month, year] = parts.split("/");
  return { dmy: `${day}-${month}-${year}`, ymd: `${year}-${month}-${day}` };
}

function shiftYmd(ymd, days) {
  const [year, month, day] = String(ymd || "").split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + (Number(days) || 0));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

async function replyChat(msg, text) {
  const jid = msg?.chatJid || msg?.from;
  const body = String(text || "").trim();
  if (!body || !jid) return;
  try {
    if (typeof msg.reply === "function") {
      await msg.reply(body);
      return;
    }
  } catch {
    /* fall through */
  }
  await sendWhatsAppText(jid, body);
}

const DEFAULT_GH_SHED = "Vishalgad";

function formatList(rows) {
  const example = ["gh ready", "gh15 13000-123", "ghtaiwan 3000"];
  if (!rows.length) return ["कोणतीही GH pending नाही.", ...example].join("\n");
  const lines = ["GH pending"];
  rows.forEach((row, index) => {
    const name = [row.plantName, row.subtypeName].filter(Boolean).join(" ");
    lines.push(`${index + 1}) ${name} — ${fmt(row.plants)} — ${row.requestNumber || ""}`.trim());
  });
  lines.push("नंबर: 1 3");
  lines.push(...example);
  return lines.join("\n");
}

async function listPendingRows() {
  const docs = await SowingEntry.find({
    isIrrelevant: { $ne: true },
    $or: [{ readyPlantsReceived: false }, { shedName: /^pending/i }],
  })
    .sort({ createdAt: 1 })
    .limit(40)
    .select("requestNumber plantName subtypeName plantsSowed sowingRequestId readyPlantsReceived shedName")
    .lean();
  return docs.map((doc) => ({
    id: String(doc._id),
    requestId: doc.sowingRequestId ? String(doc.sowingRequestId) : "",
    requestNumber: doc.requestNumber || "",
    plantName: doc.plantName || "",
    subtypeName: doc.subtypeName || "",
    varietyKey: varietyKey(doc.subtypeName),
    plants: Math.max(0, Math.floor(Number(doc.plantsSowed) || 0)),
  }));
}

function findSubtype(plants, key) {
  for (const plant of plants) {
    const subtype = (plant.subtypes || []).find((row) => varietyKey(row?.name) === key);
    if (subtype) return { plant, subtype };
  }
  return null;
}

function hostPlant(plants) {
  return (
    plants.find((plant) => varietyKey(plant?.name) === "papaya") ||
    plants.find((plant) =>
      (plant.subtypes || []).some((row) => {
        const key = varietyKey(row?.name);
        return key === "gh15" || key === "taiwan";
      })
    ) ||
    null
  );
}

async function ensureVariety(plants, key) {
  const found = findSubtype(plants, key);
  if (found) return found;
  if (key !== "ghtaiwan") return { error: "variety not found" };
  const host = hostPlant(plants);
  if (!host?._id) return { error: "Papaya not found" };
  const plant = await PlantCms.findById(host._id);
  if (!plant) return { error: "Papaya not found" };
  const existing = (plant.subtypes || []).find((row) => varietyKey(row?.name) === "ghtaiwan");
  if (existing) {
    host.subtypes = plant.subtypes;
    return { plant, subtype: existing };
  }
  const source =
    (plant.subtypes || []).find((row) => varietyKey(row?.name) === "gh15") ||
    (plant.subtypes || []).find((row) => varietyKey(row?.name) === "taiwan");
  if (!source?.slotDays || !source.slotStartDate || !source.slotEndDate || !source.slotCapacity) {
    return { error: "GH 15 slot settings missing" };
  }
  plant.subtypes.push({
    name: "GH Taiwan",
    description: source.description || "",
    rates: Array.isArray(source.rates) ? source.rates : [],
    buffer: Number(source.buffer) || 0,
    plantReadyDays: Number(source.plantReadyDays) || 0,
    sowingMortality: source.sowingMortality ?? null,
    slotDays: source.slotDays,
    slotStartDate: source.slotStartDate,
    slotEndDate: source.slotEndDate,
    slotCapacity: source.slotCapacity,
    isBillable: source.isBillable === false ? false : true,
  });
  await plant.save();
  const added = plant.subtypes[plant.subtypes.length - 1];
  await createSlotsForNewSubtype(plant._id, added._id, added);
  host.subtypes = plant.subtypes;
  return { plant, subtype: added, createdSubtype: true };
}

async function officeUser() {
  return User.findOne({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: ["SUPER_ADMIN", "OFFICE_ADMIN", "ADMIN"] } },
      { jobTitle: { $in: ["SUPER_ADMIN", "OFFICE_ADMIN"] } },
    ],
  }).select("_id");
}

async function callSow(fn, body, user) {
  let statusCode = 200;
  let payload = null;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      payload = data;
      return this;
    },
  };
  await fn({ body, user }, res);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    message: payload?.message || `Save failed (${statusCode})`,
    data: payload?.data || {},
  };
}

function resolveShed(canonical, shades) {
  const q = String(canonical || "").trim().toLowerCase();
  if (!q) return "";
  const exact = (shades || []).find((row) => String(row?.name || "").trim().toLowerCase() === q);
  if (exact?.name) return exact.name;
  return canonical;
}

function takePending(pending, used, key, preferIds) {
  if (!preferIds?.length) return null;
  return (
    pending.find(
      (row) => row.varietyKey === key && !used.has(row.id) && preferIds.includes(row.id)
    ) || null
  );
}

function lineLabel(line, subtypeName, readyDate) {
  const mort = line.mortality > 0 ? ` · मर ${fmt(line.mortality)}` : "";
  const ready = readyDate ? ` · ready ${readyDate}` : "";
  return `${subtypeName || line.varietyToken} · ${line.shedName || DEFAULT_GH_SHED} · ${fmt(line.sellable)}${mort}${ready}`;
}

async function applyLine({ mode, line, pending, used, plants, user, shades, preferIds, today }) {
  if (line.error === "qty") return `❌ ${line.raw}: mortality is larger than the plants`;
  if (line.error) return `❌ ${line.raw}`;
  const ensured = await ensureVariety(plants, line.varietyKey);
  if (ensured.error) return `❌ ${line.varietyToken}: ${ensured.error}`;
  const shedName = resolveShed(line.shedName || DEFAULT_GH_SHED, shades);
  const subtypeName = ensured.subtype?.name || line.varietyToken;
  const readyDate = shiftYmd(today.ymd, line.readyInDays || 0);
  const note = `WhatsApp gh ${mode} · ${line.plants} plants · mortality ${line.mortality} · ready ${readyDate}`;
  if (mode === "ready") {
    const row = takePending(pending, used, line.varietyKey, preferIds);
    if (row) {
      if (!row.requestId) return `❌ ${lineLabel(line, subtypeName, readyDate)}: no sowing request`;
      used.add(row.id);
      const saved = await callSow(
        submitReadyPlantsReceive,
        {
          requestId: row.requestId,
          batchNumber: today.dmy,
          plants: line.plants,
          mortalityPlants: line.mortality,
          shedName,
          readyDate,
          laboursLadies: 1,
          laboursGents: 0,
        },
        user
      );
      if (!saved.ok) return `❌ ${lineLabel(line, subtypeName, readyDate)}: ${saved.message}`;
      return `✅ ${lineLabel(line, subtypeName, readyDate)} · received ${row.requestNumber || ""}`.trim();
    }
  }
  const saved = await callSow(
    submitReadyPlantsSow,
    {
      plantId: String(ensured.plant._id),
      subtypeId: String(ensured.subtype._id),
      plantsSowed: line.plants,
      mortalityPlants: line.mortality,
      shedName: mode === "pending" ? "Pending receive" : shedName,
      batchNumber: mode === "pending" ? "" : today.dmy,
      readyDate,
      sowDate: today.ymd,
      pendingReceive: mode === "pending",
      laboursLadies: mode === "pending" ? 0 : 1,
      laboursGents: 0,
      notes: note,
    },
    user
  );
  if (!saved.ok) return `❌ ${lineLabel(line, subtypeName, readyDate)}: ${saved.message}`;
  const word = mode === "pending" ? "pending" : "new sowing";
  const created = ensured.createdSubtype ? " · GH Taiwan added" : "";
  return `✅ ${lineLabel(line, subtypeName, readyDate)} · ${word} ${saved.data.requestNumber || ""}${created}`.trim();
}

export async function recordGhWhatsappSlip({ mode, lines, preferIds }) {
  return applySlip({ mode, lines, preferIds });
}

async function applySlip({ mode, lines, preferIds }) {
  const user = await officeUser();
  if (!user?._id) return "❌ Office user not found";
  const [pending, plants, shades] = await Promise.all([
    mode === "ready" ? listPendingRows() : Promise.resolve([]),
    PlantCms.find({}).select("name sowingAllowed subtypes").lean(),
    Shade.find({ isActive: { $ne: false } }).select("name").lean(),
  ]);
  const used = new Set();
  const today = istToday();
  const replies = [];
  for (const line of lines) {
    try {
      replies.push(
        await applyLine({ mode, line, pending, used, plants, user, shades, preferIds, today })
      );
    } catch (err) {
      replies.push(`❌ ${line.raw || line.varietyToken || "line"}: ${err?.message || err}`);
    }
  }
  return replies.join("\n");
}

export async function handleGhWhatsappInboundMessage(msg) {
  const text = String(msg?.body || "").trim();
  if (!text) return { handled: false };
  const parsed = parseGhWhatsappMessage(text);
  if (!parsed) return { handled: false };
  const chatKey = chatKeyOf(msg);
  const session = getSession(chatKey);
  if (parsed.kind === "pick" && session?.type !== "gh_list") return { handled: false };
  if (!isAllowedSource(msg)) {
    const chat = String(msg?.chatJid || "");
    console.log(`[GH inbound] skipped ${parsed.kind} ${chat.endsWith("@g.us") ? "group" : "dm"}`);
    return { handled: false };
  }

  const messageId = String(msg?.id?._serialized || msg?.id?.id || "").trim();
  if (markSeen(messageId)) return { handled: true, reason: "duplicate" };

  try {
    if (parsed.kind === "list") {
      const rows = await listPendingRows();
      setSession(chatKey, { type: "gh_list", rows, selectedIds: [] });
      await replyChat(msg, formatList(rows));
      return { handled: true, reason: "gh_list" };
    }

    if (parsed.kind === "pick") {
      const rows = session?.rows || [];
      const chosen = parsed.numbers.map((n) => rows[n - 1]).filter(Boolean);
      if (!chosen.length) {
        await replyChat(msg, "नंबर चुकीचा आहे.\ngh");
        return { handled: true, reason: "gh_pick_miss" };
      }
      setSession(chatKey, {
        type: "gh_list",
        rows,
        selectedIds: chosen.map((row) => row.id),
      });
      const names = chosen.map((row) => `${row.plantName} ${row.subtypeName}`.trim()).join("\n");
      await replyChat(msg, `${names}\ngh ready\ngh15 13000-123`);
      return { handled: true, reason: "gh_pick" };
    }

    if (!parsed.lines.length) {
      await replyChat(
        msg,
        parsed.kind === "pending"
          ? "gh pending\nghtaiwan 3000"
          : "gh ready\ngh15 13000-123\nghtaiwan 3000"
      );
      return { handled: true, reason: "gh_empty" };
    }

    const preferIds = session?.type === "gh_list" ? session.selectedIds || [] : [];
    const reply = await applySlip({ mode: parsed.kind, lines: parsed.lines, preferIds });
    if (parsed.kind === "ready") sessions.delete(chatKey);
    await replyChat(msg, reply);
    return { handled: true, reason: parsed.kind === "pending" ? "gh_pending" : "gh_ready" };
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
    return { handled: true, reason: "gh_error" };
  }
}
