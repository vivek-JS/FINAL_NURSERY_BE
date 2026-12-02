import mongoose from "mongoose";

/** Runs `work(session)`. Falls back to a non-transaction call on a standalone Mongo. */
export async function withTxn(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (error) {
    const message = String(error?.message || "");
    const standalone =
      error?.code === 20 ||
      message.includes("Transaction numbers are only allowed") ||
      message.includes("replica set");
    if (!standalone) throw error;
    return work(null);
  } finally {
    await session.endSession();
  }
}

export function sessionOpts(session) {
  return session ? { session } : {};
}
