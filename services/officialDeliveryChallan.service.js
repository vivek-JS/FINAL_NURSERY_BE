import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";
import Order from "../models/order.model.js";
import InvoiceSequence, {
  DC_BILLABLE_SEQUENCE_KEY,
} from "../models/invoiceSequence.model.js";
import { isPandurangLine } from "../../shared/dispatch-documents/challanUtils.js";

/** @deprecated kept for reading legacy keys */
export function officialDcSequenceKey(plantNameId, plantSubtypeId) {
  return `dc_ps:${String(plantNameId)}:${String(plantSubtypeId)}`;
}

/** @deprecated Plant-scoped keys — use globalDcSequenceKey */
export function plantDcSequenceKey(plantNameId, billable = true) {
  const id = String(plantNameId);
  return billable ? `dc_plant:${id}` : `dc_plant_nb:${id}`;
}

const DEFAULT_DC_PREFIX = "R";

/** Billable and non-billable challans share this counter. The argument is ignored. */
export function globalDcSequenceKey(_billable = true) {
  return DC_BILLABLE_SEQUENCE_KEY;
}

function defaultDcPrefix() {
  return DEFAULT_DC_PREFIX;
}

async function dcLabelAlreadyUsed(label, session) {
  const hit = await Order.exists({
    $or: [
      { officialDeliveryChallanNumber: label },
      { officialNonBillableDeliveryChallanNumber: label },
      { deliveryChallanInvoiceNumber: label },
      { "deliveryChallanNumberHistory.number": label },
    ],
  }).session(session || null);
  return Boolean(hit);
}

/**
 * Allocate the next official DC from the shared counter.
 * Skips labels already stored on an order (or cancelled history) so orphaned
 * counter bumps can be reused without duplicates.
 * Billable and non-billable pages both consume this sequence.
 */
export async function allocateOfficialDcNumber(session, _billable = true) {
  const fullKey = globalDcSequenceKey();
  const sess = session || undefined;

  const existing = await InvoiceSequence.findOne({ key: fullKey }).session(sess).lean();
  if (!existing) {
    await InvoiceSequence.updateOne(
      { key: fullKey },
      {
        $setOnInsert: {
          key: fullKey,
          prefix: defaultDcPrefix(),
          nextNumber: 1,
        },
      },
      { upsert: true, session: sess }
    );
  }

  const prefixBase =
    existing?.prefix != null && String(existing.prefix).trim() !== ""
      ? String(existing.prefix).trim()
      : defaultDcPrefix();

  for (let attempt = 0; attempt < 5000; attempt += 1) {
    const updated = await InvoiceSequence.findOneAndUpdate(
      { key: fullKey },
      { $inc: { nextNumber: 1 } },
      { new: true, session: sess }
    ).lean();

    if (!updated) {
      throw new Error("allocateOfficialDcNumber: sequence document missing");
    }

    const seq = Math.max(1, Number(updated.nextNumber) - 1);
    const prefix =
      updated.prefix != null && String(updated.prefix).trim() !== ""
        ? String(updated.prefix).trim()
        : prefixBase;
    const label = `${prefix}${seq}`;
    if (await dcLabelAlreadyUsed(label, sess)) continue;
    return label;
  }

  throw new Error("allocateOfficialDcNumber: could not find a free delivery challan number");
}

function plantIdFromRef(ref) {
  if (ref == null) return null;
  const id = ref?._id ?? ref;
  return mongoose.isValidObjectId(String(id)) ? id : null;
}

function subtypeIdFromRef(ref) {
  if (ref == null) return null;
  const id = ref?._id ?? ref;
  return id != null ? String(id) : null;
}

function orderLinesForDc(orderDoc) {
  const lines = orderDoc?.plantLineItems || orderDoc?.details?.plantLineItems;
  return Array.isArray(lines) && lines.length ? lines : [null];
}

/**
 * regular: one shared farmer DC.
 * pandurang: Papaya Pandurang only, its own next number.
 * mixed: both numbers on this order.
 */
export async function orderDcPlantGroup(orderDoc, session = null) {
  const lines = orderLinesForDc(orderDoc);
  const plantIds = [
    ...new Set(
      lines
        .map((line) => plantIdFromRef(line?.plantName) || plantIdFromRef(orderDoc?.plantName))
        .filter(Boolean)
        .map(String)
    ),
  ];
  const plants = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } })
        .select("name subtypes._id subtypes.name")
        .session(session || null)
        .lean()
    : [];
  const byId = new Map(plants.map((plant) => [String(plant._id), plant]));
  const flags = lines.map((line) => {
    const plantId = plantIdFromRef(line?.plantName) || plantIdFromRef(orderDoc?.plantName);
    const plant = byId.get(String(plantId || ""));
    const subtypeId = subtypeIdFromRef(line?.plantSubtype) || subtypeIdFromRef(orderDoc?.plantSubtype);
    const subtype = plant?.subtypes?.find((row) => String(row._id) === String(subtypeId));
    const namedPlant = plant ? { name: plant.name, subtypes: plant.subtypes } : null;
    const viewLine = line
      ? {
          ...line,
          plantNameSnapshot: line.plantNameSnapshot || plant?.name || "",
          plantSubtypeSnapshot: line.plantSubtypeSnapshot || subtype?.name || "",
          plantName: line.plantName?.name ? line.plantName : namedPlant || line.plantName,
        }
      : null;
    const viewOrder = {
      ...orderDoc,
      plantName: orderDoc?.plantName?.name ? orderDoc.plantName : namedPlant || orderDoc?.plantName,
      plantSubtype: orderDoc?.plantSubtype?.name
        ? orderDoc.plantSubtype
        : subtype
          ? { _id: subtype._id, name: subtype.name }
          : orderDoc?.plantSubtype,
    };
    return isPandurangLine(viewLine, viewOrder);
  });
  if (flags.length && flags.every(Boolean)) return "pandurang";
  if (flags.some(Boolean)) return "mixed";
  return "regular";
}

