/**
 * Sarvam STT (mr-IN) — V01–V04. Transcript only; V03 typed fields enforced in chat/core.
 */
export async function transcribeVoice(audioBuffer) {
  const key = String(process.env.SARVAM_API_KEY || "").trim();
  if (!key || !audioBuffer?.length) return { ok: false, error: "speech_disabled" };
  try {
    const form = new FormData();
    form.append("file", new Blob([audioBuffer]), "voice.ogg");
    const res = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": key },
      body: form,
    });
    if (!res.ok) return { ok: false, error: "speech_failed" };
    const data = await res.json();
    const transcript = String(data?.transcript || data?.text || "").trim();
    if (!transcript) return { ok: false, error: "speech_unclear" };
    return { ok: true, transcript };
  } catch {
    return { ok: false, error: "speech_failed" };
  }
}

export const VOICE_TYPED_FIELDS = new Set(["mobile", "account", "ifsc", "account no", "mobile*"]);