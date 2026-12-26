import mongoose from "mongoose";

const auditSchema = new mongoose.Schema(
  {
    who: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    action: { type: String, required: true, index: true },
    refType: { type: String, default: "" },
    refId: { type: mongoose.Schema.Types.ObjectId },
    before: { type: mongoose.Schema.Types.Mixed },
    after: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true, collection: "ram_agri_audit_logs" }
);

auditSchema.index({ refType: 1, refId: 1, createdAt: -1 });

const RamAgriAuditLog =
  mongoose.models.RamAgriAuditLog || mongoose.model("RamAgriAuditLog", auditSchema);

export default RamAgriAuditLog;

export async function writeAudit({ who, action, refType, refId, before, after }) {
  await RamAgriAuditLog.create({
    who: who || undefined,
    action,
    refType: refType || "",
    refId: refId || undefined,
    before: before ?? undefined,
    after: after ?? undefined,
  });
}