/** Linked nursery ↔ Ram Agri load integration disabled (no DC block, no pending loads). */

export const LINKED_AGRI_DC_BLOCK_MESSAGE =
  "Agri Input pending load — delivery challan is blocked until loaded";

export function isLinkedAgriLoadSatisfied(_order) {
  return true;
}

export async function getPendingLinkedAgriLoads(_orderIds = [], _session = null) {
  return [];
}

export async function hasPendingLinkedAgriLoadForOrder(_orderId, _session = null) {
  return false;
}

export async function assertLinkedAgriLoadForDc(_orderId, _session = null) {
  return;
}