export class RamAgriError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status=400]
   */
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

import { apiErrorFamily } from "./apiCodes.js";

export function toApiError(err) {
  if (err instanceof RamAgriError) {
    return {
      success: false,
      message: err.message,
      code: apiErrorFamily(err.code),
      field: err.code,
    };
  }
  return { success: false, message: err?.message || "Internal error", code: "VALIDATION" };
}