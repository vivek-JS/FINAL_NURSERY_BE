import fs from "fs/promises";
import path from "path";
import Dispatch from "../models/dispatch.model.js";
import { UPLOADS_ROOT } from "../utils/localStorageUtils.js";

const FOLDER = "vehicle-load";
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function cutoffDate() {
  return new Date(Date.now() - MAX_AGE_MS);
}

/** Only files stored under uploads/vehicle-load. */
function fileFromUrl(url) {
  const match = String(url || "").match(/\/uploads\/(vehicle-load\/[^?#]+)$/);
  if (!match) return null;
  let rel = match[1];
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (rel.includes("..")) return null;
  const root = path.resolve(UPLOADS_ROOT, FOLDER);
  const abs = path.resolve(UPLOADS_ROOT, rel);
  if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) return null;
  return abs;
}

async function unlinkQuiet(abs) {
  try {
    await fs.unlink(abs);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * Delete shed delivery photos older than 3 days: the file and the photo row.
 * The load note on the vehicle stays.
 */
export async function purgeDeliveryPhotos() {
  const cutoff = cutoffDate();
  const docs = await Dispatch.find({
    "shedLoadPhotoLog.photos.uploadedAt": { $lt: cutoff },
  })
    .select("shedLoadPhotoLog.photos")
    .lean();

  const targets = new Set();
  for (const doc of docs) {
    for (const entry of doc.shedLoadPhotoLog || []) {
      for (const photo of entry.photos || []) {
        const at = photo?.uploadedAt ? new Date(photo.uploadedAt) : null;
        if (!at || at >= cutoff) continue;
        const abs = fileFromUrl(photo.url);
        if (abs) targets.add(abs);
      }
    }
  }

  let files = 0;
  for (const abs of targets) {
    if (await unlinkQuiet(abs)) files += 1;
  }

  const pulled = await Dispatch.updateMany(
    { "shedLoadPhotoLog.photos.uploadedAt": { $lt: cutoff } },
    { $pull: { "shedLoadPhotoLog.$[].photos": { uploadedAt: { $lt: cutoff } } } }
  );

  const dir = path.resolve(UPLOADS_ROOT, FOLDER);
  let orphans = 0;
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  for (const name of names) {
    const abs = path.resolve(dir, name);
    if (!abs.startsWith(`${dir}${path.sep}`)) continue;
    const stat = await fs.stat(abs);
    if (!stat.isFile() || stat.mtime >= cutoff) continue;
    if (await unlinkQuiet(abs)) orphans += 1;
  }

  return {
    files,
    orphans,
    records: pulled.modifiedCount || 0,
    cutoff: cutoff.toISOString(),
  };
}
