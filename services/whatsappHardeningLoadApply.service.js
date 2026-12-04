/**
 * Resolve + apply WhatsApp hardening LOAD / RETURN against Dispatch.transportId.
 */
import mongoose from "mongoose";
import PlantCms from "../models/plantCms.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import WhatsAppHardeningLoadPending from "../models/whatsappHardeningLoadPending.model.js";
import {
  datesMatchLoose,
  formatVarietyCratesReply,
  isBananaPlantName,
  piecesFromCrates,
  splitDispatchPlantLabel,
} from "./hardeningWhatsappLoadParser.service.js";
import { batchNumbersMatch } from "./lagwadWhatsappSlipParser.service.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantOutward from "../models/plantOutward.model.js";
import {
  executeSecondaryVehicleLoad,
  findDispatchActiveByIdOrTransport,
  pollyhouseMatchesFilter,
} from "./secondaryVehicleLoad.service.js";
import {
  executeSowBatchVehicleLoad,
  listSowBatchOptionsForDispatch,
} from "./sowDispatchBatches.service.js";
import { collectLoadedOutwardLinesForDispatch } from "./secondaryVehicleUnload.service.js";
import { executeSecondaryVehicleUnload } from "./secondaryVehicleUnload.service.js";
import { returnPlantsFromVehicle } from "./secondaryVehicleReturn.service.js";
import { closeSowingStock } from "../modules/sowingEntries/closeSowingStock.service.js";
import { alertAdmins } from "./whatsappAlertService.js";

const PLANT_ALIASES = [
  { key: "watermelon", words: ["watermelon", "tarbuj", "tarbooj", "टरबूज", "टरबुज", "कलिंगड"] },
  { key: "papaya", words: ["papaya", "papita", "पपई", "पपीता"] },
  { key: "muskmelon", words: ["muskmelon", "kharbuja", "खरबूज"] },
  { key: "banana", words: ["banana", "keli", "केळी", "केळ"] },
];

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "");
}

function plantKey(name) {
  const n = norm(name);
  for (const row of PLANT_ALIASES) {
    if (row.words.some((w) => n.includes(norm(w)) || norm(w).includes(n))) return row.key;
  }
  return n;
}

function namesLooseMatch(a, b) {
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  return plantKey(a) === plantKey(b) && plantKey(a) !== "";
}

const VARIETY_ALIASES = [
  ["प्रचंड", "prachand", "prachandh", "prchand"],
  ["maxx", "max", "मैक्स"],
  ["rb15", "rb 15", "१५", "15"],
];

function varietyAliasKey(s) {
  const n = norm(s);
  for (const group of VARIETY_ALIASES) {
    if (group.some((g) => n.includes(norm(g)) || norm(g).includes(n))) return group[0];
  }
  return n;
}

function varietyLooseMatch(a, b) {
  const na = norm(a);
  const nb = norm(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  if (varietyAliasKey(a) === varietyAliasKey(b) && varietyAliasKey(a)) return true;
  // RB15 vs 15 / rb 15 / मिनीजम्बो rb15
  const da = na.replace(/\D/g, "");
  const db = nb.replace(/\D/g, "");
  if (da && db && da === db && (na.includes("rb") || nb.includes("rb") || na.includes("नबर") || nb.includes("नबर"))) {
    return true;
  }
  return false;
}

function fmt(n) {
  return (Number(n) || 0).toLocaleString("en-IN");
}

function cleanAck(s) {
  return String(s || "")
    .replace(/\s+/g, " ")
    .replace(/\s+—\s+—/g, " —")
    .trim();
}

function labelSowing(batch) {
  const name = String(batch.sowingName || "").trim();
  const date = String(batch.sowingDate || batch.outDate || batch.plantReadyDate || "").trim();
  const isOld = batch.oldBatch || /^old|june|जुन/i.test(name);
  const isFresh = /^fresh$/i.test(name);
  if (isFresh) return `Fresh${date ? ` ${date}` : ""}`;
  if (isOld || name) return `${name || "Old"}${date ? ` ${date}` : ""}`.trim();
  return date || batch.requestNumber || batch.batchId || "sowing";
}

async function plantRowsForDispatch(dispatchDoc) {
  const rows = dispatchDoc.plantsDetails || [];
  const plantIds = [...new Set(rows.map((r) => String(r.plantId || "")).filter(Boolean))];
  const plants = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } })
        .select("name sowingAllowed subtypes._id subtypes.name")
        .lean()
    : [];
  const byId = new Map(plants.map((p) => [String(p._id), p]));
  return rows.map((p, plantRowIndex) => {
    const cms = byId.get(String(p.plantId || ""));
    const st = (cms?.subtypes || []).find((x) => String(x._id) === String(p.subTypeId));
    return {
      plantRowIndex,
      plantId: p.plantId,
      subTypeId: p.subTypeId,
      plantName: cms?.name || p.name || "",
      subtypeName: st?.name || "",
      name: [cms?.name, st?.name].filter(Boolean).join(" / "),
      quantity: Number(p.quantity ?? p.totalPlants ?? 0) || 0,
      sowingAllowed: Boolean(cms?.sowingAllowed),
    };
  });
}

