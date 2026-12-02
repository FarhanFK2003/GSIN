import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const verifyOtp = vi.fn();
const exchangeCodeForSession = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({ auth: { verifyOtp, exchangeCodeForSession } })),
}));

const { GET } = await import("./route");

function get(query: string) {
  return GET(new NextRequest(new URL(`/auth/confirm${query}`, "http://localhost:3000")));
}

function location(response: Response) {
  return new URL(response.headers.get("location")!);
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /auth/confirm", () => {
  it("verifies a signup token_hash and redirects to the safe next path", async () => {
    const response = await get("?token_hash=abc&type=signup&next=%2Fgraph");
    expect(verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "abc" });
    expect(location(response).pathname).toBe("/graph");
  });

  it("exchanges a PKCE code", async () => {
    const response = await get("?code=xyz");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("xyz");
    expect(location(response).pathname).toBe("/");
  });

  it("never redirects off-origin (open-redirect guard)", async () => {
    const response = await get("?code=xyz&next=https%3A%2F%2Fevil.example");
    expect(location(response).origin).toBe("http://localhost:3000");
    expect(location(response).pathname).toBe("/");
  });

  it("rejects OTP types outside the sign-up flow", async () => {
    const response = await get("?token_hash=abc&type=recovery");
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(location(response).searchParams.get("error")).toBe("confirmation_failed");
  });

  it("reports invalid or expired links", async () => {
    verifyOtp.mockResolvedValueOnce({ error: { code: "otp_expired" } });
    const response = await get("?token_hash=old&type=email");
    expect(location(response).pathname).toBe("/auth/sign-in");
    expect(location(response).searchParams.get("error")).toBe("confirmation_failed");
  });

  it("reports missing parameters", async () => {
    const response = await get("");
    expect(location(response).searchParams.get("error")).toBe("confirmation_failed");
  });

  it("handles missing Supabase configuration without throwing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const response = await get("?code=xyz");
    expect(location(response).searchParams.get("error")).toBe("not_configured");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });
});
