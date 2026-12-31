import DispatchBatch from "../models/dispatchBatch.model.js";
import PlantCms from "../models/plantCms.model.js";
import Shade from "../models/shadeSchema.model.js";
import WhatsAppLagwadPending from "../models/whatsappLagwadPending.model.js";
import { secondaryDirectLagwad } from "./plantOutward.controller.js";
import { parseAnyLagwadSlip } from "../services/lagwadWhatsappSlipParser.service.js";
import { buildLagwadPendingItems } from "../services/whatsappLagwadInbound.service.js";
import { splitLagwadQtyForSlot } from "../utility/lagwadSlotPlantsSplit.js";
import { refreshPlantOutwardExpected } from "../services/stockExpectedRefresh.service.js";

function expectedOfSplit(sizeSplit) {
  return ["R1", "R2", "R3"].reduce(
    (sum, code) => {
      const split = splitLagwadQtyForSlot(sizeSplit?.[code] || 0, 10);
      return {
        expectedPlants: sum.expectedPlants + split.actualPlants,
        expectedMortality: sum.expectedMortality + split.expectedMortality,
      };
    },
    { expectedPlants: 0, expectedMortality: 0 }
  );
}

const DEFAULT_CAVITY = 104;

async function runSecondaryDirectLagwad(batchId, body, user) {
  let statusCode = 200;
  let payload = null;
  const mockReq = {
    params: { batchId: String(batchId) },
    body,
    user: user || { name: "Office Admin", role: "SUPER_ADMIN" },
  };

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const mockRes = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        payload = data;
        finish();
        return this;
      },
    };
    const mockNext = (err) => {
      if (err) {
        statusCode = err.statusCode || err.status || 500;
        payload = { success: false, message: err.message || "Lagwad save failed" };
      }
      finish();
    };
    try {
      const ret = secondaryDirectLagwad(mockReq, mockRes, mockNext);
      if (ret && typeof ret.then === "function") {
        ret.then(() => {}, mockNext);
      }
    } catch (err) {
      mockNext(err);
    }
    setTimeout(finish, 60000);
  });

  const failed =
    statusCode < 200 ||
    statusCode >= 300 ||
    payload?.success === false ||
    payload?.status === "Error" ||
    payload?.status === "error";
  return { ok: !failed && Boolean(payload), statusCode, payload };
}

/**
 * GET /api/v1/laboutward/whatsapp-lagwad-pending
 */