/**
 * "D 1215" reply: crates on this transport, grouped by variety.
 */
export async function replyDispatchVarietyCrates(transportId) {
  const id = String(transportId || "").trim();
  const dispatchDoc = await findDispatchActiveByIdOrTransport(id);
  if (!dispatchDoc) return `❌ Transport not found: ${id}`;

  const details = Array.isArray(dispatchDoc.plantsDetails) ? dispatchDoc.plantsDetails : [];
  const plantIds = [...new Set(details.map((r) => String(r.plantId || "")).filter(Boolean))];
  const plants = plantIds.length
    ? await PlantCms.find({ _id: { $in: plantIds } })
        .select("name subtypes._id subtypes.name")
        .lean()
    : [];
  const byId = new Map(plants.map((p) => [String(p._id), p]));
  const grouped = new Map();

  for (const row of details) {
    const cms = byId.get(String(row.plantId || ""));
    const st = (cms?.subtypes || []).find((x) => String(x._id) === String(row.subTypeId));
    const split = splitDispatchPlantLabel(row.name);
    const plant = cms?.name || split.plant || "";
    const variety = st?.name || split.variety || "";
    const key = `${plant}\0${variety}`;
    const pieces = piecesFromCrates(row.crates);
    if (!pieces.length) {
      const plantsOnly = Number(row.totalPlants ?? row.quantity) || 0;
      if (plantsOnly > 0) pieces.push({ cavityName: "", crates: 0, plants: plantsOnly });
    }
    if (!pieces.length) continue;
    const cur = grouped.get(key) || { plant, variety, pieces: [] };
    cur.pieces.push(...pieces);
    grouped.set(key, cur);
  }

  return formatVarietyCratesReply(String(dispatchDoc.transportId || id), [...grouped.values()], {
    vehicleNumber: dispatchDoc.vehicleNumber || "",
  });
}

function matchPlantRow(rows, line) {
  const hits = (rows || []).filter(
    (r) =>
      namesLooseMatch(r.plantName, line.plant) &&
      (!line.variety || varietyLooseMatch(r.subtypeName, line.variety) || varietyLooseMatch(r.name, line.variety))
  );
  if (hits.length === 1) return { row: hits[0], candidates: hits };
  if (!hits.length) {
    const byPlant = (rows || []).filter((r) => namesLooseMatch(r.plantName, line.plant));
    return { row: byPlant.length === 1 ? byPlant[0] : null, candidates: byPlant };
  }
  return { row: null, candidates: hits };
}

function filterBatchesForLine(batches, line) {
  let list = [...(batches || [])];
  if (line.dateIso) {
    const dated = list.filter(
      (b) =>
        datesMatchLoose(b.sowingDate, line.dateIso) ||
        datesMatchLoose(b.outDate, line.dateIso) ||
        datesMatchLoose(b.plantReadyDate, line.dateIso)
    );
    if (dated.length) list = dated;
  }
  if (line.nameHint === "fresh") {
    const fresh = list.filter((b) => /^fresh$/i.test(String(b.sowingName || "")));
    if (fresh.length) list = fresh;
  }
  if (line.nameHint === "old") {
    const old = list.filter(
      (b) => b.oldBatch || /old|june|जुन/i.test(String(b.sowingName || ""))
    );
    if (old.length) list = old;
  }
  return list.filter((b) => (Number(b.availablePlants) || 0) > 0 || (Number(b.freePlants) || 0) > 0);
}

