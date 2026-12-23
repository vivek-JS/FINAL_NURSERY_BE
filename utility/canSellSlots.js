/**
 * FIFO can-book / can-sell across date windows.
 * Later surplus first covers an earlier short.
 * Then later shortages lock earlier surplus (walk from the end).
 * Same rules as ram-live/src/lib/canSell.ts canSellSlots.
 */

const whole = (n) => Math.max(0, Math.round(Number(n) || 0));

/**
 * @param {Array<{ key: string, from: string, to: string, lagwad?: number, dispatch?: number, overdueDispatch?: number, oldLagwad?: number }>} windows
 */
export function canSellSlots(windows) {
  const slots = (windows || []).map((w) => {
    const available = whole(w.lagwad);
    const stillToGive = whole(w.dispatch);
    const ownFree = available - stillToGive;
    return {
      key: w.key,
      from: w.from,
      to: w.to,
      available,
      stillToGive,
      overdue: whole(w.overdueDispatch),
      ownFree,
      short: Math.max(0, -ownFree),
      reservedForEarlier: 0,
      reservedForLater: 0,
      coveredByLater: 0,
      canSell: Math.max(0, ownFree),
      oldPlants: whole(w.oldLagwad),
    };
  });

  const earlierNeeds = [];
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    if (slot.ownFree < 0) {
      earlierNeeds.push({ index: i, left: slot.short });
      slot.canSell = 0;
      continue;
    }
    let left = slot.ownFree;
    while (left > 0 && earlierNeeds.length) {
      const need = earlierNeeds[0];
      const take = Math.min(left, need.left);
      slots[need.index].coveredByLater += take;
      slot.reservedForEarlier += take;
      need.left -= take;
      left -= take;
      if (need.left < 1) earlierNeeds.shift();
    }
    slot.canSell = left;
  }

  let carry = 0;
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const slot = slots[i];
    if (slot.ownFree < 0) {
      carry += Math.max(0, slot.short - slot.coveredByLater);
      slot.canSell = 0;
      slot.reservedForLater = 0;
      continue;
    }
    const remaining = slot.ownFree - slot.reservedForEarlier;
    const reserved = Math.min(remaining, carry);
    slot.reservedForLater = reserved;
    slot.canSell = remaining - reserved;
    carry -= reserved;
  }
  return slots;
}
