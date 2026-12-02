import {
  buildListFilter,
  openShedDispatches,
} from "./secondaryVehicleDispatchesList.service.js";
import { dispatchNeedsMoreLoad } from "./shedNeedsMoreLoad.js";

const IST_OFFSET_MS = 330 * 60 * 1000;

function istDayKey(value) {
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return "";
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const d = String(ist.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * One row per created day for the shed list. Counts exclude farmer Give
 * (instant pickup). Full cards load later with the same list API and `date`.
 */
export async function listDispatchDayCounts({
  search = "",
  status = "",
  from = "",
  to = "",
  assignedToUserId = "",
} = {}) {
  const statusFilter = String(status || "").trim().toLowerCase();
  const open = await openShedDispatches(
    buildListFilter({
      search: String(search || "").trim(),
      statusFilter: "",
      date: "",
      from,
      to,
      assignedToUserId,
    })
  );
  const fleet = open.filter((d) => !d.isInstantPickup);
  const short = fleet.filter((d) => dispatchNeedsMoreLoad(d));
  const shortIds = new Set(short.map((d) => String(d._id)));
  const pending = fleet.filter(
    (d) =>
      !shortIds.has(String(d._id)) &&
      (d.transportStatus === "PENDING" || d.transportStatus === "IN_TRANSIT")
  );
  const loaded = fleet.filter(
    (d) => !shortIds.has(String(d._id)) && d.transportStatus === "LOADED"
  );
  const visible =
    statusFilter === "loaded"
      ? loaded
      : statusFilter === "short"
        ? short
        : statusFilter === "pending"
          ? pending
          : fleet;
  const counts = new Map();
  for (const row of visible) {
    const key = istDayKey(row.createdAt);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const days = [...counts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, count]) => ({ date, count }));
  return {
    days,
    pendingTotal: pending.length,
    loadedTotal: loaded.length,
    shortTotal: short.length,
  };
}
