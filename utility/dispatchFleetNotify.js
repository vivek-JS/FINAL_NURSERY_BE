import User from "../models/user.model.js";
import { sendFcmNotification } from "./fcmPush.js";
import { persistInboxOnce } from "./notificationInbox.js";
import { sendCustomNotification } from "./pushNotification.js";

/** Super Admin plus anyone with canManageTrips (e.g. Neha — SALES with trips). */
const DISPATCH_ALERT_ROLES = ["SUPER_ADMIN", "SUPERADMIN"];
/** Shed loaders who must see "load more plants" after office +qty. */
const SHED_LOAD_ROLES = ["SECONDARY", "SECONDARY_ADMIN", "SHED", "SHED_OPS"];

function displaySlipNumber(raw) {
  return String(raw || "").replace(/^FS-/i, "").trim();
}

function vehicleLine(d = {}) {
  return [d.vehicleNumber, d.vehicleName, d.driverName].filter(Boolean).join(" · ");
}

async function tripManagers() {
  return User.find({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: DISPATCH_ALERT_ROLES } },
      { jobTitle: { $in: DISPATCH_ALERT_ROLES } },
      { canManageTrips: true },
    ],
  })
    .select("_id expoPushToken fcmToken name")
    .lean();
}

async function shedLoadRecipients() {
  return User.find({
    isDisabled: { $ne: true },
    $or: [
      { role: { $in: SHED_LOAD_ROLES } },
      { jobTitle: { $in: SHED_LOAD_ROLES } },
    ],
  })
    .select("_id expoPushToken fcmToken name role jobTitle")
    .lean();
}

async function notifyUsers(users, { title, body, type, data, dedupeKey }) {
  for (const user of users || []) {
    await persistInboxOnce({
      userId: user._id,
      title,
      body,
      type,
      data,
      dedupeKey,
    });
    const pushData = { type, ...data, dedupeKey };
    let sent = false;
    if (type !== "freight_slip" && user.fcmToken) {
      try {
        sent = await sendFcmNotification({ token: user.fcmToken, title, body, data: pushData });
      } catch (err) {
        console.error("[dispatchFleetNotify] fcm failed:", err?.message || err);
      }
    }
    if (user.expoPushToken) {
      try {
        await sendCustomNotification(user.expoPushToken, title, body, pushData);
        sent = true;
      } catch (err) {
        console.error("[dispatchFleetNotify] expo failed:", err?.message || err);
      }
    }
    if (!sent) {
      console.log("[dispatchFleetNotify] inbox only (no phone token)", String(user._id), user.name || "");
    }
  }
}

async function notifyTripManagers({ title, body, type, data, dedupeKey }) {
  await notifyUsers(await tripManagers(), { title, body, type, data, dedupeKey });
}

/** Trip managers + secondary shed so Flutter inbox shows load-more immediately. */
async function notifyTripManagersAndShed({ title, body, type, data, dedupeKey }) {
  const [managers, shed] = await Promise.all([tripManagers(), shedLoadRecipients()]);
  const seen = new Set();
  const merged = [];
  for (const u of [...managers, ...shed]) {
    const id = String(u._id);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(u);
  }
  await notifyUsers(merged, { title, body, type, data, dedupeKey });
}

/** After a vehicle dispatch is committed. Also fires the slip notice when a slip was saved with it. */
export function notifyDispatchCreated(dispatch, slip) {
  void (async () => {
    try {
      if (!dispatch?._id) return;
      const tid = dispatch.transportId || "";
      const where = vehicleLine(dispatch);
      await notifyTripManagers({
        title: slip ? "नवीन डिस्पॅच · New dispatch" : "नवीन डिस्पॅच",
        body: slip
          ? `#${tid}${where ? ` · ${where}` : ""}`
          : `Driver slip बनवा${tid ? ` · #${tid}` : ""}${where ? ` · ${where}` : ""}`,
        type: "dispatch",
        data: {
          dispatchId: String(dispatch._id),
          transportId: String(tid),
          kind: "dispatch_created",
        },
        dedupeKey: `dispatch:${dispatch._id}:created`,
      });
      if (slip) await notifyFreightSlipCreated(slip, dispatch);
      const { scheduleAdminDispatchWhatsApp } = await import("./adminLoadWhatsApp.js");
      scheduleAdminDispatchWhatsApp(dispatch, { cancelled: false });
    } catch (err) {
      console.error("[dispatchFleetNotify] dispatch created:", err?.message || err);
    }
  })();
}

