import { describe, expect, it } from "vitest";
import { describeAuthError, describeRedirectError } from "./errors";

describe("describeAuthError", () => {
  it("maps Supabase error codes to analyst-facing messages", () => {
    expect(describeAuthError({ code: "invalid_credentials", status: 400 })).toBe(
      "Incorrect email or password.",
    );
    expect(describeAuthError({ code: "email_not_confirmed", status: 400 })).toMatch(/confirm/i);
    expect(describeAuthError({ code: "over_request_rate_limit", status: 429 })).toMatch(
      /too many attempts/i,
    );
  });

  it("falls back on status and legacy messages without codes", () => {
    expect(describeAuthError({ status: 429 })).toMatch(/too many attempts/i);
    expect(describeAuthError({ message: "Invalid login credentials" })).toBe(
      "Incorrect email or password.",
    );
  });

  it("reports network failures distinctly", () => {
    expect(describeAuthError({ name: "AuthRetryableFetchError" })).toMatch(/unable to reach/i);
    expect(describeAuthError(new TypeError("Failed to fetch"))).toMatch(/unable to reach/i);
  });

  it("never echoes raw provider messages for unknown errors", () => {
    const message = describeAuthError({ code: "unexpected_failure", message: "db host 10.0.0.5 down" });
    expect(message).toBe("Authentication failed. Please try again.");
    expect(describeAuthError(null)).toBe("Authentication failed. Please try again.");
  });

  it("does not reveal whether an email is registered", () => {
    expect(describeAuthError({ code: "user_already_exists" })).not.toMatch(/already (exists|registered)/i);
  });
});

describe("describeRedirectError", () => {
  it("only translates known codes and ignores arbitrary input", () => {
    expect(describeRedirectError("confirmation_failed")).toMatch(/invalid or has expired/);
    expect(describeRedirectError("<script>alert(1)</script>")).toBeNull();
    expect(describeRedirectError(undefined)).toBeNull();
    expect(describeRedirectError(["not_configured", "x"])).toMatch(/not configured/);
  });
});