export async function getWhatsAppPendingLagwads(_req, res) {
  try {
    const [pending, plants, batches, shades] = await Promise.all([
      WhatsAppLagwadPending.find({ status: "pending" }).sort({ createdAt: 1 }).lean(),
      PlantCms.find({})
        .select("_id name subtypes._id subtypes.name subtypes.plantReadyDays")
        .sort({ name: 1 })
        .lean(),
      DispatchBatch.find({ isActive: { $ne: false } })
        .select("_id batchNumber plantCmsId plantSubtypeId primaryPlantReadyDays secondaryPlantReadyDays")
        .sort({ createdAt: -1 })
        .limit(1000)
        .lean(),
      Shade.find({ isActive: { $ne: false } }).select("_id name").sort({ name: 1 }).lean(),
    ]);

    return res.status(200).json({
      success: true,
      count: pending.length,
      pending,
      plants,
      batches,
      shades,
    });
  } catch (err) {
    console.error("[WhatsAppPendingLagwad] list error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to load pending lagwads" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-lagwad-pending/parse-message
 */
export async function parseLagwadMessageToPending(req, res) {
  try {
    const text = String(req.body?.message || "").trim();
    if (!text) {
      return res.status(400).json({ success: false, message: "Please paste a lagwad message" });
    }
    const parsed = parseAnyLagwadSlip(text);
    if (!parsed?.items?.length) {
      return res.status(400).json({
        success: false,
        message:
          "Could not find lagwad rows. Use आजची लागवड (R1/R2/R3) or Ready SB गाडी खाली केली with Cup/Ellipot.",
      });
    }
    const items = await buildLagwadPendingItems(parsed);
    const inwardDate = parsed.inwardDate || new Date().toISOString().slice(0, 10);
    const doc = await WhatsAppLagwadPending.create({
      status: "pending",
      slipKind: parsed.slipKind || "standard",
      groupJid: "erp-manual",
      senderPhone: req.user?.name || req.user?.email || "ERP",
      rawMessage: text,
      inwardDate,
      laboursLadies: parsed.laboursLadies || 0,
      laboursGents: parsed.laboursGents || 0,
      reportedTotal: parsed.reportedTotal || 0,
      calculatedTotal: parsed.calculatedTotal || 0,
      items,
    });
    return res.status(200).json({
      success: true,
      pending: doc,
      message: `Parsed ${items.length} shed row${items.length > 1 ? "s" : ""} for approval`,
    });
  } catch (err) {
    console.error("[WhatsAppPendingLagwad] parse-message error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Failed to parse message" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-lagwad-pending/:id/approve
 */
export async function approveWhatsAppPendingLagwad(req, res) {
  try {
    const doc = await WhatsAppLagwadPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending lagwad slip not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }

    const { inwardDate, laboursLadies, laboursGents, items } = req.body || {};
    const finalDate = String(inwardDate || doc.inwardDate || new Date().toISOString().slice(0, 10)).trim();
    const ladies = Number(laboursLadies ?? doc.laboursLadies) || 0;
    const gents = Number(laboursGents ?? doc.laboursGents) || 0;
    const markReadyLagwad = doc.slipKind === "ready_sb_unload";

    const editedItems = Array.isArray(items) && items.length ? items : doc.items.toObject();
    const updatedItems = [];
    const errors = [];

    for (let i = 0; i < editedItems.length; i += 1) {
      const raw = editedItems[i];
      let r1 = Math.max(0, Math.floor(Number(raw.sizeSplit?.R1) || 0));
      let r2 = Math.max(0, Math.floor(Number(raw.sizeSplit?.R2) || 0));
      let r3 = Math.max(0, Math.floor(Number(raw.sizeSplit?.R3) || 0));
      let readyUnloadNote = String(raw.readyUnloadNote || "").trim();
      if (markReadyLagwad) {
        const batchKey = String(raw.batchNumber || "").toLowerCase();
        const splitLine =
          /_cup$/i.test(batchKey) ||
          /_ell?i?pot$/i.test(batchKey) ||
          /^(cup|ell?i?pot)$/i.test(String(raw.readyUnloadKind || ""));
        if (splitLine) {
          r1 = r1 + r2 + r3;
          r2 = 0;
          r3 = 0;
          if (!readyUnloadNote) {
            if (/_cup$/i.test(batchKey) || raw.readyUnloadKind === "cup") {
              readyUnloadNote = r1 > 0 ? `Cup ${r1.toLocaleString("en-IN")}` : "";
            } else {
              readyUnloadNote = r1 > 0 ? `Ellipot ${r1.toLocaleString("en-IN")}` : "";
            }
          }
        } else {
          let cupQ = Math.max(0, Math.floor(Number(raw.cupQty) || 0));
          let ellQ = Math.max(0, Math.floor(Number(raw.ellipotQty) || 0));
          if (!cupQ && !ellQ && r3 > 0) {
            cupQ = r1;
            ellQ = r3;
          }
          if (!readyUnloadNote && (cupQ > 0 || ellQ > 0)) {
            const parts = [];
            if (cupQ > 0) parts.push(`Cup ${cupQ.toLocaleString("en-IN")}`);
            if (ellQ > 0) parts.push(`Ellipot ${ellQ.toLocaleString("en-IN")}`);
            readyUnloadNote = parts.join(" · ");
          }
          r1 = r1 + r2 + r3;
          r2 = 0;
          r3 = 0;
        }
      }
      const totalPlants = r1 + r2 + r3;
      const cavity = Math.max(1, Math.floor(Number(raw.cavity) || DEFAULT_CAVITY));
      const pollyhouse = String(raw.pollyhouse || raw.rawShed || "").trim();
      const batchId = raw.batchId || null;

      const nextItem = {
        rawLine: raw.rawLine || "",
        rawShed: raw.rawShed || "",
        pollyhouse,
        batchNumber: raw.batchNumber || "",
        batchId,
        batchFound: Boolean(batchId),
        plantId: raw.plantId || null,
        plantName: raw.plantName || "",
        subtypeId: raw.subtypeId || null,
        subtypeName: raw.subtypeName || "",
        defaultedToBananaG9: Boolean(raw.defaultedToBananaG9),
        sizeSplit: { R1: r1, R2: r2, R3: r3 },
        cupQty: Math.max(0, Math.floor(Number(raw.cupQty) || 0)),
        ellipotQty: Math.max(0, Math.floor(Number(raw.ellipotQty) || 0)),
        readyUnloadNote,
        readyUnloadKind: String(raw.readyUnloadKind || "").trim(),
        totalPlants,
        ...(markReadyLagwad
          ? { expectedPlants: totalPlants, expectedMortality: 0 }
          : expectedOfSplit({ R1: r1, R2: r2, R3: r3 })),
        mortalityPct: markReadyLagwad ? 0 : 10,
        cavity,
        recorded: Boolean(raw.recorded),
        recordError: "",
      };

      if (totalPlants > 0 && !nextItem.recorded) {
        if (!batchId) {
          nextItem.recordError = "Batch not found — create batch first";
          errors.push(`${pollyhouse || `Row ${i + 1}`}: Batch not found — create batch first`);
        } else {
          const trays = Math.ceil(totalPlants / cavity);
          const readyDate = new Date(finalDate);
          if (!markReadyLagwad) readyDate.setDate(readyDate.getDate() + 30);
          const dispatchDay = markReadyLagwad
            ? finalDate
            : readyDate.toISOString().slice(0, 10);
          const body = {
            sizeSplit: { R1: r1, R2: r2, R3: r3 },
            cavity,
            numberOfTrays: trays,
            secondaryInwardDate: finalDate,
            dateOfDispatch: dispatchDay,
            pollyhouse,
            laboursLadies: Math.max(ladies + gents, 1),
            laboursGents: gents,
            remarks: markReadyLagwad
              ? ["WhatsApp Ready SB गाडी खाली", readyUnloadNote].filter(Boolean).join(" · ")
              : "Approved from WhatsApp lagwad slip",
            ...(markReadyLagwad ? { markReadyLagwad: true } : {}),
          };
          const result = await runSecondaryDirectLagwad(batchId, body, req.user);
          if (result.ok) {
            nextItem.recorded = true;
          } else {
            const msg = result.payload?.message || `Save failed (HTTP ${result.statusCode})`;
            nextItem.recordError = msg;
            errors.push(`${pollyhouse || `Row ${i + 1}`}: ${msg}`);
          }
        }
      }

      updatedItems.push(nextItem);
    }

    doc.inwardDate = finalDate;
    doc.laboursLadies = ladies;
    doc.laboursGents = gents;
    doc.items = updatedItems;
    doc.calculatedTotal = updatedItems.reduce((s, it) => s + (Number(it.totalPlants) || 0), 0);

    const recordedBatchIds = [
      ...new Set(updatedItems.filter((it) => it.recorded && it.batchId).map((it) => String(it.batchId))),
    ];
    for (const batchId of recordedBatchIds) {
      await refreshPlantOutwardExpected({ batchId });
    }

    if (errors.length > 0) {
      await doc.save();
      return res.status(400).json({ success: false, message: errors.join("; "), slip: doc });
    }

    doc.status = "approved";
    doc.approvedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.approvedAt = new Date();
    await doc.save();

    return res.status(200).json({ success: true, message: "WhatsApp lagwad slip approved", slip: doc });
  } catch (err) {
    console.error("[WhatsAppPendingLagwad] approve error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Approve failed" });
  }
}

/**
 * POST /api/v1/laboutward/whatsapp-lagwad-pending/:id/reject
 */
export async function rejectWhatsAppPendingLagwad(req, res) {
  try {
    const doc = await WhatsAppLagwadPending.findById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Pending lagwad slip not found" });
    if (doc.status !== "pending") {
      return res.status(409).json({ success: false, message: `Slip is already ${doc.status}` });
    }
    doc.status = "rejected";
    doc.rejectedBy = req.user?.name || req.user?.email || "Office Admin";
    doc.rejectedAt = new Date();
    doc.rejectReason = String(req.body?.reason || "Rejected by Office Admin").trim();
    await doc.save();
    return res.status(200).json({ success: true, message: "Pending lagwad slip rejected", slip: doc });
  } catch (err) {
    console.error("[WhatsAppPendingLagwad] reject error:", err);
    return res.status(500).json({ success: false, message: err?.message || "Reject failed" });
  }
}
