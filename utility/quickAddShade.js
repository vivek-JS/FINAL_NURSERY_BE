/** Office dispatch placeholder: shade is assigned later at secondary shed load. */
export const AT_SHED_LOAD_SHADE = "AT_SHED_LOAD";
export const AT_SHED_LOAD_SHADE_NAME = "Assigned at secondary shed";

/** 24-hex Mongo id. Do not use mongoose.isValidObjectId — 12-char strings like AT_SHED_LOAD pass that check. */
export function isRealMongoObjectId(value) {
  return /^[a-fA-F0-9]{24}$/.test(String(value || "").trim());
}

/**
 * Quick add may omit shade, or send the office placeholder AT_SHED_LOAD.
 * A real 24-hex id is looked up; anything else is treated as "assign at shed load".
 */
export function resolveQuickAddShadeInput(shadeIdRaw) {
  const shadeId = String(shadeIdRaw || "").trim();
  if (isRealMongoObjectId(shadeId)) {
    return { kind: "lookup", shadeId };
  }
  return {
    kind: "placeholder",
    shadeId: AT_SHED_LOAD_SHADE,
    shadeName: AT_SHED_LOAD_SHADE_NAME,
  };
}
