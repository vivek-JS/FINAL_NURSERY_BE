/**
 * Easy inventory slips in an allowed group or a booking group.
 * A seed order is created when every line matches the Ram Agri catalog.
 * Stock is only a reply. Purchase, sell, and both returns are saved and do not move stock.
 */
import { createAgriSalesOrder } from "../controllers/agriSalesOrder.controller.js";
import Merchant from "../models/merchant.model.js";
import RamAgriInputsProduct from "../models/ramAgriInputsProduct.model.js";
import Supplier from "../models/supplier.model.js";
import User from "../models/user.model.js";
import WhatsAppInventorySlip from "../models/whatsappInventorySlip.model.js";
import { extractSupplierInvoice } from "./gemini.service.js";
import { isBookingOrderGroupSubject, looseKey } from "./bookingWhatsappOrderParser.service.js";
import {
  inventorySlipKind,
  nameMatches,
  parseInventorySlip,
} from "./inventoryWhatsappSlipParser.service.js";
import { allowedGroupJids } from "./whatsapp/transport.js";

const seenMessageIds = new Set();

const MISSING = {
  mobile: "१० अंकी मोबाईल टाका",
  name: "नाव टाका",
  place: "जिल्हा तालुका गाव एका ओळीत टाका",
  product: "पीक वाण संख्या टाका",
  party: "नाव टाका",
  crop: "पीक टाका",
};

const SAVED_TITLE = {
  purchase: "खरेदी नोंदली",
  sell: "विक्री नोंदली",
  sell_return: "विक्री परत नोंदली",
  purchase_return: "खरेदी परत नोंदली",
};

function markSeen(id) {
  if (!id) return;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 800) seenMessageIds.delete(seenMessageIds.values().next().value);
}

function messageId(msg) {
  return String(msg?.id?._serialized || msg?.id?.id || msg?.id || "").trim();
}

function phone10FromJid(from) {
  const digits = String(from || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function fmt(n) {
  return Math.trunc(Number(n) || 0).toLocaleString("en-IN");
}

function money(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return "";
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function lineLabel(line) {
  const name = [line.crop, line.variety, line.qty].filter((part) => part != null && part !== "").join(" ");
  return line.rate != null && line.rate !== "" ? `${name} @ ${money(line.rate)}` : name;
}

async function reply(msg, text) {
  const body = String(text || "").trim();
  if (!body) return;
  try {
    await msg.reply?.(body);
  } catch (err) {
    console.warn("[WhatsAppInventory] reply failed:", err?.message || err);
  }
}

async function inScope(msg) {
  const jid = String(msg.chatJid || "").trim();
  if (!jid.endsWith("@g.us")) return false;
  if (allowedGroupJids().includes(jid)) return true;
  try {
    const chat = await msg.getChat?.();
    return isBookingOrderGroupSubject(chat?.subject || chat?.name || "");
  } catch {
    return false;
  }
}

function pickOne(query, rows, label) {
  if (!query) return { hit: null, many: false };
  const want = looseKey(query);
  const exact = rows.filter((row) => looseKey(label(row)) === want);
  if (exact.length === 1) return { hit: exact[0], many: false };
  if (exact.length > 1) return { hit: null, many: true };
  const fuzzy = rows.filter((row) => nameMatches(query, label(row)));
  if (fuzzy.length === 1) return { hit: fuzzy[0], many: false };
  if (fuzzy.length > 1) return { hit: null, many: true };
  return { hit: null, many: false };
}

async function catalog() {
  return RamAgriInputsProduct.find({ isActive: { $ne: false } })
    .select("cropName isActive varieties.name varieties.currentStock varieties.isActive")
    .lean();
}

function activeVarieties(crop) {
  return (crop?.varieties || []).filter((row) => row.isActive !== false);
}

async function resolveEmployee(phone) {
  if (!phone) return null;
  const asNum = Number(phone);
  return User.findOne({
    $or: [{ phoneNumber: asNum }, { phoneNumber: phone }, { phoneNumber: `91${phone}` }],
    isDisabled: { $ne: true },
  })
    .select("_id name phoneNumber role jobTitle")
    .lean();
}

function callCreate(req) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, err) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    const res = {
      status() {
        return this;
      },
      json(body) {
        finish(body);
        return this;
      },
    };
    try {
      createAgriSalesOrder(req, res, (err) => finish(null, err || new Error("create failed")));
    } catch (err) {
      finish(null, err);
    }
  });
}

async function saveSlip(fields) {
  return WhatsAppInventorySlip.create(fields);
}