/** First tentative driver slip for a dispatch. */
export function notifyFreightSlipCreated(slip, dispatch = {}) {
  void (async () => {
    try {
      if (!slip?._id) return;
      const number = displaySlipNumber(slip.slipNumber) || "slip";
      const tid = slip.transportId || dispatch.transportId || "";
      const where = vehicleLine({ ...dispatch, ...slip });
      await notifyTripManagers({
        title: "भाडे पावती · Driver slip",
        body: `${number}${tid ? ` · #${tid}` : ""}${where ? ` · ${where}` : ""}`,
        type: "freight_slip",
        data: {
          dispatchId: String(slip.dispatchId || dispatch._id || ""),
          slipId: String(slip._id),
          slipNumber: number,
          kind: "slip_created",
        },
        dedupeKey: `freight-slip:${slip._id}:created`,
      });
    } catch (err) {
      console.error("[dispatchFleetNotify] slip created:", err?.message || err);
    }
  })();
}

export function isNewFreightSlip(slip) {
  const history = Array.isArray(slip?.history) ? slip.history : [];
  return history.length === 1 && history[0]?.action === "TENTATIVE_CREATED";
}

/**
 * Shed loaded more crates onto a vehicle that already had plants on board.
 * (First load stays silent here — create + DISPATCHED alerts already cover that.)
 */
export function notifyVehicleLoadMore(dispatch, { plantsAdded = 0, loadedTotal = 0, changedBy = "" } = {}) {
  void (async () => {
    try {
      if (!dispatch?._id || plantsAdded < 1) return;
      const tid = dispatch.transportId || "";
      const where = vehicleLine(dispatch);
      const by = changedBy ? ` · ${changedBy}` : "";
      await notifyTripManagers({
        title: "अधिक लोड · More crates loaded",
        body: `#${tid}${where ? ` · ${where}` : ""} · +${Number(plantsAdded).toLocaleString("en-IN")} plants${
          loadedTotal > 0 ? ` (total ${Number(loadedTotal).toLocaleString("en-IN")})` : ""
        }${by}`,
        type: "dispatch",
        data: {
          dispatchId: String(dispatch._id),
          transportId: String(tid),
          kind: "load_more",
          plantsAdded: Number(plantsAdded) || 0,
          loadedTotal: Number(loadedTotal) || 0,
        },
        dedupeKey: `dispatch:${dispatch._id}:load-more:${Number(loadedTotal) || plantsAdded}`,
      });
    } catch (err) {
      console.error("[dispatchFleetNotify] load more:", err?.message || err);
    }
  })();
}

function plantChangePhrase(qtyDeltas) {
  let up = 0;
  let down = 0;
  for (const row of qtyDeltas || []) {
    const n = Math.round(Number(row?.delta) || 0);
    if (n > 0) up += n;
    else if (n < 0) down += Math.abs(n);
  }
  const fmt = (n) => n.toLocaleString("en-IN");
  if (up > 0 && down > 0) return `${fmt(up)} रोपे वाढवा · ${fmt(down)} रोपे कमी करा`;
  if (up > 0) return `${fmt(up)} रोपे वाढवा`;
  if (down > 0) return `${fmt(down)} रोपे कमी करा`;
  return "";
}

/**
 * Office changed the plant count on a vehicle the shed already has.
 * The full-screen card says how many plants to add or remove.
 */
export function notifyDispatchLoadEdited(
  dispatch,
  { qtyDeltas = [], changedBy = "", editedAt = null } = {}
) {
  void (async () => {
    try {
      if (!dispatch?._id) return;
      const tid = dispatch.transportId || "";
      const where = vehicleLine(dispatch);
      const phrase = plantChangePhrase(qtyDeltas);
      const title = phrase || "लोड संपादित";
      const by = changedBy ? ` · ${changedBy}` : "";
      const stamp = editedAt ? new Date(editedAt).getTime() : Date.now();
      const net = (qtyDeltas || []).reduce((s, d) => s + (Number(d?.delta) || 0), 0);
      await notifyTripManagersAndShed({
        title,
        body: [`#${tid}`, where, phrase].filter(Boolean).join(" · ") + by,
        type: "dispatch",
        data: {
          dispatchId: String(dispatch._id),
          transportId: String(tid),
          kind: "load_edited",
          plantsDelta: String(net),
        },
        dedupeKey: `dispatch:${dispatch._id}:load-edited:${stamp}`,
      });
    } catch (err) {
      console.error("[dispatchFleetNotify] load edited:", err?.message || err);
    }
  })();
}
