/**
 * Parse + store sales "My Commitment Sheet" WhatsApp posts (date-wise).
 * Separate from farmer visits.
 */
import User from "../models/user.model.js";
import WhatsAppSalesCommitment from "../models/whatsappSalesCommitment.model.js";
import { todayIstYmd } from "./farmerVisitSummary.service.js";

export function looksLikeCommitmentSheet(text = "") {
  const raw = String(text || "").trim();
  if (!raw) return false;
  return /commitment\s*sheet/i.test(raw);
}

/** Pull numbered plan lines from a commitment sheet body. */
export function parseCommitmentSheetItems(text = "") {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const items = [];
  for (const line of raw.split(/\n+/)) {
    const cleaned = String(line || "")
      .replace(/^[.★*\s]+/, "")
      .replace(/[★*]+/g, "")
      .trim();
    if (!cleaned) continue;
    if (/commitment\s*sheet/i.test(cleaned)) continue;
    if (/^good\s*morning/i.test(cleaned)) continue;
    const numbered = cleaned.match(/^\s*\d+\s*[).~\-:]+\s*(.+)$/);
    if (numbered?.[1]) {
      items.push(numbered[1].replace(/^~\s*/, "").trim());
      continue;
    }
    // Same-line "1) … 2) …" without newlines
    const inline = [...cleaned.matchAll(/\d+\s*[).~\-:]+\s*([^0-9]+?)(?=\d+\s*[).~\-:]|$)/g)];
    if (inline.length >= 2) {
      for (const m of inline) {
        const part = String(m[1] || "").trim();
        if (part && !/^good\s*morning/i.test(part)) items.push(part);
      }
    }
  }
  // Dedupe while keeping order
  const seen = new Set();
  return items.filter((item) => {
    const key = item.toLowerCase().replace(/\s+/g, " ");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function phone10(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

async function resolveEmployee(phone) {
  if (!phone) return null;
  const asNum = Number(phone);
  return User.findOne({
    $or: [{ phoneNumber: asNum }, { phoneNumber: phone }, { phoneNumber: `91${phone}` }],
    isDisabled: { $ne: true },
  })
    .select("_id name phoneNumber")
    .lean();
}

export async function recordSalesCommitment({
  commitmentDate = todayIstYmd(),
  employeePhone10,
  employeeUser = null,
  employeeName = "",
  rawMessage = "",
  whatsappMessageId = "",
  groupJid = "",
  groupSubject = "",
}) {
  const phone = phone10(employeePhone10);
  if (!phone) throw new Error("employee phone required");
  if (!looksLikeCommitmentSheet(rawMessage)) throw new Error("not a commitment sheet");

  const items = parseCommitmentSheetItems(rawMessage);
  const uniqueKey = `${commitmentDate}|${phone}`;
  const displayName = String(employeeUser?.name || employeeName || "").trim();

  const doc = await WhatsAppSalesCommitment.findOneAndUpdate(
    { uniqueKey },
    {
      $set: {
        commitmentDate,
        employeePhone10: phone,
        employeeUserId: employeeUser?._id || null,
        employeeName: displayName,
        rawMessage: String(rawMessage || "").trim(),
        items,
        groupJid: groupJid || "",
        groupSubject: groupSubject || "",
        source: "whatsapp",
        ...(whatsappMessageId ? { whatsappMessageId } : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return { created: Boolean(doc), commitment: doc?.toObject?.() || doc, items };
}

export async function handleSalesCommitmentInboundMessage(msg, { phone10: phone, groupSubject = "" } = {}) {
  const body = String(msg?.body || "").trim();
  if (!looksLikeCommitmentSheet(body)) return { handled: false, reason: "not_commitment" };

  const chatJid = String(msg.chatJid || msg.from || "").trim();
  const msgId = String(msg.id?._serialized || msg.id?.id || msg.id || "").trim();
  const pushName = String(msg._data?.notifyName || msg._data?.pushname || "").trim();
  const employeePhone = phone10(phone || msg.senderPhone || msg.author);
  if (!employeePhone) return { handled: false, reason: "no_sender_phone" };

  const employee = await resolveEmployee(employeePhone);
  const commitmentDate = todayIstYmd(msg.timestamp instanceof Date ? msg.timestamp : new Date());

  const saved = await recordSalesCommitment({
    commitmentDate,
    employeePhone10: employeePhone,
    employeeUser: employee,
    employeeName: pushName,
    rawMessage: body,
    whatsappMessageId: msgId,
    groupJid: chatJid,
    groupSubject,
  });

  return {
    handled: true,
    reason: "commitment_saved",
    commitmentId: saved.commitment?._id,
    items: saved.items,
  };
}

export async function getSalesCommitmentBoard({ commitmentDate = todayIstYmd() } = {}) {
  const rows = await WhatsAppSalesCommitment.find({ commitmentDate }).sort({ updatedAt: 1 }).lean();
  return {
    commitmentDate,
    count: rows.length,
    employees: rows.map((row) => ({
      key: row.uniqueKey || `${row.commitmentDate}|${row.employeePhone10}`,
      phone10: row.employeePhone10 || "",
      name: String(row.employeeName || "").split("(")[0].trim() || row.employeePhone10 || "Sales",
      fullName: row.employeeName || "",
      items: Array.isArray(row.items) ? row.items : [],
      rawMessage: row.rawMessage || "",
      updatedAt: row.updatedAt || null,
    })),
  };
}
