import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../shared/db/prisma.js";
import { HttpError } from "../../shared/errors/http-error.js";
import { resolveVariantPrice } from "../pricing/pricing.logic.js";
import { loadPricingContext } from "../pricing/pricing.service.js";
import { CART_ITEM_AVAILABILITIES, MAX_CART_DISTINCT_ITEMS } from "./cart.constants.js";
import { CART_ERROR_CODES } from "./cart.errors.js";
import { cartPreconditionHolds, type CartPrecondition } from "./cart-version.logic.js";
import { calculateCartLineTotal, calculateCartTotals, getCartItemAvailability } from "./cart.logic.js";
import { cartItemQuantityInputSchema } from "./cart.validation.js";

const cartImageSelect = {
  id: true,
  url: true,
  altText: true,
} satisfies Prisma.ProductImageSelect;

const cartSelect = {
  id: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  items: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      quantity: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          stock: true,
          isActive: true,
          prices: {
            orderBy: { currencyCode: "asc" },
            select: { currencyCode: true, amountMinor: true },
          },
          optionValues: {
            select: {
              value: {
                select: {
                  id: true,
                  value: true,
                  option: { select: { id: true, name: true, position: true } },
                },
              },
            },
          },
          imageLinks: {
            orderBy: [{ position: "asc" }, { imageId: "asc" }],
            select: {
              image: { select: cartImageSelect },
            },
          },
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              isActive: true,
              images: {
                orderBy: [{ position: "asc" }, { id: "asc" }],
                select: cartImageSelect,
              },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.CartSelect;

type CartTransaction = Prisma.TransactionClient;

async function requireCartUser(tx: CartTransaction, userId: string) {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });

  if (!user) {
    throw new HttpError(401, "The authenticated user no longer exists. Sign in again.");
  }
}

function getPrismaErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** A write with no `If-Match` header skips the version check, so older clients keep working. */
const NO_PRECONDITION: CartPrecondition = { kind: "none" };

/**
 * Stops a write that was based on an older cart, such as `If-Match: "6"` when the cart is now at version 7.
 *
 * @remarks This runs inside the write's Serializable transaction. If two writes both pass with version 6, PostgreSQL
 * rejects one of them, the retry reads version 7, and that write then fails here with 412.
 */
function requireCartVersion(precondition: CartPrecondition, currentVersion: number) {
  if (!cartPreconditionHolds(precondition, currentVersion)) {
    throw new HttpError(
      412,
      "Your cart changed since it was last loaded. Reload it and try again.",
      undefined,
      CART_ERROR_CODES.VERSION_CONFLICT,
    );
  }
}

async function executeSerializableCartWrite<T>(operation: (tx: CartTransaction) => Promise<T>) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: "Serializable", timeout: 15000 });
    } catch (error) {
      const code = getPrismaErrorCode(error);
      const isRetryableConflict = code === "P2002" || code === "P2003" || code === "P2025" || code === "P2034";
      if (isRetryableConflict && attempt < 2) {
        continue;
      }
      if (isRetryableConflict) {
        throw new HttpError(409, "The cart changed concurrently. Reload it and try again.");
      }

      throw error;
    }
  }

  throw new HttpError(409, "Unable to update the cart. Try again.");
}

async function buildCartResponse(tx: CartTransaction, userId: string, requestedCurrency?: string) {
  const pricingContext = await loadPricingContext(tx, requestedCurrency);

  const cart = await tx.cart.findUnique({
    where: { userId },
    select: cartSelect,
  });

  const items =
    cart?.items.map((item) => {
      const unitPrice = resolveVariantPrice(item.variant.prices, pricingContext);
      const availability = getCartItemAvailability({
        productIsActive: item.variant.product.isActive,
        variantIsActive: item.variant.isActive,
        stock: item.variant.stock,
        quantity: item.quantity,
      });
      const linkedImage = item.variant.imageLinks[0];
      const fallbackImage = item.variant.product.images[0];
      const image = linkedImage ? { ...linkedImage.image } : fallbackImage ? { ...fallbackImage } : null;
      const options = item.variant.optionValues
        .map(({ value }) => ({
          optionId: value.option.id,
          optionName: value.option.name,
          optionPosition: value.option.position,
          valueId: value.id,
          value: value.value,
        }))
        .sort(
          (left, right) => left.optionPosition - right.optionPosition || left.optionId.localeCompare(right.optionId),
        );

      return {
        id: item.id,
        quantity: item.quantity,
        availability,
        availableQuantity: item.variant.stock,
        unitPrice,
        lineTotalAmountMinor: calculateCartLineTotal(item.quantity, unitPrice.amountMinor),
        variant: {
          id: item.variant.id,
          name: item.variant.name,
          sku: item.variant.sku,
          options,
          image,
          product: {
            id: item.variant.product.id,
            name: item.variant.product.name,
            slug: item.variant.product.slug,
          },
        },
      };
    }) ?? [];

  const totals = calculateCartTotals(
    items.map((item) => ({ quantity: item.quantity, unitAmountMinor: item.unitPrice.amountMinor })),
  );

  return {
    id: cart?.id ?? null,
    // A customer without a cart row is at version 0, so `If-Match: "0"` can safely create the first item.
    version: cart?.version ?? 0,
    currency: pricingContext.requestedCurrency.code,
    minorUnitDigits: pricingContext.requestedCurrency.minorUnitDigits,
    ...totals,
    isCheckoutReady:
      items.length > 0 && items.every(({ availability }) => availability === CART_ITEM_AVAILABILITIES.AVAILABLE),
    items,
    createdAt: cart?.createdAt ?? null,
    updatedAt: cart?.updatedAt ?? null,
  };
}

