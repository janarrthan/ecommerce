import { useId, useRef, useState, type ChangeEvent, type SubmitEvent } from "react";
import { errorMessage } from "../../../shared/api/request";
import { isCartVersionConflict } from "../cart.api";
import { useCartChange } from "../cart.queries";
import type { CartAccess } from "../cart.schemas";

/**
 * Reads the typed quantity as a whole number from 1 to `maxQuantityToAdd`, or returns null when it is not one.
 *
 * For example, when 3 more fit, "2" returns 2, while "0", "1.5", "4", and an empty field return null. The server
 * checks the stock again, because another customer may have bought the last units since this page loaded.
 */
function parseQuantity(quantityInput: string, stock: number): number | null {
  const quantity = Number(quantityInput);
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= stock ? quantity : null;
}

/** Says how many more fit, such as "You can add up to 10 more.", or that the cart already holds all the stock. */
function describeAvailability(maxQuantityToAdd: number, stock: number): string {
  return maxQuantityToAdd === 0
    ? `Your cart already holds all ${stock} in stock.`
    : `You can add up to ${maxQuantityToAdd} more.`;
}

/**
 * Explains a 412 using the cart as it is now, such as "It now has 5 of this item. Add 2 more?".
 *
 * The customer decides again with the new numbers. Sending the old add again would repeat the overwrite this check
 * exists to stop.
 */
function describeConflict(savedQuantity: number, submittedQuantity: number, maxQuantityToAdd: number): string {
  const changed = `Your cart changed since this page loaded. It now has ${savedQuantity} of this item.`;
  if (maxQuantityToAdd === 0) return `${changed} That is all the stock.`;
  if (submittedQuantity > maxQuantityToAdd) return `${changed} You can add up to ${maxQuantityToAdd} more.`;
  return `${changed} Add ${submittedQuantity} more?`;
}

/** Picks the failure line, if any. While the cart reloads after a 412, the question would still quote old numbers. */
function describeFailure(
  error: unknown,
  isBusy: boolean,
  savedQuantity: number,
  submittedQuantity: number,
  maxQuantityToAdd: number,
): string {
  if (isCartVersionConflict(error)) {
    return isBusy
      ? "Your cart changed since this page loaded. Loading it again…"
      : describeConflict(savedQuantity, submittedQuantity, maxQuantityToAdd);
  }
  return error ? `${errorMessage(error)} Check the quantity in your cart before adding again.` : "";
}

/**
 * Adds a quantity to what the cart already holds, and asks again if the cart changed somewhere else first.
 *
 * `savedQuantity` and `cartVersion` must come from the same cart response. The form sends `savedQuantity` plus the
 * quantity to add together with that version, so the server can tell whether the sum is still right.
 */
export function AddToCartForm({
  access,
  currency,
  variantId,
  stock,
  savedQuantity,
  cartVersion,
  disabled = false,
}: {
  access: CartAccess;
  currency: string;
  variantId: string;
  stock: number;
  /** The quantity the server currently has saved, or 0 when this variant is not in the cart. */
  savedQuantity: number;
  cartVersion: number;
  disabled?: boolean;
}) {
  const inputId = useId();
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [quantityInput, setQuantityInput] = useState("1");
  const [validationError, setValidationError] = useState("");

  // The quantity being added or last added, such as 2. The success and conflict messages need it after the request.
  const [submittedQuantity, setSubmittedQuantity] = useState(0);

  const { mutation, pending } = useCartChange(access, currency, () => setQuantityInput("1"));

  const maxQuantityToAdd = Math.max(stock - savedQuantity, 0);
  const isBusy = disabled || pending;
  const isAddDisabled = isBusy || maxQuantityToAdd === 0;

  // Offered only once the reloaded cart has arrived and the same quantity still fits.
  const canConfirmAdd = isCartVersionConflict(mutation.error) && !isBusy && submittedQuantity <= maxQuantityToAdd;

  const statusMessage = pending
    ? "Adding to cart…"
    : mutation.isSuccess
      ? `Added ${submittedQuantity} to your cart.`
      : "";

  const failureMessage = describeFailure(mutation.error, isBusy, savedQuantity, submittedQuantity, maxQuantityToAdd);

  function addToCart(quantity: number) {
    setSubmittedQuantity(quantity);
    mutation.mutate({ kind: "set", variantId, quantity: savedQuantity + quantity, expectedVersion: cartVersion });
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isAddDisabled) return;

    const quantityToAdd = parseQuantity(quantityInput, maxQuantityToAdd);
    if (quantityToAdd === null) {
      setValidationError(`Enter a whole quantity from 1 to ${maxQuantityToAdd}.`);
      return;
    }

    setValidationError("");
    addToCart(quantityToAdd);
  }

  function handleConfirmAdd() {
    if (!canConfirmAdd) return;

    // The confirm button disappears once the add starts. Move focus first, so it does not fall back to the page.
    addButtonRef.current?.focus();
    addToCart(submittedQuantity);
  }

  function handleQuantityChange(event: ChangeEvent<HTMLInputElement>) {
    setQuantityInput(event.target.value);

    // A new quantity makes the previous success, failure, or question out of date.
    setValidationError("");
    mutation.reset();
  }

  return (
    <form onSubmit={handleSubmit}>
      <label htmlFor={inputId}>Quantity to add</label>
      {/* readOnly, unlike disabled, keeps keyboard focus in the field while a save or refresh is running. */}
      <input
        id={inputId}
        type="number"
        min="1"
        max={maxQuantityToAdd || 1}
        step="1"
        value={quantityInput}
        readOnly={isBusy}
        disabled={maxQuantityToAdd === 0}
        aria-describedby={`${inputId}-help`}
        aria-invalid={Boolean(validationError)}
        onChange={handleQuantityChange}
      />
      <p id={`${inputId}-help`}>{describeAvailability(maxQuantityToAdd, stock)}</p>
      {/* aria-disabled keeps the button focusable while a save runs. The handlers check the same condition. */}
      <button ref={addButtonRef} type="submit" aria-disabled={isAddDisabled}>
        Add to cart
      </button>
      {validationError && <p role="alert">{validationError}</p>}
      <div role="status">{statusMessage}</div>
      {failureMessage && <p role="alert">{failureMessage}</p>}
      {canConfirmAdd && (
        <button type="button" onClick={handleConfirmAdd}>
          Add {submittedQuantity} more
        </button>
      )}
    </form>
  );
}
