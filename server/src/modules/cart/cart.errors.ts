import type { ApplicationErrorCode } from "../../shared/errors/error-codes.js";

/** Stable codes for cart failures that a client handles in its own way, such as asking the customer to confirm. */
export const CART_ERROR_CODES = {
  VERSION_CONFLICT: "cart.version_conflict",
  INVALID_PRECONDITION: "cart.precondition_invalid",
} as const satisfies Record<string, ApplicationErrorCode>;
