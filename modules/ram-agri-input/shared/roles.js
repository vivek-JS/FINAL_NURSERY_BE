function rolesUpper(user) {
  return [user?.role, user?.jobTitle]
    .filter(Boolean)
    .map((r) => String(r).trim().toUpperCase());
}

function hasAnyRole(user, roles) {
  const allow = new Set(roles.map((r) => String(r).toUpperCase()));
  return rolesUpper(user).some((r) => allow.has(r));
}

/** @param {object} user */
export function isSuperAdmin(user) {
  return hasAnyRole(user, ["SUPER_ADMIN", "SUPERADMIN"]);
}

/** @param {object} user */
export function isRamAgriStaff(user) {
  return hasAnyRole(user, [
    "SUPER_ADMIN",
    "SUPERADMIN",
    "ADMIN",
    "ACCOUNTANT",
    "SALES",
    "OFFICE_ADMIN",
    "OFFICEADMIN",
    "RAM_AGRI_MASTER",
    "RAM_AGRI_INPUT_ADMIN",
    "RAM_AGRI_SALES_MANAGER",
    "RAM_AGRI_SALES_OFFICE_MANAGER",
  ]);
}

/** @param {object} user */
export function canApproveRamAgriParty(user) {
  return hasAnyRole(user, ["SUPER_ADMIN", "SUPERADMIN", "ADMIN", "RAM_AGRI_MASTER", "RAM_AGRI_INPUT_ADMIN"]);
}

/** @param {object} user */
export function canApproveRamAgriOrder(user) {
  return hasAnyRole(user, ["SUPER_ADMIN", "SUPERADMIN", "ADMIN", "SALES", "OFFICE_ADMIN", "OFFICEADMIN"]);
}

/** O14 opening balance — accounts only */
export function canPostOpeningBalance(user) {
  return hasAnyRole(user, ["SUPER_ADMIN", "SUPERADMIN", "ADMIN", "ACCOUNTANT"]);
}