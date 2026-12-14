import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/request";
import { cartFixture } from "../../../test/fixtures";
import { isCartVersionConflict, setCartQuantity } from "../cart.api";
import { cartResponseSchema } from "../cart.schemas";

afterEach(() => vi.unstubAllGlobals());

/** Replaces fetch with one that answers every request with this cart, and returns the mock to inspect the calls. */
function stubCartResponse(version: number) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(cartFixture(1, "large-blue", version)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("cart contracts", () => {
  it("keeps the version in the parsed cart and rejects a cart without one", () => {
    const response = cartFixture(1, "large-blue", 7);
    expect(cartResponseSchema.parse(response).cart.version).toBe(7);

    const withoutVersion: Record<string, unknown> = { ...response.cart };
    delete withoutVersion.version;
    expect(cartResponseSchema.safeParse({ cart: withoutVersion }).success).toBe(false);
    expect(cartResponseSchema.safeParse({ cart: { ...response.cart, version: -1 } }).success).toBe(false);
  });

  it("sends the expected version as a quoted If-Match header", async () => {
    const fetch = stubCartResponse(8);
    await setCartQuantity("large-blue", 5, "USD", "test-token", { expectedVersion: 7 });

    const headers = new Headers(fetch.mock.calls[0][1]?.headers);
    expect(headers.get("If-Match")).toBe('"7"');
    expect(headers.get("x-csrf-token")).toBe("test-token");
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ quantity: 5 });
  });

  it("sends version 0 too, and no If-Match header when no version is given", async () => {
    const fetch = stubCartResponse(1);
    await setCartQuantity("large-blue", 1, "USD", "test-token", { expectedVersion: 0 });
    await setCartQuantity("large-blue", 1, "USD", "test-token");

    expect(new Headers(fetch.mock.calls[0][1]?.headers).get("If-Match")).toBe('"0"');
    expect(new Headers(fetch.mock.calls[1][1]?.headers).has("If-Match")).toBe(false);
  });

  it("recognizes only the version-conflict 412 as a version conflict", () => {
    expect(isCartVersionConflict(new ApiError(412, "Your cart changed.", "cart.version_conflict"))).toBe(true);
    expect(isCartVersionConflict(new ApiError(412, "Precondition failed."))).toBe(false);
    expect(isCartVersionConflict(new ApiError(409, "Not enough stock."))).toBe(false);
    expect(isCartVersionConflict(new Error("Network failure."))).toBe(false);
    expect(isCartVersionConflict(null)).toBe(false);
  });
});
