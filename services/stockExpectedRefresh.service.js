import PlantOutward from "../models/plantOutward.model.js";
import DispatchBatch from "../models/dispatchBatch.model.js";
import SowingEntry from "../models/sowingEntry.model.js";
import {
  lagwadExpectedFields,
  sowingExpectedFields,
  stockToday,
} from "../utility/stockExpected.js";

export const SKIP_STOCK_EXPECTED = "skipStockExpectedRefresh";

const qty = (value) => Math.max(0, Math.floor(Number(value) || 0));

function withSession(query, session) {
  return session ? query.session(session) : query;
}

async function readyDaysByBatch(batchIds, session) {
  const ids = [...new Set((batchIds || []).map((id) => String(id || "")).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await withSession(
    DispatchBatch.find({ _id: { $in: ids } }).select("secondaryPlantReadyDays"),
    session
  ).lean();
  return new Map(rows.map((row) => [String(row._id), Number(row.secondaryPlantReadyDays) || 0]));
}

function lagwadNeedsWrite(si, next) {
  return (
    qty(si?.expectedPlants) !== next.expectedPlants ||
    qty(si?.expectedMortality) !== next.expectedMortality ||
    Number(si?.mortalityPct) !== next.mortalityPct
  );
}

/** Rewrite stored expected plants and mortality on matching lagwad lines. */
export async function refreshPlantOutwardExpected(filter = {}, options = {}) {
  const session = options.session || null;
  const today = options.today || stockToday(options.asOfDate);
  const docs = await withSession(
    PlantOutward.find(filter).select("batchId secondaryInward"),
    session
  ).lean();
  const daysByBatch = await readyDaysByBatch(
    docs.map((doc) => doc.batchId),
    session
  );
  let lines = 0;
  let documents = 0;
  for (const po of docs) {
    const secondaryDays = daysByBatch.get(String(po.batchId)) || 0;
    const $set = {};
    (po.secondaryInward || []).forEach((si, index) => {
      if (!si) return;
      const next = lagwadExpectedFields(si, today, secondaryDays);
      if (!lagwadNeedsWrite(si, next)) return;
      $set[`secondaryInward.${index}.expectedPlants`] = next.expectedPlants;
      $set[`secondaryInward.${index}.expectedMortality`] = next.expectedMortality;
      $set[`secondaryInward.${index}.mortalityPct`] = next.mortalityPct;
      lines += 1;
    });
    if (!Object.keys($set).length) continue;
    await PlantOutward.updateOne(
      { _id: po._id },
      { $set },
      { session: session || undefined, [SKIP_STOCK_EXPECTED]: true }
    );
    documents += 1;
  }
  return { documents, lines };
}

/** Rewrite stored expected plants and mortality on matching sowing entries. */
export async function refreshSowingExpected(filter = {}, options = {}) {
  const session = options.session || null;
  const today = options.today || stockToday(options.asOfDate);
  const rows = await withSession(SowingEntry.find(filter), session).lean();
  let updated = 0;
  for (const row of rows) {
    const next = sowingExpectedFields(row, today);
    if (
      qty(row.expectedPlants) === next.expectedPlants &&
      qty(row.expectedMortality) === next.expectedMortality &&
      Number(row.mortalityPct) === next.mortalityPct
    ) {
      continue;
    }
    await SowingEntry.updateOne(
      { _id: row._id },
      {
        $set: {
          expectedPlants: next.expectedPlants,
          expectedMortality: next.expectedMortality,
          mortalityPct: next.mortalityPct,
        },
      },
      { session: session || undefined, [SKIP_STOCK_EXPECTED]: true }
    );
    updated += 1;
  }
  return { updated };
}

export async function refreshAllStockExpected(options = {}) {
  const lagwad = await refreshPlantOutwardExpected(
    { "secondaryInward.0": { $exists: true } },
    options
  );
  const sowing = await refreshSowingExpected({}, options);
  return { lagwad, sowing };
}

export function filtersFromBulkOps(ops) {
  const filters = [];
  for (const op of ops || []) {
    if (op?.insertOne?.document) {
      const doc = op.insertOne.document;
      if (doc._id) filters.push({ _id: doc._id });
      else if (doc.sourceBatchId) filters.push({ sourceBatchId: doc.sourceBatchId });
      continue;
    }
    const body = op?.updateOne || op?.updateMany || op?.replaceOne || op?.deleteOne;
    if (body?.filter) filters.push(body.filter);
  }
  return filters;
}
