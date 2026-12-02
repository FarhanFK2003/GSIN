import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

class RedirectSignal extends Error {
  constructor(public readonly url: string) {
    super(`redirect:${url}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
}));

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
    delete: (name: string) => cookieJar.delete(name),
  })),
}));

const signOutMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({ auth: { signOut: signOutMock } })),
}));

const { signOut } = await import("./actions");

async function redirectOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RedirectSignal) return error.url;
    throw error;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  signOutMock.mockReset();
  cookieJar.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("signOut server action", () => {
  it("signs out with Supabase and returns to sign-in", async () => {
    signOutMock.mockResolvedValue({ error: null });
    expect(await redirectOf(signOut())).toBe("/auth/sign-in?signed_out=1");
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });

  it("clears local session cookies itself when the revoke call fails", async () => {
    signOutMock.mockResolvedValue({ error: { name: "AuthRetryableFetchError" } });
    cookieJar.set("sb-example-auth-token.0", "a");
    cookieJar.set("sb-example-auth-token.1", "b");
    cookieJar.set("unrelated", "keep");

    expect(await redirectOf(signOut())).toBe("/auth/sign-in?error=sign_out_failed");
    expect([...cookieJar.keys()]).toEqual(["unrelated"]);
  });

  it("does not throw when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await redirectOf(signOut())).toBe("/auth/sign-in?error=not_configured");
    expect(signOutMock).not.toHaveBeenCalled();
  });
});
