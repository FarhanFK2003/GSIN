import { describe, expect, it } from "vitest";
import { safeNextPath, signInPathFor } from "./redirect";

describe("safeNextPath", () => {
  it.each([
    ["/graph", "/graph"],
    ["/reports/123?tab=evidence", "/reports/123?tab=evidence"],
    ["/dashboard#recent", "/dashboard#recent"],
    ["/reports/../graph", "/graph"],
  ])("accepts same-origin path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    ["absolute URL", "https://evil.example/phish"],
    ["protocol-relative URL", "//evil.example"],
    ["backslash trick", "/\\evil.example"],
    ["encoded-less backslash path", "\\\\evil.example"],
    ["javascript: scheme", "javascript:alert(1)"],
    ["relative path", "graph"],
    ["control character", "/graph\nSet-Cookie: x=1"],
    ["tab character", "/\t/evil.example"],
    ["empty string", ""],
    ["auth page (loop)", "/auth/sign-in"],
    ["auth root", "/auth"],
    ["auth path via traversal", "/graph/../auth/sign-up"],
    ["overlong value", `/${"a".repeat(3000)}`],
  ])("rejects %s", (_label, input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it("does not treat /authors as an auth page", () => {
    expect(safeNextPath("/authors")).toBe("/authors");
  });

  it("uses the first value of a repeated parameter and supports a custom fallback", () => {
    expect(safeNextPath(["/graph", "https://evil.example"])).toBe("/graph");
    expect(safeNextPath(undefined, "/dashboard")).toBe("/dashboard");
    expect(safeNextPath(null)).toBe("/");
  });
});

describe("signInPathFor", () => {
  it("preserves a safe destination as an encoded next parameter", () => {
    expect(signInPathFor("/reports/1?tab=a&b=c")).toBe(
      "/auth/sign-in?next=%2Freports%2F1%3Ftab%3Da%26b%3Dc",
    );
  });

  it("omits next for the default destination or unsafe input", () => {
    expect(signInPathFor("/")).toBe("/auth/sign-in");
    expect(signInPathFor("https://evil.example")).toBe("/auth/sign-in");
    expect(signInPathFor(undefined)).toBe("/auth/sign-in");
  });
});
