/**
 * Pull older WhatsApp group messages (on-demand history) and backfill farmer visits.
 * Uses Baileys fetchMessageHistory: send a tiny cursor message, then request older msgs.
 */
import { getActiveSocket, isWhatsAppReady, listWhatsAppGroups } from "./whatsapp/connection.js";
import {
  listConfiguredFarmerVisitGroupJids,
  processFarmerVisitHistoryMessages,
} from "./whatsappFarmerVisitInbound.service.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function visitGroupSet() {
  return new Set(listConfiguredFarmerVisitGroupJids());
}

async function waitForHistoryBatch(socket, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.ev.off("messaging-history.set", onHistory);
      resolve([]);
    }, timeoutMs);

    function onHistory({ messages }) {
      const batch = Array.isArray(messages) ? messages : [];
      if (!batch.length) return;
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.ev.off("messaging-history.set", onHistory);
      resolve(batch);
    }

    socket.ev.on("messaging-history.set", onHistory);
  });
}

async function syncOneGroup(socket, groupJid, { count = 80, subject = "" } = {}) {
  const sent = await socket.sendMessage(groupJid, {
    text: "📡 ERP farmer-visit sync",
  });
  const key = sent?.key;
  const ts = sent?.messageTimestamp || Math.floor(Date.now() / 1000);
  if (!key?.id) {
    return { groupJid, subject, ok: false, reason: "no_sent_key", created: 0, scanned: 0 };
  }

  const historyPromise = waitForHistoryBatch(socket, 12000);
  try {
    await socket.fetchMessageHistory(count, key, ts);
  } catch (err) {
    return {
      groupJid,
      subject,
      ok: false,
      reason: err?.message || String(err),
      created: 0,
      scanned: 0,
    };
  }

  const batch = await historyPromise;
  const summary = await processFarmerVisitHistoryMessages(batch, {
    groupSubjects: { [groupJid]: subject },
  });
  return {
    groupJid,
    subject,
    ok: true,
    historyMessages: batch.length,
    ...summary,
  };
}

/**
 * Sync past captions from configured visit/booking groups (or one groupJid).
 */
export async function syncFarmerVisitWhatsAppHistory({ groupJid = "", count = 80 } = {}) {
  if (!isWhatsAppReady) throw new Error("WhatsApp is not connected");
  const socket = getActiveSocket();
  if (!socket?.fetchMessageHistory || !socket?.sendMessage) {
    throw new Error("WhatsApp socket cannot fetch history");
  }

  const groups = await listWhatsAppGroups().catch(() => []);
  const subjectById = Object.fromEntries(groups.map((g) => [g.id, g.subject || ""]));
  const missionGroups = groups.filter((g) => /mission\s*100\s*%?\s*booking/i.test(g.subject || ""));
  const allowed = visitGroupSet();
  let targets = [];
  if (groupJid) {
    targets = [String(groupJid).trim()];
  } else if (missionGroups.length) {
    targets = missionGroups.map((g) => g.id);
  } else if (allowed.size) {
    targets = [...allowed];
  } else {
    throw new Error(
      'Mission 100% Booking For season group not found. Add the linked WhatsApp number to that group first.'
    );
  }

  const results = [];
  for (const jid of targets) {
    if (!jid.endsWith("@g.us")) continue;
    const one = await syncOneGroup(socket, jid, {
      count,
      subject: subjectById[jid] || "",
    });
    results.push(one);
    await sleep(800);
  }

  const created = results.reduce((sum, row) => sum + (Number(row.created) || 0), 0);
  const scanned = results.reduce((sum, row) => sum + (Number(row.scanned) || 0), 0);
  const matched = results.reduce((sum, row) => sum + (Number(row.matched) || 0), 0);
  return { groups: results.length, created, scanned, matched, results };
}
