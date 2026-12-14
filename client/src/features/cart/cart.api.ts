import { ApiError, request } from "../../shared/api/request";
import { cartResponseSchema } from "./cart.schemas";

const cartPath = "/api/storefront/cart";
const itemPath = (variantId: string, currency: string) =>
  `${cartPath}/items/${encodeURIComponent(variantId)}?${new URLSearchParams({ currency })}`;

/** Reads the authenticated customer's live currency-specific cart. */
export function readCart(currency: string, signal?: AbortSignal) {
  return request(`${cartPath}?${new URLSearchParams({ currency })}`, cartResponseSchema, { signal });
}

/**
 * Sets the absolute quantity: sending 2 replaces an existing quantity of 3 with 2.
 *
 * @remarks With `expectedVersion`, such as 7, the request sends `If-Match: "7"`. The server then saves the quantity
 * only if the cart is still at version 7, and otherwise returns 412 without changing anything.
 */
export function setCartQuantity(
  variantId: string,
  quantity: number,
  currency: string,
  token: string,
  options: { signal?: AbortSignal; expectedVersion?: number } = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-csrf-token": token };
  if (options.expectedVersion !== undefined) headers["If-Match"] = `"${options.expectedVersion}"`;

  return request(itemPath(variantId, currency), cartResponseSchema, {
    method: "PUT",
    signal: options.signal,
    headers,
    body: JSON.stringify({ quantity }),
  });
}

/** Removes an item idempotently; repeating the deletion does not remove a different item. */
export function removeCartItem(variantId: string, currency: string, token: string, signal?: AbortSignal) {
  return request(itemPath(variantId, currency), cartResponseSchema, {
    method: "DELETE",
    signal,
    headers: { "x-csrf-token": token },
  });
}

/** Says whether a write failed because the cart changed after it was read, such as in another tab. */
export function isCartVersionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 412 && error.code === "cart.version_conflict";
}
