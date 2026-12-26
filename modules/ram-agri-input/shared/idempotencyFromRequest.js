/** @param {import('express').Request} req */
export function idempotencyKeyFromRequest(req) {
  const h = req.headers["idempotency-key"] || req.headers["Idempotency-Key"];
  const fromBody = req.body?.idempotencyKey;
  const key = String(h || fromBody || "").trim();
  return key || null;
}