function pickOrderId(options, plantsNeeded) {
  const orders = options?.orders || [];
  const withRem = orders
    .map((o) => ({
      orderId: String(o.orderId || ""),
      rem: Math.max(0, Number(o.remainingOnVehicle) || 0),
    }))
    .filter((o) => o.orderId && o.rem > 0)
    .sort((a, b) => b.rem - a.rem);
  if (!withRem.length) return orders[0]?.orderId ? String(orders[0].orderId) : "";
  // Prefer an order that can take the full amount, else largest remaining
  const full = withRem.find((o) => o.rem >= plantsNeeded);
  return (full || withRem[0]).orderId;
}

/**
 * Build candidate list for WA ask prompt.
 */
export function buildSowingAskText(line, candidates, needQty) {
  const header = `⏳ ${line.plant} ${line.variety || ""} — कोणती sowing?`.replace(/\s+/g, " ").trim();
  const rows = candidates.map((c, i) => {
    const avail = Number(c.availablePlants ?? c.freePlants) || 0;
    return `${i + 1}) ${c.label || labelSowing(c)} — ${fmt(avail)}`;
  });
  return [
    header,
    ...rows,
    `Need ${fmt(needQty)}.`,
    `Reply: 2`,
    `or multi: 1 4000 2 3200`,
  ].join("\n");
}

async function applySowSelections({ dispatchId, plantRowIndex, selections, remarks }) {
  if (!selections.length) throw new Error("No sow selections");
  return executeSowBatchVehicleLoad({
    dispatchId,
    plantRowIndex,
    sowBatchSelections: selections,
    remarks: remarks || "WhatsApp hardening load",
    deferAdminWhatsApp: false,
  });
}

/**
 * Resolve one LOAD line. Returns { status, ask?, applied?, note?, candidates? }
 */
