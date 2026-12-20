import WhatsAppStockLog from "../models/whatsappStockLog.model.js";

export async function writeStockLog(row) {
  try {
    await WhatsAppStockLog.create({
      at: new Date(),
      action: String(row?.action || "").slice(0, 40),
      qty: Math.floor(Number(row?.qty) || 0),
      label: String(row?.label || "").slice(0, 160),
      transportId: String(row?.transportId || "").slice(0, 40),
      stockChange: Math.floor(Number(row?.stockChange) || 0),
      excessChange: Math.floor(Number(row?.excessChange) || 0),
      note: String(row?.note || "").slice(0, 200),
      entryId: String(row?.entryId || "").slice(0, 40),
      targetEntryId: String(row?.targetEntryId || "").slice(0, 40),
      dispatchId: String(row?.dispatchId || "").slice(0, 40),
      batchId: String(row?.batchId || "").slice(0, 40),
      shed: String(row?.shed || "").slice(0, 80),
      batchNumber: String(row?.batchNumber || "").slice(0, 40),
      sowingDate: String(row?.sowingDate || "").slice(0, 20),
      kind: String(row?.kind || "").slice(0, 20),
    });
  } catch (err) {
    console.error("[stock log]", err?.message || err);
  }
}

export async function listStockLogs(days = 14) {
  const span = Math.min(60, Math.max(1, Number(days) || 14));
  const since = new Date(Date.now() - span * 24 * 60 * 60 * 1000);
  const rows = await WhatsAppStockLog.find({ at: { $gte: since } })
    .sort({ at: -1 })
    .limit(200)
    .lean();
  return rows.map((row) => ({
    id: String(row._id),
    at: row.at,
    action: row.action || "",
    qty: row.qty || 0,
    label: row.label || "",
    transportId: row.transportId || "",
    stockChange: row.stockChange || 0,
    excessChange: row.excessChange || 0,
    note: row.note || "",
    entryId: row.entryId || "",
    targetEntryId: row.targetEntryId || "",
    dispatchId: row.dispatchId || "",
    batchId: row.batchId || "",
    shed: row.shed || "",
    batchNumber: row.batchNumber || "",
    sowingDate: row.sowingDate || "",
    kind: row.kind || "",
    editable: activityCanChange(row),
  }));
}

function activityCanChange(row) {
  const action = row.action;
  if (row.kind === "primary" && action === "edit") return false;
  if (["primary_receive", "primary_lagwad", "primary_dispatch"].includes(action)) {
    return Boolean(row.entryId && row.batchId);
  }
  if (["mortality", "excess"].includes(action)) return Boolean(row.entryId || row.batchId);
  if (action === "old") return Boolean(row.targetEntryId && (row.entryId || row.batchId));
  if (["gap_minus", "gap_add", "edit"].includes(action)) {
    return Boolean(row.dispatchId && (row.batchNumber || row.sowingDate));
  }
  return false;
}
