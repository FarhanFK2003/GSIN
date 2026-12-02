import { describe, expect, it } from "vitest";
import { signInSchema, signUpSchema, validateForm } from "./validation";

describe("signInSchema", () => {
  it("accepts a valid email and password and trims the email", () => {
    const result = validateForm(signInSchema, { email: "  analyst@example.test ", password: "pw" });
    expect(result).toEqual({
      success: true,
      data: { email: "analyst@example.test", password: "pw" },
    });
  });

  it("reports one message per missing field", () => {
    const result = validateForm(signInSchema, { email: "", password: "" });
    expect(result).toEqual({
      success: false,
      errors: { email: "Enter your email address.", password: "Enter your password." },
    });
  });

  it("rejects a malformed email", () => {
    const result = validateForm(signInSchema, { email: "not-an-email", password: "pw" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.email).toBe("Enter a valid email address.");
  });
});

describe("signUpSchema", () => {
  const valid = { email: "analyst@example.test", password: "correct horse", confirmPassword: "correct horse" };

  it("accepts matching passwords of sufficient length", () => {
    expect(validateForm(signUpSchema, valid).success).toBe(true);
  });

  it("rejects short passwords", () => {
    const result = validateForm(signUpSchema, { ...valid, password: "short", confirmPassword: "short" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.password).toBe("Use at least 8 characters.");
  });

  it("rejects passwords over the 72-character bcrypt limit", () => {
    const long = "x".repeat(73);
    const result = validateForm(signUpSchema, { ...valid, password: long, confirmPassword: long });
    expect(result.success).toBe(false);
  });

  it("rejects mismatched confirmation on the confirmPassword field", () => {
    const result = validateForm(signUpSchema, { ...valid, confirmPassword: "different" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.errors.confirmPassword).toBe("Passwords do not match.");
  });
});