export async function handleInventoryWhatsappInboundMessage(msg) {
  if (!msg || msg.fromMe || msg.isStatus) return { handled: false, reason: "ignored" };
  const body = String(msg.body || "").trim();
  if (!body) return { handled: false, reason: "empty" };
  const first = body.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
  if (!inventorySlipKind(first)) return { handled: false, reason: "not_inventory" };
  if (!(await inScope(msg))) return { handled: false, reason: "group" };

  const msgId = messageId(msg);
  if (msgId && seenMessageIds.has(msgId)) return { handled: true, reason: "duplicate_memory" };
  if (msgId && (await WhatsAppInventorySlip.exists({ whatsappMessageId: msgId }))) {
    markSeen(msgId);
    return { handled: true, reason: "duplicate_db" };
  }

  const parsed = parseInventorySlip(body);
  const phone = phone10FromJid(msg.from);
  const senderName = String(msg._data?.notifyName || msg._data?.pushname || "").trim();
  const base = {
    kind: parsed.kind,
    whatsappMessageId: msgId || undefined,
    groupJid: String(msg.chatJid || ""),
    senderPhone: phone,
    senderName,
    rawMessage: body,
    parsed,
  };

  if ((parsed.kind === "purchase" || parsed.kind === "sell") && msg.type === "image" && msg.hasMedia) {
    return savePricedSlip(msg, await slipFromInvoice(msg, parsed), base, msgId);
  }

  if (!parsed.ok) {
    await saveSlip({ ...base, status: "failed", note: parsed.error });
    markSeen(msgId);
    await reply(msg, MISSING[parsed.error] || "संदेश अपूर्ण आहे");
    return { handled: true, reason: "invalid", kind: parsed.kind };
  }

  if (parsed.kind === "stock") {
    const text = await stockReply(parsed.lines[0]);
    await saveSlip({ ...base, status: "answered", note: text });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "stock" };
  }

  if (parsed.kind === "seed") {
    return createSeedOrder(msg, parsed, base, msgId, phone);
  }

  if (parsed.kind === "purchase" || parsed.kind === "sell") {
    return savePricedSlip(msg, parsed, base, msgId);
  }

  const summary = [SAVED_TITLE[parsed.kind], parsed.party, ...parsed.lines.map(lineLabel), "स्टॉक हलला नाही"]
    .filter(Boolean)
    .join("\n");
  await saveSlip({ ...base, status: "pending", note: "स्टॉक हलला नाही" });
  markSeen(msgId);
  await reply(msg, summary);
  return { handled: true, reason: "saved", kind: parsed.kind };
}

function ocrLine(row) {
  const name = String(row?.name || "").trim();
  const words = name.replace(/\d.*$/, "").trim().split(/\s+/).filter(Boolean);
  const qty = Number(row?.quantity);
  let rate = Number(row?.rate);
  const amount = Number(row?.amount);
  if (!(rate > 0) && amount > 0 && qty > 0) rate = Math.round((amount / qty) * 100) / 100;
  if (!words.length || !(qty > 0)) return null;
  return {
    crop: words[0],
    variety: words.slice(1).join(" "),
    qty,
    rate: rate > 0 ? rate : null,
    rawName: name,
  };
}

async function slipFromInvoice(msg, parsed) {
  let bill = null;
  try {
    const media = await msg.downloadMedia?.();
    if (media?.buffer?.length) {
      bill = await extractSupplierInvoice(media.buffer, media.mimetype || "image/jpeg");
    }
  } catch (err) {
    console.warn("[WhatsAppInventory] invoice OCR failed:", err?.message || err);
  }
  const ocrLines = (Array.isArray(bill?.lines) ? bill.lines : []).map(ocrLine).filter(Boolean);
  const party = parsed.party || String(bill?.supplierName || "").trim();
  const lines = ocrLines.length ? ocrLines : parsed.lines;
  return {
    ...parsed,
    ok: Boolean(party && lines.length),
    party,
    lines,
    invoiceNumber: String(bill?.invoiceNumber || "").trim(),
    error: party && lines.length ? "" : "invoice",
  };
}

async function partyHit(kind, name) {
  const [suppliers, merchants] = await Promise.all([
    Supplier.find({ isActive: { $ne: false } }).select("name").lean(),
    Merchant.find({ isActive: { $ne: false } }).select("name").lean(),
  ]);
  const first = kind === "sell" ? merchants : suppliers;
  const second = kind === "sell" ? suppliers : merchants;
  const hit = pickOne(name, first, (row) => row.name);
  if (hit.hit || hit.many) return hit;
  return pickOne(name, second, (row) => row.name);
}

async function matchProduct(line, crops) {
  const options = [];
  for (const crop of crops) {
    for (const variety of activeVarieties(crop)) {
      options.push({ crop, variety, label: `${crop.cropName} ${variety.name}` });
    }
  }
  const whole = pickOne(line.rawName || `${line.crop} ${line.variety}`, options, (row) => row.label);
  if (whole.hit || whole.many) return whole;
  const cropPick = pickOne(line.crop, crops, (row) => row.cropName);
  if (!cropPick.hit || cropPick.many) return { hit: null, many: cropPick.many };
  const varietyPick = pickOne(line.variety, activeVarieties(cropPick.hit), (row) => row.name);
  if (!varietyPick.hit) return { hit: null, many: varietyPick.many };
  return { hit: { crop: cropPick.hit, variety: varietyPick.hit }, many: false };
}

