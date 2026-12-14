import { Router, type Request, type Response } from "express";

import { HttpError } from "../../shared/errors/http-error.js";
import { asyncHandler } from "../../shared/http/async-handler.js";
import { getAuthenticatedUserId, requireAuthenticated } from "../../shared/middleware/authenticated.js";
import { requireCsrfToken } from "../../shared/middleware/csrf.js";
import { CART_ERROR_CODES } from "./cart.errors.js";
import { getCart, removeCartItem, setCartItemQuantity } from "./cart.service.js";
import { cartItemParamsSchema, cartQuerySchema } from "./cart.validation.js";
import { formatCartETag, parseIfMatch, type CartPrecondition } from "./cart-version.logic.js";

export const cartRouter = Router();

cartRouter.use(requireAuthenticated);

/** Reads the write's `If-Match` header, such as `"7"`, and rejects any form this API does not accept with 400. */
function readPrecondition(req: Request): CartPrecondition {
  const precondition = parseIfMatch(req.get("If-Match"));

  if (!precondition) {
    throw new HttpError(
      400,
      'The If-Match header must be * or one quoted cart version, such as "7".',
      undefined,
      CART_ERROR_CODES.INVALID_PRECONDITION,
    );
  }

  return precondition;
}

/**
 * Sends a cart with its version as the `ETag` header, such as `ETag: "7"`.
 *
 * @remarks `no-store` keeps one customer's cart out of the browser cache and any shared proxy. It also means the
 * browser never asks "has version 7 changed?" by itself.
 */
function sendCart(res: Response, status: number, cart: { version: number }) {
  res.set({ ETag: formatCartETag(cart.version), "Cache-Control": "no-store" });
  res.status(status).json({ cart });
}

cartRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { currency } = cartQuerySchema.parse(req.query);
    const cart = await getCart(getAuthenticatedUserId(req), currency);

    // The version counts item changes, not price changes. Express would answer a matching If-None-Match with 304,
    // and the client would keep showing old prices, so the cart is always sent in full.
    delete req.headers["if-none-match"];
    sendCart(res, 200, cart);
  }),
);

cartRouter.put(
  "/items/:variantId",
  requireCsrfToken,
  asyncHandler(async (req, res) => {
    const { variantId } = cartItemParamsSchema.parse(req.params);
    const { currency } = cartQuerySchema.parse(req.query);
    const precondition = readPrecondition(req);
    const result = await setCartItemQuantity(getAuthenticatedUserId(req), variantId, req.body, currency, precondition);

    sendCart(res, result.created ? 201 : 200, result.cart);
  }),
);

cartRouter.delete(
  "/items/:variantId",
  requireCsrfToken,
  asyncHandler(async (req, res) => {
    const { variantId } = cartItemParamsSchema.parse(req.params);
    const { currency } = cartQuerySchema.parse(req.query);
    const precondition = readPrecondition(req);
    const cart = await removeCartItem(getAuthenticatedUserId(req), variantId, currency, precondition);

    sendCart(res, 200, cart);
  }),
);
