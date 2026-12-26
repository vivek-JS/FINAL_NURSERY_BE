/** @param {object} user */
export function isSuperAdmin(user) {
  return String(user?.role || "").toUpperCase() === "SUPER_ADMIN";
}

/** @param {object} user */
export function isRamAgriStaff(user) {
  const r = String(user?.role || "").toUpperCase();
  return ["SUPER_ADMIN", "ADMIN", "ACCOUNTANT", "SALES", "OFFICE_ADMIN"].includes(r);
}

/** @param {object} user */
export function canApproveRamAgriParty(user) {
  const r = String(user?.role || "").toUpperCase();
  return ["SUPER_ADMIN", "ADMIN"].includes(r);
}

/** @param {object} user */
export function canApproveRamAgriOrder(user) {
  const r = String(user?.role || "").toUpperCase();
  return ["SUPER_ADMIN", "ADMIN", "SALES", "OFFICE_ADMIN"].includes(r);
}

/** O14 opening balance — accounts only */
export function canPostOpeningBalance(user) {
  const r = String(user?.role || "").toUpperCase();
  return ["SUPER_ADMIN", "ADMIN", "ACCOUNTANT"].includes(r);
}