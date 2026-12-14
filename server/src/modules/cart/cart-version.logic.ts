/**
 * What a cart write's `If-Match` header asks for: no check, any version, or one exact version.
 *
 * @remarks `none` keeps the old behavior for clients that send no header. `*` means "whatever the cart is now", so it
 * never blocks a write. A tag such as `"7"` allows the write only when the cart is at version 7.
 */
export type CartPrecondition = { kind: "none" } | { kind: "any" } | { kind: "tag"; tag: string };

/**
 * Matches the only tag this API accepts: up to 10 digits inside double quotes, such as `"7"`.
 *
 * @remarks HTTP also allows lists, such as `"6", "7"`, and weak tags, such as `W/"7"`. Our client never sends them, so
 * they get 400 instead of being read. Ten digits is enough for the largest PostgreSQL `INTEGER`.
 */
const VERSION_ETAG = /^"[0-9]{1,10}"$/;

/** Formats a cart version as a strong ETag, such as 7 as `"7"`. */
export function formatCartETag(version: number): string {
  return `"${version}"`;
}

/** Reads an `If-Match` header, such as `"7"`, or returns null for a form this API does not accept, such as `7`. */
export function parseIfMatch(header: string | undefined): CartPrecondition | null {
  if (header === undefined) return { kind: "none" };

  const value = header.trim();
  if (value === "*") return { kind: "any" };

  return VERSION_ETAG.test(value) ? { kind: "tag", tag: value } : null;
}

/**
 * Says whether a write may go ahead, such as `If-Match: "7"` against a cart now at version 7.
 *
 * @remarks The tags are compared as text, as HTTP requires, so `"07"` does not match version 7.
 */
export function cartPreconditionHolds(precondition: CartPrecondition, currentVersion: number): boolean {
  return precondition.kind !== "tag" || precondition.tag === formatCartETag(currentVersion);
}