/**
 * Resolve billable vs non-billable plant buckets for an order.
 * Uses line.isBillable snapshot when set; otherwise PlantCms subtype.isBillable (default true).
 */
export async function resolveOrderDcBillableBuckets(orderDoc, session) {
  const sess = session || undefined;
  const lines = Array.isArray(orderDoc?.plantLineItems) ? orderDoc.plantLineItems : [];

  const entries = [];
  if (lines.length > 0) {
    for (const line of lines) {
      const plantId = plantIdFromRef(line?.plantName);
      const subtypeId = subtypeIdFromRef(line?.plantSubtype);
      if (!plantId) continue;
      entries.push({
        plantId,
        subtypeId,
        lineIsBillable:
          typeof line?.isBillable === "boolean" ? line.isBillable : null,
      });
    }
  } else {
    const plantId = plantIdFromRef(orderDoc?.plantName);
    const subtypeId = subtypeIdFromRef(orderDoc?.plantSubtype);
    if (plantId) {
      entries.push({ plantId, subtypeId, lineIsBillable: null });
    }
  }

  if (entries.length === 0) {
    return { hasBillable: false, hasNonBillable: false, billablePlantId: null, nonBillablePlantId: null };
  }

  const plantIds = [...new Set(entries.map((e) => String(e.plantId)))];
  const plants = await PlantCms.find({ _id: { $in: plantIds } })
    .select("subtypes._id subtypes.isBillable")
    .session(sess)
    .lean();
  const subtypeBillable = new Map();
  for (const p of plants) {
    for (const s of p.subtypes || []) {
      subtypeBillable.set(String(s._id), s.isBillable !== false);
    }
  }

  let hasBillable = false;
  let hasNonBillable = false;
  let billablePlantId = null;
  let nonBillablePlantId = null;

  for (const e of entries) {
    let billable = true;
    if (typeof e.lineIsBillable === "boolean") {
      billable = e.lineIsBillable;
    } else if (e.subtypeId && subtypeBillable.has(e.subtypeId)) {
      billable = subtypeBillable.get(e.subtypeId);
    }
    if (billable) {
      hasBillable = true;
      if (!billablePlantId) billablePlantId = e.plantId;
    } else {
      hasNonBillable = true;
      if (!nonBillablePlantId) nonBillablePlantId = e.plantId;
    }
  }

  if (!hasBillable && !hasNonBillable) {
    hasBillable = true;
    billablePlantId = entries[0].plantId;
  }

  return { hasBillable, hasNonBillable, billablePlantId, nonBillablePlantId };
}

/**
 * Allocate one official DC per order (idempotent).
 * Invoice billable / non-billable does not apply to a delivery challan, so the
 * number always sits on officialDeliveryChallanNumber.
 * @returns {{ billable: string|null, nonBillable: string|null }}
 */
export async function ensureOfficialDeliveryChallansForOrder(orderDoc, session) {
  const existingBillable = String(orderDoc?.officialDeliveryChallanNumber || "").trim();
  const existingNonBillable = String(
    orderDoc?.officialNonBillableDeliveryChallanNumber || ""
  ).trim();

  if (existingBillable || existingNonBillable) {
    return {
      billable: existingBillable || null,
      nonBillable: existingNonBillable || null,
    };
  }

  let buckets;
  try {
    buckets = await resolveOrderDcBillableBuckets(orderDoc, session);
  } catch (e) {
    console.error("ensureOfficialDeliveryChallansForOrder: classify failed", e?.message || e);
    return { billable: null, nonBillable: null };
  }

  if (!buckets.hasBillable && !buckets.hasNonBillable) {
    return { billable: null, nonBillable: null };
  }

  try {
    const issued = await allocateOfficialDcNumber(session);
    return { billable: issued, nonBillable: null };
  } catch (e) {
    console.error("ensureOfficialDeliveryChallansForOrder:", e?.message || e);
    return { billable: null, nonBillable: null };
  }
}

/**
 * Apply ensure result onto a `$set` object (mutates and returns setFields).
 * @returns {{ billable: string|null, nonBillable: string|null, primaryLabel: string|null, setFields: object }}
 */
export async function ensureOfficialDcSetFields(orderDoc, session) {
  const dcs = await ensureOfficialDeliveryChallansForOrder(orderDoc, session);
  const setFields = {};
  if (dcs.billable) setFields.officialDeliveryChallanNumber = dcs.billable;
  if (dcs.nonBillable) setFields.officialNonBillableDeliveryChallanNumber = dcs.nonBillable;
  const primaryLabel = dcs.billable || dcs.nonBillable || null;
  return { ...dcs, primaryLabel, setFields };
}

/**
 * @deprecated Prefer ensureOfficialDeliveryChallansForOrder / ensureOfficialDcSetFields.
 */
export async function ensureOfficialDeliveryChallanForOrder(orderDoc, session) {
  const { billable, nonBillable } = await ensureOfficialDeliveryChallansForOrder(
    orderDoc,
    session
  );
  return billable || nonBillable || null;
}
