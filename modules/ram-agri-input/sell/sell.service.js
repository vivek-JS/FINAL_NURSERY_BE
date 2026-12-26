import mongoose from "mongoose";
import RamAgriSellOrder from "./sellOrder.model.js";
import RamAgriReservation from "./reservation.model.js";
import RamAgriBatch from "../item/batch.model.js";
import { nextDocumentNumber } from "../shared/ids.js";
import { toDecimal128, decAdd, decMul, decToNumber, formatInr } from "../shared/money.js";
import { itemHasPack, normalizePackToken } from "../shared/units.js";
import { LARGE_QTY_THRESHOLD } from "../shared/config.js";
import { RamAgriError } from "../shared/errors.js";
import { searchParties, partyCanBuy } from "../party/party.service.js";
import { findItemsByName, getCurrentPrice } from "../item/item.service.js";
import RamAgriIdempotency from "../shared/idempotency.model.js";

async function resolveParty(query) {
  const rows = await searchParties(query, { role: "BUYER" });
  if (!rows.length) return { status: "S01" };
  if (rows.length > 1) return { status: "S02", choices: rows };
  const ok = partyCanBuy(rows[0]);
  if (!ok.ok) return { status: ok.code, party: rows[0] };
  return { status: "ok", party: rows[0] };
}

async function resolveItemLine(raw) {
  const items = await findItemsByName(raw.name);
  if (!items.length) return { status: "S05", query: raw.name };
  if (items.length > 1) return { status: "S05", choices: items, query: raw.name };
  const item = items[0];
  if (!itemHasPack(item, raw.unit)) return { status: "S05", item, badPack: raw.unit };
  const qty = decToNumber(raw.qty);
  if (!(qty > 0)) return { status: "S06" };
  if (qty >= LARGE_QTY_THRESHOLD) return { status: "S07", item, qty };
  const pack = normalizePackToken(raw.unit);
  const rate = await getCurrentPrice(item._id, pack);
  if (!rate) return { status: "S09", item };
  const amount = decMul(rate, raw.qty);
  return {
    status: "ok",
    line: {
      itemId: item._id,
      itemName: item.name,
      pack,
      qty: toDecimal128(raw.qty),
      rate,
      taxRate: item.gstRate,
      amount,
    },
  };
}

function openCreditExposure(party) {
  return decToNumber(party?.raiCredit?.approved || 0);
}

async function unbilledTotal(partyId) {
  const orders = await RamAgriSellOrder.find({
    partyId,
    payMode: "udhari",
    status: { $in: ["CONFIRMED", "PENDING_APPROVAL", "PART_DISPATCHED"] },
  }).lean();
  let t = 0;
  for (const o of orders) t += decToNumber(o.total);
  return t;
}

/** Reserve FEFO S14 S19 */
async function reserveStock(orderLines, orderId, session) {
  const reservations = [];
  for (const line of orderLines) {
    let need = decToNumber(line.qty);
    const batches = await RamAgriBatch.find({ itemId: line.itemId }).sort({ expiry: 1 }).session(session);
    for (const b of batches) {
      if (need <= 0) break;
      const avail = decToNumber(b.availableQty);
      if (avail <= 0) continue;
      if (b.expiry && b.expiry < new Date()) continue;
      const take = Math.min(need, avail);
      const newAvail = toDecimal128(String(avail - take));
      const updated = await RamAgriBatch.findOneAndUpdate(
        { _id: b._id, availableQty: b.availableQty },
        { $set: { availableQty: newAvail } },
        { new: true, session }
      );
      if (!updated) throw new RamAgriError("S19", "Stock race — try again", 409);
      need -= take;
      reservations.push({
        orderId,
        lineRef: String(line._id),
        itemId: line.itemId,
        batchId: b._id,
        qty: toDecimal128(String(take)),
        status: "HELD",
      });
    }
    if (need > 0) {
      return { status: "S12", itemName: line.itemName, available: decToNumber(line.qty) - need };
    }
  }
  if (reservations.length) await RamAgriReservation.insertMany(reservations, { session });
  return { status: "ok" };
}

export async function buildSellPreview(draft) {
  const partyR = await resolveParty(draft.party);
  if (partyR.status !== "ok") return partyR;
  const builtLines = [];
  for (const raw of draft.lines || []) {
    const lr = await resolveItemLine(raw);
    if (lr.status !== "ok") return lr;
    builtLines.push(lr.line);
  }
  let total = toDecimal128("0");
  for (const l of builtLines) total = decAdd(total, l.amount);
  return { status: "ok", party: partyR.party, lines: builtLines, total, payMode: draft.payMode };
}

export async function confirmSellOrder({ draft, user, idempotencyKey, source }) {
  const prior = await RamAgriIdempotency.findOne({ key: idempotencyKey }).lean();
  if (prior) {
    const o = await RamAgriSellOrder.findById(prior.refId).lean();
    if (o) return { order: o, created: false };
  }

  const preview = await buildSellPreview(draft);
  if (preview.status !== "ok") return preview;

  const { party, lines, total, payMode } = preview;
  if (!["cash", "udhari"].includes(payMode)) throw new RamAgriError("S06", "Payment mode required", 400);

  let status = "CONFIRMED";
  let approvalReason = "";
  if (payMode === "udhari") {
    const exposure = await unbilledTotal(party._id);
    const limit = openCreditExposure(party);
    if (exposure + decToNumber(total) > limit) {
      status = "PENDING_APPROVAL";
      approvalReason = "credit limit";
    }
  }

  const session = await mongoose.startSession();
  let order;
  try {
    await session.withTransaction(async () => {
      const no = await nextDocumentNumber("SO");
      const created = await RamAgriSellOrder.create(
        [
          {
            no,
            partyId: party._id,
            lines,
            payMode,
            total,
            status,
            approvalReason,
            source: source || "whatsapp",
            createdBy: user?._id,
            idempotencyKey,
          },
        ],
        { session }
      );
      order = created[0];
      const stock = await reserveStock(order.lines, order._id, session);
      if (stock.status !== "ok") {
        throw new RamAgriError(stock.status, stock.itemName || "stock", 400);
      }
      await RamAgriIdempotency.create([{ key: idempotencyKey, refType: "RamAgriSellOrder", refId: order._id }], {
        session,
      });
    });
  } finally {
    session.endSession();
  }

  return { order: order.toObject(), created: true, status };
}

export function formatSellSummary(preview) {
  const lines = preview.lines
    .map((l) => `${l.itemName} - ${decToNumber(l.qty)} ${l.pack} @ ₹${formatInr(l.rate)}`)
    .join("\n");
  const partyLabel = `${preview.party.name}, ${preview.party.village || ""}`;
  return { partyLabel, lines, total: formatInr(preview.total) };
}