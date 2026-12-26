import Bull from "bull";
import { getRedisUrlForBull } from "../../../../config/voiceFeedback.config.js";
import { handleChatMessage } from "../../chat/core.js";
import { sendWhatsAppText } from "../../../../services/whatsapp/transport.js";

let queue = null;

function redisOpts() {
  return getRedisUrlForBull();
}

export function getRamAgriInboundQueue() {
  const redis = redisOpts();
  if (!redis) return null;
  if (!queue) {
    queue = new Bull("ram-agri-input-inbound", redis, {
      defaultJobOptions: { removeOnComplete: 200, removeOnFail: 50, attempts: 2 },
    });
    queue.process(async (job) => {
      const result = await handleChatMessage(job.data);
      const { replyToJid, replyToPhone } = job.data;
      const body = result?.reply;
      if (body && replyToJid) {
        await sendWhatsAppText(replyToJid, body).catch((e) =>
          console.error("[ram-agri-input] reply failed:", e?.message)
        );
      } else if (body && replyToPhone) {
        await sendWhatsAppText(`${replyToPhone}@s.whatsapp.net`, body).catch(() => {});
      }
      return result;
    });
  }
  return queue;
}

export async function enqueueRamAgriInbound(payload) {
  const q = getRamAgriInboundQueue();
  if (!q) {
    return handleChatMessage(payload);
  }
  return q.add(payload, { jobId: payload.externalId || undefined });
}