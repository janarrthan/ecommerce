import { describe, expect, it } from "vitest";

import { cartPreconditionHolds, formatCartETag, parseIfMatch } from "../cart-version.logic.js";

describe("cart version preconditions", () => {
  it("formats a version as a strong ETag", () => {
    expect(formatCartETag(0)).toBe('"0"');
    expect(formatCartETag(7)).toBe('"7"');
  });

  it("skips the check when the header is missing or is *", () => {
    expect(parseIfMatch(undefined)).toEqual({ kind: "none" });
    expect(parseIfMatch("*")).toEqual({ kind: "any" });
    expect(parseIfMatch(" * ")).toEqual({ kind: "any" });
    expect(cartPreconditionHolds({ kind: "none" }, 7)).toBe(true);
    expect(cartPreconditionHolds({ kind: "any" }, 7)).toBe(true);
  });

  it("reads one quoted version", () => {
    expect(parseIfMatch('"7"')).toEqual({ kind: "tag", tag: '"7"' });
    expect(parseIfMatch('"0"')).toEqual({ kind: "tag", tag: '"0"' });
    expect(parseIfMatch(' "7" ')).toEqual({ kind: "tag", tag: '"7"' });
  });

  it("allows the write only when the tag is the current version", () => {
    expect(cartPreconditionHolds({ kind: "tag", tag: '"7"' }, 7)).toBe(true);
    expect(cartPreconditionHolds({ kind: "tag", tag: '"6"' }, 7)).toBe(false);

    // Tags are compared as text, so a leading zero never matches.
    expect(cartPreconditionHolds({ kind: "tag", tag: '"07"' }, 7)).toBe(false);
  });

  it.each([
    ["an empty header", ""],
    ["a version without quotes", "7"],
    ["an unclosed quote", '"7'],
    ["empty quotes", '""'],
    ["a tag that is not a number", '"abc"'],
    ["a negative number", '"-1"'],
    ["a space inside the tag", '"7 "'],
    ["more than 10 digits", '"12345678901"'],
    ["a weak tag", 'W/"7"'],
    ["a list of tags", '"6", "7"'],
    ["* mixed with a tag", '*, "7"'],
  ])("rejects %s", (_name, header) => {
    expect(parseIfMatch(header)).toBeNull();
  });
});
