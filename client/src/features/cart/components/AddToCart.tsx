import { RequestError } from "../../../shared/ui/RequestError";
import { useCart } from "../cart.queries";
import type { Cart, CartAccess } from "../cart.schemas";
import { AddToCartForm } from "./AddToCartForm";

/** Returns how many units of this variant the cart already holds, such as 2, or 0 when it is not in the cart. */
function savedQuantityOf(cart: Cart, variantId: string): number {
  return cart.items.find((item) => item.variant.id === variantId)?.quantity ?? 0;
}

/** Reads the cart before offering "Add to cart" on a product page, so the add knows what it adds to. */
export function AddToCart({
  access,
  currency,
  variantId,
  stock,
  disabled,
}: {
  access: CartAccess;
  currency: string;
  variantId: string;
  stock: number;
  disabled: boolean;
}) {
  const query = useCart(access, currency);

  if (query.isPending) return <p role="status">Loading your cart…</p>;
  if (query.isError) return <RequestError error={query.error} retry={() => void query.refetch()} />;

  const { cart } = query.data;
  const saved = savedQuantityOf(cart, variantId);
  return (
    <section aria-label="Add to cart">
      <p>Currently in your cart: {saved}.</p>
      {/* Keyed by variant only: a new saved quantity updates this form instead of replacing it, so focus stays. */}
      <AddToCartForm
        key={variantId}
        access={access}
        currency={currency}
        variantId={variantId}
        stock={stock}
        savedQuantity={saved}
        cartVersion={cart.version}
        disabled={disabled || query.isFetching}
      />
    </section>
  );
}