export async function getCart(userId: string, requestedCurrency?: string) {
  return prisma.$transaction(
    async (tx) => {
      await requireCartUser(tx, userId);
      return buildCartResponse(tx, userId, requestedCurrency);
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function setCartItemQuantity(
  userId: string,
  variantId: string,
  rawInput: unknown,
  requestedCurrency?: string,
  precondition: CartPrecondition = NO_PRECONDITION,
) {
  const input = cartItemQuantityInputSchema.parse(rawInput);

  return executeSerializableCartWrite(async (tx) => {
    await requireCartUser(tx, userId);

    const variant = await tx.productVariant.findUnique({
      where: { id: variantId },
      select: {
        stock: true,
        isActive: true,
        product: { select: { isActive: true } },
      },
    });

    if (!variant) {
      throw new HttpError(404, "Variant not found.");
    }

    let cart = await tx.cart.findUnique({ where: { userId }, select: { id: true, version: true } });

    // Checked before stock: a quantity worked out from an old cart, such as "saved + 2", means nothing to judge.
    requireCartVersion(precondition, cart?.version ?? 0);

    if (!variant.product.isActive || !variant.isActive) {
      throw new HttpError(409, "This variant is not available for purchase.");
    }

    if (input.quantity > variant.stock) {
      throw new HttpError(409, "The requested quantity exceeds available stock.", {
        availableQuantity: variant.stock,
      });
    }

    cart ??= await tx.cart.create({ data: { userId }, select: { id: true, version: true } });

    const existingItem = await tx.cartItem.findUnique({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
      select: { id: true, quantity: true },
    });

    if (!existingItem) {
      const itemCount = await tx.cartItem.count({ where: { cartId: cart.id } });

      if (itemCount >= MAX_CART_DISTINCT_ITEMS) {
        throw new HttpError(409, `A cart cannot contain more than ${MAX_CART_DISTINCT_ITEMS} distinct items.`);
      }

      await tx.cartItem.create({
        data: { cartId: cart.id, variantId, quantity: input.quantity },
      });

      await tx.cart.update({ where: { id: cart.id }, data: { version: { increment: 1 } } });
    } else if (existingItem.quantity !== input.quantity) {
      await tx.cartItem.update({
        where: { id: existingItem.id },
        data: { quantity: input.quantity },
      });
      await tx.cart.update({ where: { id: cart.id }, data: { version: { increment: 1 } } });
    }

    // Sending 3 when the cart already holds 3 runs neither branch, so the version stays the same.

    return {
      cart: await buildCartResponse(tx, userId, requestedCurrency),
      created: !existingItem,
    };
  });
}

export async function removeCartItem(
  userId: string,
  variantId: string,
  requestedCurrency?: string,
  precondition: CartPrecondition = NO_PRECONDITION,
) {
  return executeSerializableCartWrite(async (tx) => {
    await requireCartUser(tx, userId);

    const cart = await tx.cart.findUnique({ where: { userId }, select: { id: true, version: true } });
    requireCartVersion(precondition, cart?.version ?? 0);

    if (cart) {
      const deleted = await tx.cartItem.deleteMany({ where: { cartId: cart.id, variantId } });

      // Removing an item that is already gone changes nothing, so the version stays the same.
      if (deleted.count > 0) {
        await tx.cart.update({ where: { id: cart.id }, data: { version: { increment: 1 } } });
      }
    }

    return buildCartResponse(tx, userId, requestedCurrency);
  });
}