export async function resolveLoadLine(dispatchDoc, plantRows, line) {
  const { row, candidates: rowCandidates } = matchPlantRow(plantRows, line);
  if (!row) {
    return {
      status: "ask_or_pending",
      note: rowCandidates.length
        ? "Multiple plant rows match"
        : `Plant row not found for ${line.plant} ${line.variety || ""}`,
      candidates: rowCandidates.map((r, i) => ({
        index: i + 1,
        label: `${r.plantName} / ${r.subtypeName}`,
        plantRowIndex: r.plantRowIndex,
        availablePlants: r.quantity,
      })),
    };
  }

  const banana =
    isBananaPlantName(row.plantName) ||
    isBananaPlantName(line.plant) ||
    (!row.sowingAllowed && isBananaPlantName(line.plant));

  // Banana / shed path — batch number is required.
  if (banana || (!row.sowingAllowed && line.batchNumber)) {
    if (!line.batchNumber) {
      return {
        status: "pending",
        note: "Banana/shed load needs Batch number (e.g. Batch RB_1601)",
        plantRowIndex: row.plantRowIndex,
        candidates: [],
      };
    }
    return applyBananaOrShedLoad({ dispatchDoc, row, line });
  }

  if (!row.sowingAllowed) {
    return {
      status: "pending",
      note: "Shed-stock load from WhatsApp needs ERP approval (non-sowing crop) — include Batch number",
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }

  const options = await listSowBatchOptionsForDispatch(dispatchDoc._id, row.plantRowIndex);
  const batches = filterBatchesForLine(options.batches || [], line).map((b) => ({
    ...b,
    label: labelSowing(b),
  }));

  if (!batches.length) {
    return {
      status: "pending",
      note: `No available sowing for ${line.plant} ${line.variety || ""} ${line.dateIso || ""}`.trim(),
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }

  // Exact: one batch covers qty
  if (batches.length === 1) {
    const b = batches[0];
    const avail = Number(b.availablePlants ?? b.freePlants) || 0;
    if (avail < line.qty) {
      return {
        status: "ask_or_pending",
        note: `Only ${avail} available on ${b.label}`,
        plantRowIndex: row.plantRowIndex,
        candidates: batches.map((x, i) => ({
          index: i + 1,
          label: x.label,
          batchId: x.batchId,
          sowingDate: x.sowingDate || "",
          sowingName: x.sowingName || "",
          availablePlants: Number(x.availablePlants ?? x.freePlants) || 0,
          plantRowIndex: row.plantRowIndex,
          orderId: pickOrderId(options, line.qty),
        })),
        ask: true,
      };
    }
    const orderId = pickOrderId(options, line.qty);
    if (!orderId) {
      return { status: "pending", note: "No order remaining on this plant row", plantRowIndex: row.plantRowIndex };
    }
    const result = await applySowSelections({
      dispatchId: dispatchDoc._id,
      plantRowIndex: row.plantRowIndex,
      selections: [{ orderId, batchId: b.batchId, plants: line.qty }],
      remarks: `WA LOAD ${line.rawLine}`,
    });
    return {
      status: "applied",
      plantRowIndex: row.plantRowIndex,
      applied: [{ batchId: b.batchId, orderId, plants: line.qty, label: b.label }],
      result,
      touchedBatchIds: [b.batchId],
    };
  }

  // Multiple — need ask (or date should have narrowed to one)
  return {
    status: "ask",
    ask: true,
    plantRowIndex: row.plantRowIndex,
    note: "Multiple sowings — pick one or multi",
    candidates: batches.map((x, i) => ({
      index: i + 1,
      label: x.label,
      batchId: x.batchId,
      sowingDate: x.sowingDate || "",
      sowingName: x.sowingName || "",
      availablePlants: Number(x.availablePlants ?? x.freePlants) || 0,
      plantRowIndex: row.plantRowIndex,
      orderId: pickOrderId(options, line.qty),
    })),
    optionsOrderId: pickOrderId(options, line.qty),
  };
}

/**
 * Apply user sow picks to a previously asked line.
 */
export async function applyLoadLinePicks({ dispatchDoc, plantRowIndex, picks, line, orderId }) {
  const selections = picks.map((p) => ({
    orderId: p.orderId || orderId,
    batchId: p.batchId,
    plants: p.qty,
  }));
  const result = await applySowSelections({
    dispatchId: dispatchDoc._id,
    plantRowIndex,
    selections,
    remarks: `WA LOAD pick ${line?.rawLine || ""}`,
  });
  return {
    status: "applied",
    applied: picks.map((p) => ({
      batchId: p.batchId,
      orderId: p.orderId || orderId,
      plants: p.qty,
      label: p.label || "",
    })),
    result,
    touchedBatchIds: picks.map((p) => p.batchId),
  };
}

/**
 * Banana / shed LOAD using DispatchBatch number + shed inward.
 */
async function applyBananaOrShedLoad({ dispatchDoc, row, line }) {
  const batches = await DispatchBatch.find({ isActive: { $ne: false } })
    .select("_id batchNumber")
    .sort({ createdAt: -1 })
    .limit(400)
    .lean();
  const matched = batches.filter((b) => batchNumbersMatch(b.batchNumber, line.batchNumber));
  if (!matched.length) {
    return {
      status: "pending",
      note: `Batch not found: ${line.batchNumber}`,
      plantRowIndex: row.plantRowIndex,
      candidates: [],
    };
  }
  if (matched.length > 1) {
    return {
      status: "ask",
      ask: true,
      note: "Multiple batches match that number",
      plantRowIndex: row.plantRowIndex,
      candidates: matched.map((b, i) => ({
        index: i + 1,
        label: `Batch ${b.batchNumber}`,
        batchId: String(b._id),
        availablePlants: 0,
        plantRowIndex: row.plantRowIndex,
      })),
    };
  }

  const batchId = matched[0]._id;
  const po = await PlantOutward.findOne({ batchId }).lean();
  if (!po) {
    return {
      status: "pending",
      note: `No plant outward for batch ${line.batchNumber}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  const inwards = (po.secondaryInward || [])
    .map((si) => ({
      secondaryInwardId: String(si._id),
      batchId: String(batchId),
      plants: Math.max(0, Number(si.availableQuantity) || 0),
      pollyhouse: si.pollyhouse || "",
    }))
    .filter(
      (si) =>
        si.plants > 0 &&
        (!line.shed || pollyhouseMatchesFilter(si.pollyhouse, line.shed))
    )
    .sort((a, b) => b.plants - a.plants);

  if (!inwards.length) {
    return {
      status: "pending",
      note: `No available shed stock for batch ${line.batchNumber} at ${line.shed}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  let left = line.qty;
  const inwardSelections = [];
  for (const si of inwards) {
    if (left < 1) break;
    const take = Math.min(left, si.plants);
    inwardSelections.push({
      secondaryInwardId: si.secondaryInwardId,
      batchId: si.batchId,
      plants: take,
    });
    left -= take;
  }
  if (left > 0) {
    return {
      status: "pending",
      note: `Only ${line.qty - left} available on batch ${line.batchNumber} at ${line.shed}`,
      plantRowIndex: row.plantRowIndex,
    };
  }

  const result = await executeSecondaryVehicleLoad({
    dispatchId: dispatchDoc._id,
    plantRowIndex: row.plantRowIndex,
    inwardSelections,
    shedLoads: [{ pollyhouse: line.shed, plants: line.qty }],
    directShedLoad: true,
    remarks: `WA LOAD banana/shed ${line.rawLine}`,
    deferAdminWhatsApp: false,
  });

  return {
    status: "applied",
    plantRowIndex: row.plantRowIndex,
    applied: [
      {
        batchId: String(batchId),
        plants: line.qty,
        label: `Batch ${matched[0].batchNumber} · ${line.shed}`,
      },
    ],
    result,
    touchedBatchIds: [],
  };
}

async function resolveReturnLine(dispatchDoc, line) {
  const { lines: loaded } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  const shed = line.shed;
  let matches = [...(loaded || [])];

  // Prefer sowing / SOW_READY lines — return adds back to sowing, not a new shed batch.
  const sowLines = matches.filter(
    (l) =>
      l.sowingBatchId ||
      String(l.stockSource || "").toUpperCase() === "SOW_READY" ||
      l.sowBucket
  );
  if (sowLines.length) matches = sowLines;

  if (line.dateIso) {
    matches = matches.filter(
      (l) =>
        datesMatchLoose(l.sowingDate, line.dateIso) ||
        datesMatchLoose(l.sowReadyPlantReadyDate, line.dateIso)
    );
  }
  if (line.batchNumber) {
    matches = matches.filter((l) => batchNumbersMatch(l.batchNumber, line.batchNumber));
  }

  if (line.plant || line.variety) {
    const enriched = [];
    for (const l of matches) {
      let plantName = "";
      let subtypeName = "";
      if (l.sowingBatchId && mongoose.isValidObjectId(l.sowingBatchId)) {
        const entry = await SowingEntry.findOne({ sourceBatchId: l.sowingBatchId })
          .select("plantName subtypeName")
          .lean();
        plantName = entry?.plantName || "";
        subtypeName = entry?.subtypeName || "";
      }
      const blob = `${plantName} ${subtypeName} ${l.batchNumber || ""} ${l.pollyhouse || ""}`;
      const plantOk =
        !line.plant || namesLooseMatch(plantName, line.plant) || namesLooseMatch(blob, line.plant);
      const varOk =
        !line.variety ||
        varietyLooseMatch(subtypeName, line.variety) ||
        varietyLooseMatch(blob, line.variety);
      if (plantOk && varOk) {
        enriched.push({
          ...l,
          plantName,
          subtypeName,
          label:
            `${plantName} ${subtypeName}`.trim() ||
            l.batchNumber ||
            l.secondaryOutwardId,
        });
      }
    }
    if (enriched.length) matches = enriched;
  }

  if (!matches.length) {
    return { status: "pending", note: "No loaded sowing/lines match this return", candidates: [] };
  }
  if (matches.length > 1 && !line.dateIso && !line.batchNumber) {
    return {
      status: "ask",
      ask: true,
      note: "Multiple loaded lines",
      candidates: matches.map((l, i) => ({
        index: i + 1,
        label: l.label || `${l.batchNumber || l.sowingDate || l.secondaryOutwardId} (${l.plants})`,
        batchId: l.batchId,
        secondaryOutwardId: l.secondaryOutwardId,
        availablePlants: l.plants,
        sowingDate: l.sowingDate || "",
        shedName: shed,
        orderId: l.linkedOrderId || "",
      })),
    };
  }

  const source = matches[0];
  const data = await returnPlantsFromVehicle({
    dispatchId: dispatchDoc._id,
    batchId: source.batchId,
    sourceOutwardId: source.secondaryOutwardId,
    orderId: source.linkedOrderId || undefined,
    pollyhouse: shed,
    quantity: line.qty,
    reason: `WhatsApp return → sowing ${line.rawLine}`,
    source: "APP",
  });
  const toSowing =
    Boolean(source.sowingBatchId) ||
    String(source.stockSource || "").toUpperCase() === "SOW_READY" ||
    Boolean(data?.sowBucket);
  return {
    status: "applied",
    applied: [
      {
        batchId: source.batchId,
        plants: line.qty,
        secondaryOutwardId: source.secondaryOutwardId,
        label: source.label || shed,
        restoredTo: toSowing ? "sowing" : "shed",
      },
    ],
    result: data,
  };
}

export async function processHardeningParsed({
  parsed,
  chatJid,
  senderPhone,
  whatsappMessageId,
  savePendingOnAsk = true,
}) {
  const transportId = parsed.transportId;
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) {
    return {
      ok: false,
      reply: `❌ Transport not found: ${transportId}`,
      sessions: [],
    };
  }

  if (!parsed.lines?.length) {
    return {
      ok: false,
      reply: `❌ No plant lines parsed for TID ${transportId}`,
      sessions: [],
    };
  }

  const plantRows = parsed.kind === "load" ? await plantRowsForDispatch(dispatchDoc) : [];
  const ackLines = [];
  const askSessions = [];
  const touchedBatchIds = [];
  let anyApplied = false;
  let anyPending = false;
  const pendingLines = [];

  for (const line of parsed.lines) {
    try {
      const resolved =
        parsed.kind === "return"
          ? await resolveReturnLine(dispatchDoc, line)
          : await resolveLoadLine(dispatchDoc, plantRows, line);

      if (resolved.status === "applied") {
        anyApplied = true;
        for (const a of resolved.applied || []) {
          const dateBit = line.dateIso ? line.dateIso.slice(5).replace("-", "/") : "";
          const batchBit = line.batchNumber ? `Batch ${line.batchNumber}` : "";
          const where =
            parsed.kind === "return"
              ? a.restoredTo === "sowing"
                ? " → sowing"
                : " → shed"
              : "";
          ackLines.push(
            cleanAck(
              `• ${line.shed} — ${line.plant} ${line.variety || ""} ${batchBit} ${dateBit} — ${fmt(a.plants)}${parsed.kind === "return" ? " वापस" : ""}${where}`
            )
          );
        }
        if (resolved.touchedBatchIds) touchedBatchIds.push(...resolved.touchedBatchIds);
        continue;
      }

      if (resolved.ask || resolved.status === "ask" || resolved.status === "ask_or_pending") {
        const cands = resolved.candidates || [];
        if (cands.length && resolved.ask !== false && resolved.status !== "pending") {
          const askText = buildSowingAskText(line, cands, line.qty);
          askSessions.push({
            type: parsed.kind === "return" ? "hardening_return_pick" : "hardening_sow_pick",
            transportId,
            dispatchId: String(dispatchDoc._id),
            line,
            candidates: cands,
            plantRowIndex: resolved.plantRowIndex ?? cands[0]?.plantRowIndex ?? 0,
            orderId: cands[0]?.orderId || resolved.optionsOrderId || "",
            askText,
          });
          ackLines.push(askText);
          continue;
        }
      }

      anyPending = true;
      pendingLines.push({
        ...line,
        status: "pending",
        resolveNote: resolved.note || "Needs ERP",
        plantRowIndex: resolved.plantRowIndex ?? null,
        candidates: resolved.candidates || [],
      });
    } catch (err) {
      anyPending = true;
      pendingLines.push({
        ...line,
        status: "failed",
        resolveNote: err?.message || String(err),
        candidates: [],
      });
    }
  }

  let pendingDoc = null;
  if (anyPending && savePendingOnAsk) {
    pendingDoc = await WhatsAppHardeningLoadPending.create({
      kind: parsed.kind,
      status: "pending",
      transportId,
      dispatchId: dispatchDoc._id,
      whatsappMessageId: whatsappMessageId || undefined,
      chatJid: chatJid || "",
      senderPhone: senderPhone || "",
      rawMessage: parsed.raw || "",
      lines: pendingLines,
    });
    await alertAdmins(
      [
        `⏳ *WhatsApp hardening ${parsed.kind} — Pending*`,
        `TID: ${transportId}`,
        ...pendingLines.map((l) => `• ${l.shed} ${l.plant} ${l.variety} ${l.qty}: ${l.resolveNote}`),
        `Open ERP to approve.`,
      ].join("\n"),
      { tag: "whatsapp-hardening-pending" }
    ).catch(() => {});
  }

  let reply;
  if (anyApplied && !askSessions.length && !anyPending) {
    reply = [
      parsed.kind === "return" ? "✅ Return done" : "✅ Load done",
      `TID: ${transportId}`,
      ...ackLines,
      parsed.kind === "return"
        ? "Plants added back to sowing (when load was from sowing)."
        : "Stock minus + outward updated.",
    ].join("\n");
  } else if (askSessions.length) {
    reply = ackLines.join("\n\n");
  } else if (anyPending) {
    reply = [
      `⏳ Pending ERP`,
      `TID: ${transportId}`,
      ...pendingLines.map((l) => `• ${l.plant} ${l.variety}: ${l.resolveNote}`),
      `Approve in ERP, then stock will update.`,
    ].join("\n");
  } else {
    reply = `TID: ${transportId}\n${ackLines.join("\n") || "Nothing applied."}`;
  }

  return {
    ok: anyApplied || askSessions.length > 0 || anyPending,
    reply,
    sessions: askSessions,
    touchedBatchIds: [...new Set(touchedBatchIds)],
    dispatchId: String(dispatchDoc._id),
    transportId,
    kind: parsed.kind,
    pendingId: pendingDoc?._id ? String(pendingDoc._id) : null,
    anyApplied,
  };
}

/** After load: sowings with remaining &lt; 10% of sowed. */
export async function findSowingsNeedingClose(batchIds) {
  const ids = [...new Set((batchIds || []).filter((id) => mongoose.isValidObjectId(String(id))))];
  if (!ids.length) return [];
  const entries = await SowingEntry.find({
    sourceBatchId: { $in: ids },
    isIrrelevant: { $ne: true },
  })
    .select(
      "_id sourceBatchId requestNumber plantName subtypeName plantsSowed remainingPlants dispatchedPlants bufferPlants"
    )
    .lean();

  const out = [];
  for (const e of entries) {
    const sowed = Math.max(0, Number(e.plantsSowed) || 0);
    let left = Number(e.remainingPlants);
    if (!Number.isFinite(left)) {
      left = Math.max(0, sowed - (Number(e.dispatchedPlants) || 0));
    }
    if (left <= 0 || sowed <= 0) continue;
    if (left / sowed < 0.1) {
      out.push({
        entryId: String(e._id),
        batchId: String(e.sourceBatchId || ""),
        label: [e.requestNumber, e.plantName, e.subtypeName].filter(Boolean).join(" "),
        expected: left,
        sowed,
      });
    }
  }
  return out;
}

export async function closeSowingFromWhatsapp(entryId, plantsLeft) {
  return closeSowingStock(entryId, plantsLeft);
}

export async function unloadForEdit({ dispatchId, secondaryOutwardId, batchId, plants, performedBy }) {
  return executeSecondaryVehicleUnload({
    dispatchId,
    outwardSelections: [{ secondaryOutwardId, batchId, plants }],
    performedBy,
  });
}

export async function listLoadedForTransport(transportId) {
  const dispatchDoc = await findDispatchActiveByIdOrTransport(transportId);
  if (!dispatchDoc) return { dispatchDoc: null, lines: [] };
  const { lines } = await collectLoadedOutwardLinesForDispatch(dispatchDoc._id);
  return { dispatchDoc, lines };
}

/**
 * List all active sowings (not irrelevant) matching plant/variety — Fresh + Old.
 * Variety-only query (e.g. प्रचंड) matches subtype across plants.
 */
export async function listActiveSowingsStock({ plant = "", variety = "" } = {}) {
  const docs = await SowingEntry.find({ isIrrelevant: { $ne: true } })
    .select(
      "sourceBatchId requestNumber plantName subtypeName sowingDate sowDay sowingName plantReadyDate out shedName plantsSowed remainingPlants dispatchedPlants plantsTransferredOut bufferPlants oldBatch isMixBatch readyPlants readyPlantsReceived"
    )
    .sort({ sowingDate: -1, createdAt: -1 })
    .limit(200)
    .lean();

  const rows = [];
  for (const doc of docs) {
    if (plant && !namesLooseMatch(doc.plantName, plant)) continue;
    if (variety && !varietyLooseMatch(doc.subtypeName, variety) && !varietyLooseMatch(doc.plantName, variety)) {
      continue;
    }
    const sowed = Math.max(0, Math.floor(Number(doc.plantsSowed) || 0));
    const dispatched = Math.max(0, Math.floor(Number(doc.dispatchedPlants) || 0));
    const transferred = Math.max(0, Math.floor(Number(doc.plantsTransferredOut) || 0));
    let available = Number(doc.remainingPlants);
    if (!Number.isFinite(available)) {
      available = Math.max(0, sowed - dispatched - transferred);
    }
    available = Math.max(0, Math.floor(available));
    const name = String(doc.sowingName || "").trim();
    const isFresh = /^fresh$/i.test(name);
    const isOld = Boolean(doc.oldBatch) || /old|june|जुन/i.test(name);
    const kind = isFresh ? "Fresh" : isOld ? name || "Old" : name || "Active";
    const date = String(doc.sowingDate || doc.sowDay || "").trim();
    rows.push({
      entryId: String(doc._id),
      batchId: String(doc.sourceBatchId || ""),
      requestNumber: doc.requestNumber || "",
      plantName: doc.plantName || "",
      subtypeName: doc.subtypeName || "",
      shedName: doc.shedName || "",
      kind,
      sowingDate: date,
      available,
      sowed,
      dispatched,
    });
  }

  rows.sort((a, b) => {
    const ka = a.kind === "Fresh" ? 0 : 1;
    const kb = b.kind === "Fresh" ? 0 : 1;
    if (ka !== kb) return ka - kb;
    return String(b.sowingDate).localeCompare(String(a.sowingDate));
  });

  return rows;
}

export function formatActiveSowingsStockReply(query, rows) {
  const title = `📦 Stock — ${[query.plant, query.variety].filter(Boolean).join(" ") || "query"}`.trim();
  if (!rows.length) {
    return `${title}\nNo active sowings found (Fresh/Old).`;
  }
  const lines = rows.map((r, i) => {
    const dateBit = r.sowingDate
      ? (() => {
          const m = String(r.sowingDate).match(/(\d{4})-(\d{2})-(\d{2})/);
          return m ? `${m[3]}/${m[2]}` : r.sowingDate;
        })()
      : "";
    const label = [r.kind, dateBit].filter(Boolean).join(" ");
    const crop = [r.plantName, r.subtypeName].filter(Boolean).join(" ");
    const shed = r.shedName ? ` · ${r.shedName}` : "";
    const req = r.requestNumber ? ` · ${r.requestNumber}` : "";
    return `${i + 1}) ${label} — ${fmt(r.available)} left${shed}\n   ${crop}${req} (sowed ${fmt(r.sowed)}, out ${fmt(r.dispatched)})`;
  });
  const total = rows.reduce((s, r) => s + r.available, 0);
  return [title, `Active sowings: ${rows.length} · Total available: ${fmt(total)}`, ...lines].join("\n");
}

export { namesLooseMatch, varietyLooseMatch, labelSowing, fmt };
