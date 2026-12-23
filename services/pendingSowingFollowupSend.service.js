/**
 * Load unmatched pending sowings and post the follow-up to the sowing group.
 */

import SowingRequest from "../models/sowingRequest.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import WhatsAppSowingPending from "../models/whatsappSowingPending.model.js";
import { sendWhatsAppText } from "./whatsapp/transport.js";
import { getIstTodayYmd, getIstYesterdayYmd } from "../utility/istCalendar.js";
import {
  buildPendingSowingFollowupMessage,
  pendingFollowupRequests,
} from "./pendingSowingFollowup.service.js";

function sowingGroupJid() {
  return String(process.env.WHATSAPP_SOWING_GROUP_JID || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)[0] || "";
}

async function matchedRequestIds() {
  const ids = new Set();
  const [entries, slips] = await Promise.all([
    SowingEntry.find({
      sowingRequestId: { $ne: null },
      plantsSowed: { $gt: 0 },
    })
      .select("sowingRequestId")
      .lean(),
    WhatsAppSowingPending.find({ status: "pending" })
      .select("items.matchedRequestId items.matchStatus items.recorded")
      .lean(),
  ]);

  for (const entry of entries) {
    if (entry.sowingRequestId) ids.add(String(entry.sowingRequestId));
  }
  for (const slip of slips) {
    for (const item of slip.items || []) {
      if (item?.matchStatus === "matched" && item.matchedRequestId && !item.recorded) {
        ids.add(String(item.matchedRequestId));
      }
    }
  }
  return ids;
}

export async function loadPendingSowingFollowup() {
  const todayYmd = getIstTodayYmd();
  const yesterdayYmd = getIstYesterdayYmd();
  const [requests, matchedIds] = await Promise.all([
    SowingRequest.find({
      status: { $in: ["pending", "processing", "issued"] },
      sowingCompleted: { $ne: true },
    })
      .select(
        "plantName subtypeName requestNumber packetsRequested packetsIssued tentativePlantsPerPacket requestedDate issuedDate notes linkedOrderIds isExcessiveSowing sowingCompleted sowedQuantity"
      )
      .lean(),
    matchedRequestIds(),
  ]);

  const pending = pendingFollowupRequests(requests, matchedIds);
  const message = buildPendingSowingFollowupMessage({
    requests: pending,
    todayYmd,
    yesterdayYmd,
  });
  return {
    todayYmd,
    pendingCount: pending.length,
    skippedCount: requests.length - pending.length,
    message,
    requestNumbers: pending.map((row) => row.requestNumber).filter(Boolean),
  };
}

export async function sendPendingSowingFollowup() {
  const loaded = await loadPendingSowingFollowup();
  if (!loaded.message) {
    return { ...loaded, sent: false, reason: "nothing_pending" };
  }
  const jid = sowingGroupJid();
  if (!jid) {
    return { ...loaded, sent: false, reason: "missing_sowing_group" };
  }
  const result = await sendWhatsAppText(jid, loaded.message);
  return {
    ...loaded,
    sent: Boolean(result?.ok),
    reason: result?.ok ? "sent" : result?.reason || "send_failed",
    jid,
    messageId: result?.messageId || null,
  };
}
