import moment from "moment";
import { splitLagwadQtyForSlot } from "./lagwadSlotPlantsSplit.js";
import { isWasteStock } from "./wasteStock.js";
import { IST_OFFSET } from "./istSlotDate.js";

/** Lagwad expected plants are remaining minus this mortality. */
export const LAGWAD_EXPECTED_MORTALITY_PCT = 10;

const qty = (value) => Math.max(0, Math.floor(Number(value) || 0));

/** India calendar day used for ready-date checks. */
export function stockToday(asOf = new Date()) {
  return moment(asOf).utcOffset(IST_OFFSET).startOf("day");
}

function dayStart(value) {
  if (!value) return null;
  const text = String(value).trim();
  const dmy = text.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  const parsed = dmy
    ? moment(`${dmy[3]}-${dmy[2]}-${dmy[1]}`, "YYYY-MM-DD", true).utcOffset(IST_OFFSET, true)
    : moment(value).utcOffset(IST_OFFSET);
  return parsed.isValid() ? parsed.startOf("day") : null;
}

/**
 * Lagwad is ready on the bypass day, the stored ready date,
 * or inward date plus ready days. dateOfDispatch is not the ready day.
 */
export function lagwadLineReady(si, today = stockToday(), secondaryDays = 0) {
  if (si?.readinessBypassAt && moment(si.readinessBypassAt).isValid()) return true;
  let readyDate = dayStart(si?.expectedReadyDate);
  if (!readyDate && si?.secondaryInwardDate) {
    const days = Number(si?.readyDays) || Number(secondaryDays) || 0;
    const inward = dayStart(si.secondaryInwardDate);
    if (inward && days > 0) readyDate = inward.clone().add(days, "days");
  }
  if (!readyDate) return false;
  return readyDate.isSameOrBefore(moment(today).utcOffset(IST_OFFSET).startOf("day"), "day");
}

function lagwadRemaining(si) {
  if (!si || si.oldStock) return 0;
  const total = qty(si.totalQuantity);
  if (si.availableQuantity != null) {
    return Math.min(total || qty(si.availableQuantity), qty(si.availableQuantity));
  }
  return si.transferStatus === "fully_transferred" ? 0 : total;
}

/** Counted lagwad stock stores mortality 0 so expected stays equal to remaining. */
export function lagwadMortalityPct(si) {
  if (si?.mortalityPct == null || si.mortalityPct === "") return LAGWAD_EXPECTED_MORTALITY_PCT;
  return Number(si.mortalityPct) === 0 ? 0 : LAGWAD_EXPECTED_MORTALITY_PCT;
}

/**
 * Lagwad line expected stock.
 * Not ready: expected is 90% sellable; mortality is the 10% reserve.
 * Ready: expected is 0 (like sow); sellable is current + mortality reserve on the line.
 * Counted stock with mortality 0 keeps expected equal to remaining, including when ready.
 */
export function lagwadExpectedFields(si, today = stockToday(), secondaryDays = 0) {
  const mortalityPct = lagwadMortalityPct(si);
  if (!si || si.oldStock || isWasteStock(si)) {
    return { expectedPlants: 0, expectedMortality: 0, mortalityPct };
  }
  const remaining = lagwadRemaining(si);
  if (remaining < 1) return { expectedPlants: 0, expectedMortality: 0, mortalityPct };
  if (mortalityPct === 0) {
    return { expectedPlants: remaining, expectedMortality: 0, mortalityPct: 0 };
  }
  const split = splitLagwadQtyForSlot(remaining, mortalityPct);
  const ready = lagwadLineReady(si, today, secondaryDays);
  return {
    expectedPlants: ready ? 0 : split.actualPlants,
    expectedMortality: split.expectedMortality,
    mortalityPct,
  };
}

export function applyLagwadExpected(si, today = stockToday(), secondaryDays = 0) {
  if (!si) return si;
  const next = lagwadExpectedFields(si, today, secondaryDays);
  si.expectedPlants = next.expectedPlants;
  si.expectedMortality = next.expectedMortality;
  si.mortalityPct = next.mortalityPct;
  return si;
}

function sowingMortalityPlants(entry) {
  if (!entry || entry.noMortalityReserve) return 0;
  const stamped = qty(entry.bufferPlants);
  if (stamped > 0) return stamped;
  const pct = Number(entry.sowingBufferPct) || 0;
  if (pct <= 0) return 0;
  return Math.round((qty(entry.plantsSowed) * pct) / 100);
}

/**
 * Sowing remaining is already sellable, after CMS mortality.
 * Expected is that remaining until the ready date. After that it is 0.
 */
export function sowingExpectedFields(entry, today = stockToday()) {
  const mortalityPct = entry?.noMortalityReserve ? 0 : Number(entry?.sowingBufferPct) || 0;
  const expectedMortality = sowingMortalityPlants(entry);
  if (!entry || entry.isIrrelevant) {
    return { expectedPlants: 0, expectedMortality: 0, mortalityPct };
  }
  const readyDate = dayStart(entry.plantReadyDate);
  const ready = readyDate
    ? readyDate.isSameOrBefore(moment(today).utcOffset(IST_OFFSET).startOf("day"), "day")
    : false;
  return {
    expectedPlants: ready ? 0 : qty(entry.remainingPlants),
    expectedMortality,
    mortalityPct,
  };
}

export function applySowingExpected(entry, today = stockToday()) {
  if (!entry) return entry;
  const next = sowingExpectedFields(entry, today);
  entry.expectedPlants = next.expectedPlants;
  entry.expectedMortality = next.expectedMortality;
  entry.mortalityPct = next.mortalityPct;
  return entry;
}

/** True when an update only rewrites the stored expected fields. */
export function updateTouchesOnlyExpected(update) {
  if (!update || typeof update !== "object") return false;
  const keys = [];
  for (const [key, value] of Object.entries(update)) {
    if (key.startsWith("$") && value && typeof value === "object") {
      keys.push(...Object.keys(value));
    } else if (!key.startsWith("$")) {
      keys.push(key);
    }
  }
  if (!keys.length) return false;
  return keys.every((key) =>
    /(?:^|\.)(expectedPlants|expectedMortality|mortalityPct)$/.test(key)
  );
}
