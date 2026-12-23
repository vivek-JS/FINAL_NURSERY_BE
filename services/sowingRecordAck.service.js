/**
 * WhatsApp acknowledgement after a sowing slip is entered in ERP.
 */

import { sendWhatsAppText } from "./whatsapp/transport.js";

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function dmy(ymd) {
  const match = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(ymd || "").trim();
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function buildSowingRecordAckMessage({ sowDate, items = [] } = {}) {
  const lines = ["Sowing record झाली आहे"];
  const date = dmy(sowDate);
  if (date) lines.push(`दिनांक ${date}`);
  for (const item of items || []) {
    const plants = Number(item?.plantsSowed) || 0;
    if (plants <= 0) continue;
    const crop = item.plantName || item.rawCrop || "";
    const variety = item.subtypeName || item.rawVariety || "";
    const name = [crop, variety].filter(Boolean).join(" ");
    lines.push(`• ${name} — ${fmt(plants)}`);
  }
  return lines.join("\n").trim();
}

function sowingGroupJid() {
  return (
    String(process.env.WHATSAPP_SOWING_GROUP_JID || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)[0] || ""
  );
}

export function ackTargetJid(groupJid) {
  const raw = String(groupJid || "").trim();
  if (raw.endsWith("@g.us") || raw.endsWith("@s.whatsapp.net")) return raw;
  return sowingGroupJid();
}

export async function sendSowingRecordAck({ groupJid, sowDate, items } = {}) {
  const text = buildSowingRecordAckMessage({ sowDate, items });
  const jid = ackTargetJid(groupJid);
  if (!text || !jid) return { ok: false, reason: "missing_target_or_text", text, jid };
  const result = await sendWhatsAppText(jid, text);
  return { ...result, text, jid };
}