async function pricedReply(slip) {
  const crops = await catalog();
  const party = await partyHit(slip.kind, slip.party);
  const partyLine = party.hit ? party.hit.name : party.many ? `${slip.party} — अनेक जुळले` : `${slip.party} — सापडले नाही`;
  const rows = [];
  for (const line of slip.lines) {
    const hit = await matchProduct(line, crops);
    if (hit.hit) {
      rows.push(lineLabel({ crop: hit.hit.crop.cropName, variety: hit.hit.variety.name, qty: line.qty, rate: line.rate }));
    } else if (hit.many) {
      rows.push(`${lineLabel(line)} — अनेक जुळले`);
    } else {
      rows.push(`${lineLabel(line)} — सापडले नाही`);
    }
  }
  const bill = slip.invoiceNumber ? `बिल ${slip.invoiceNumber}` : "";
  return [SAVED_TITLE[slip.kind], partyLine, bill, ...rows, "स्टॉक हलला नाही"].filter(Boolean).join("\n");
}

async function savePricedSlip(msg, slip, base, msgId) {
  if (!slip.ok) {
    const text = "बिल वाचले नाही";
    await saveSlip({ ...base, parsed: slip, status: "failed", note: text });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "invoice_unreadable", kind: slip.kind };
  }
  const text = await pricedReply(slip);
  await saveSlip({ ...base, parsed: slip, status: "pending", note: text });
  markSeen(msgId);
  await reply(msg, text);
  return { handled: true, reason: "saved", kind: slip.kind };
}

async function stockReply(query) {
  const crops = await catalog();
  const cropPick = pickOne(query.crop, crops, (row) => row.cropName);
  if (cropPick.many) return `${query.crop}\nअनेक पिके जुळली`;
  if (!cropPick.hit) return `${query.crop}\nपीक सापडले नाही`;
  const varieties = activeVarieties(cropPick.hit);
  if (query.variety) {
    const varietyPick = pickOne(query.variety, varieties, (row) => row.name);
    if (varietyPick.many) return `${cropPick.hit.cropName} ${query.variety}\nअनेक वाण जुळले`;
    if (!varietyPick.hit) return `${cropPick.hit.cropName} ${query.variety}\nवाण सापडले नाही`;
    return `${cropPick.hit.cropName} ${varietyPick.hit.name}\nहातात ${fmt(varietyPick.hit.currentStock)}`;
  }
  if (!varieties.length) return `${cropPick.hit.cropName}\nवाण नाही`;
  return [cropPick.hit.cropName, ...varieties.map((row) => `${row.name} ${fmt(row.currentStock)}`)].join("\n");
}

async function matchLines(lines) {
  const crops = await catalog();
  const matched = [];
  const missed = [];
  for (const line of lines) {
    const cropPick = pickOne(line.crop, crops, (row) => row.cropName);
    const varietyPick = cropPick.hit
      ? pickOne(line.variety, activeVarieties(cropPick.hit), (row) => row.name)
      : { hit: null, many: false };
    if (!cropPick.hit || cropPick.many || !varietyPick.hit || varietyPick.many) {
      missed.push(lineLabel(line));
      continue;
    }
    matched.push({
      isRamAgriProduct: true,
      ramAgriCropId: cropPick.hit._id,
      ramAgriVarietyId: varietyPick.hit._id,
      quantity: line.qty,
    });
  }
  return { matched, missed };
}

async function createSeedOrder(msg, parsed, base, msgId, phone) {
  const { matched, missed } = await matchLines(parsed.lines);
  if (missed.length || matched.length !== parsed.lines.length) {
    const text = ["जुळले नाही", ...missed, "ऑर्डर झाली नाही"].join("\n");
    await saveSlip({ ...base, status: "failed", note: text });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "seed_unmatched" };
  }

  const employee = await resolveEmployee(phone);
  if (!employee?._id) {
    const text = "स्टाफ नंबर नाही, ऑर्डर झाली नाही.";
    await saveSlip({ ...base, status: "failed", note: text });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "seed_no_sender" };
  }

  try {
    const response = await callCreate({
      user: employee,
      body: {
        customerName: parsed.name,
        customerMobile: parsed.mobile,
        customerDistrict: parsed.district,
        customerTaluka: parsed.taluka,
        customerVillage: parsed.village,
        customerState: "Maharashtra",
        orderChannel: "RETAIL",
        orderDate: new Date().toISOString(),
        deliveryDate: new Date().toISOString(),
        lineItems: matched,
        notes: "WhatsApp",
      },
    });
    const order = response?.data;
    const number = order?.orderNumber || order?.orderId || "";
    const text = ["ऑर्डर झाली", number ? `#${number}` : "", ...parsed.lines.map(lineLabel)].filter(Boolean).join("\n");
    await saveSlip({
      ...base,
      status: "created",
      orderId: order?._id || null,
      orderNumber: number,
      note: text,
    });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "seed_created", orderNumber: number };
  } catch (err) {
    const text = err?.message || "ऑर्डर झाली नाही";
    await saveSlip({ ...base, status: "failed", note: text });
    markSeen(msgId);
    await reply(msg, text);
    return { handled: true, reason: "seed_failed" };
  }
}
