/**
 * WhatsApp komb sowing. Papaya only, no packets, no mortality.
 * Does not handle vehicle load or return messages.
 */
import PlantCms from "../models/plantCms.model.js";
import User from "../models/user.model.js";
import { submitDirectSow } from "../controllers/adminDirectSow.controller.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { getAdminNumbersFromEnv } from "./whatsappAlertService.js";
import {
  formatKombOfficeSlip,
  matchPapayaSubtype,
  parseKombWhatsappMessage,
} from "./kombWhatsappSlipParser.service.js";

const seenMessageIds = new Set();

const HELP = [
  "komb w46 5000",
  "komb w-46 5000 5",
  "komb taiwan 5000",
  "कोंब 15noor 2000",
  "komb pandurang 1270",
].join("\n");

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

function phoneDigits(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function adminPhones() {
  return [process.env.ADMIN_PHONE, ...getAdminNumbersFromEnv()]
    .flatMap((value) => String(value || "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

function kombAllowed({ chatJid, from, groupJids = [], adminPhones: phones = [] }) {
  const ids = [chatJid, from].map((value) => String(value || "").trim()).filter(Boolean);
  const groups = groupJids.map((value) => String(value || "").trim()).filter(Boolean);
  if (ids.some((id) => groups.includes(id))) return true;
  if (String(chatJid || "").endsWith("@g.us")) return false;
  const allowed = new Set(phones.map(phoneDigits).filter(Boolean));
  return ids.some((id) => {
    if (id.endsWith("@g.us")) return false;
    const phone = phoneDigits(id.split("@")[0]);
    return phone && allowed.has(phone);
  });
}

function istTodayYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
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

async function officeUser() {
  return User.findOne({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: ["SUPER_ADMIN", "SUPERADMIN", "OFFICE_ADMIN", "OFFICEADMIN"] } },
      { jobTitle: { $in: ["SUPER_ADMIN", "SUPERADMIN", "OFFICE_ADMIN", "OFFICEADMIN"] } },
    ],
  }).select("_id role jobTitle");
}

async function callSow(body, user) {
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
  await submitDirectSow({ body, user }, res);
  return {
    ok: statusCode >= 200 && statusCode < 300 && payload?.success !== false,
    message: payload?.message || `Save failed (${statusCode})`,
    data: payload?.data || {},
  };
}

function lineError(line) {
  const raw = line.raw || line.varietyToken || "komb";
  if (line.error === "variety") return `❌ ${raw}: variety`;
  if (line.error === "qty") return `❌ ${raw}: quantity`;
  if (line.error === "days") return `❌ ${raw}: days must be 0–365`;
  if (line.error === "date") return `❌ ${raw}: date`;
  if (line.error === "missing") return `❌ ${line.varietyToken || line.varietyKey}: not on Papaya`;
  return `❌ ${raw}`;
}

async function applyLine(line, plants, user, today) {
  if (line.error) return lineError(line);
  const matched = matchPapayaSubtype(plants, line.varietyKey);
  if (!matched) {
    return lineError({ ...line, error: "missing" });
  }
  const sowDate = line.sowDate || today;
  const readyDays = line.readyDays;
  const saved = await callSow(
    {
      kind: "komb",
      plantId: String(matched.plant._id),
      subtypeId: String(matched.subtype._id),
      plantsSowed: line.plants,
      sowDate,
      date: sowDate,
      plantReadyDays: readyDays,
      readyDate: shiftYmd(sowDate, readyDays),
      shedName: "Office",
      notes: "Komb",
      packetsUsed: 0,
    },
    user
  );
  if (!saved.ok) return `❌ ${line.varietyToken || line.varietyKey}: ${saved.message}`;
  const days = Number.isFinite(Number(saved.data.plantReadyDays))
    ? Number(saved.data.plantReadyDays)
    : readyDays;
  const slip = formatKombOfficeSlip({
    sowDate,
    plantName: matched.plant.name,
    subtypeName: matched.subtype.name,
    plants: line.plants,
    readyDays: days,
  });
  const requestNumber = saved.data.requestNumber ? `\n✅ ${saved.data.requestNumber}` : "\n✅";
  return `${slip}${requestNumber}`;
}

export async function handleKombWhatsappInboundMessage(msg) {
  const text = String(msg?.body || "").trim();
  if (!text || msg?.fromMe || msg?.isStatus) return { handled: false };
  const parsed = parseKombWhatsappMessage(text);
  if (!parsed) return { handled: false };

  const allowed = kombAllowed({
    chatJid: msg?.chatJid,
    from: msg?.from,
    groupJids: allowedGroupJids(),
    adminPhones: adminPhones(),
  });
  if (!allowed) {
    console.log(`[Komb inbound] skipped ${String(msg?.chatJid || "").endsWith("@g.us") ? "group" : "dm"}`);
    return { handled: false };
  }

  const messageId = String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
  if (markSeen(messageId)) return { handled: true, reason: "duplicate" };

  try {
    if (!parsed.lines.length) {
      await replyChat(msg, HELP);
      return { handled: true, reason: "komb_help" };
    }
    const user = await officeUser();
    if (!user?._id) {
      await replyChat(msg, "❌ Office user not found");
      return { handled: true, reason: "komb_no_user" };
    }
    const plants = await PlantCms.find({}).select("name sowingAllowed subtypes").lean();
    const today = istTodayYmd();
    const replies = [];
    for (const line of parsed.lines) {
      try {
        replies.push(await applyLine(line, plants, user, today));
      } catch (err) {
        replies.push(`❌ ${line.raw || line.varietyToken || "komb"}: ${err?.message || err}`);
      }
    }
    if (replies.some((row) => row.startsWith("❌"))) replies.push(HELP);
    await replyChat(msg, replies.join("\n\n"));
    return { handled: true, reason: "komb", lines: parsed.lines.length };
  } catch (err) {
    await replyChat(msg, `❌ ${err?.message || err}`);
    return { handled: true, reason: "komb_error" };
  }
}
