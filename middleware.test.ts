import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
let cookiesToWrite: { name: string; value: string; options: Record<string, unknown> }[] = [];

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      { cookies }: { cookies: { setAll: (c: typeof cookiesToWrite) => void } },
    ) => ({
      auth: {
        getUser: vi.fn(async () => {
          if (cookiesToWrite.length) cookies.setAll(cookiesToWrite);
          return getUser();
        }),
      },
    }),
  ),
}));

const { middleware } = await import("./middleware");
const { createServerClient } = await import("@supabase/ssr");

function request(path: string, cookie?: string) {
  return new NextRequest(new URL(path, "http://localhost:3000"), {
    headers: cookie ? { cookie } : undefined,
  });
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  cookiesToWrite = [];
  getUser.mockReset();
  vi.mocked(createServerClient).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("middleware — unauthenticated", () => {
  beforeEach(() => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
  });

  it.each(["/", "/reports/new", "/reports/123", "/graph", "/dashboard", "/investigations/9"])(
    "redirects %s to sign-in",
    async (path) => {
      const response = await middleware(request(path));
      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/auth/sign-in");
      if (path !== "/") expect(location.searchParams.get("next")).toBe(path);
    },
  );

  it("preserves the query string in next", async () => {
    const response = await middleware(request("/graph?focus=a"));
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("next")).toBe("/graph?focus=a");
  });

  it.each(["/auth/sign-in", "/auth/sign-up", "/auth/confirm?code=x"])(
    "lets %s through",
    async (path) => {
      const response = await middleware(request(path));
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    },
  );

  it("does not treat /authors as an auth route", async () => {
    const response = await middleware(request("/authors"));
    expect(response.status).toBe(307);
  });

  it("carries cookies cleared by Supabase onto the redirect", async () => {
    cookiesToWrite = [{ name: "sb-example-auth-token", value: "", options: { maxAge: 0 } }];
    const response = await middleware(request("/graph", "sb-example-auth-token=expired"));
    expect(response.status).toBe(307);
    expect(response.headers.get("set-cookie")).toMatch(/sb-example-auth-token=;/);
  });
});

describe("middleware — authenticated", () => {
  it("serves protected pages and forwards refreshed session cookies", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    cookiesToWrite = [{ name: "sb-example-auth-token", value: "refreshed", options: { path: "/" } }];

    const response = await middleware(request("/graph", "sb-example-auth-token=old"));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toMatch(/sb-example-auth-token=refreshed/);
  });

  it("verifies the session with getUser() on every request", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    await middleware(request("/dashboard"));
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});

describe("middleware — Supabase not configured", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("fails closed for protected pages instead of throwing", async () => {
    const response = await middleware(request("/graph"));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/auth/sign-in");
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("still serves the auth pages so they can explain the problem", async () => {
    const response = await middleware(request("/auth/sign-in"));
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("middleware — system job endpoints", () => {
  it("passes /api/cron/* through without a session check or redirect (route authenticates itself)", async () => {
    const response = await middleware(request("/api/cron/evidence-cleanup"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(createServerClient).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("still protects other /api paths", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
    const response = await middleware(request("/api/cronjob"));
    expect(response.status).toBe(307);
  });
});
