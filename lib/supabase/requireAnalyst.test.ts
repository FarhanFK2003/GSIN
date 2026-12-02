import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws outside a React Server environment; neutralize it for unit tests.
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

// connection() needs a real Next.js request scope; record that it ran instead.
vi.mock("next/server", () => ({
  connection: vi.fn(async () => {
    calls.push("connection");
  }),
}));

const calls: string[] = [];
const getUser = vi.fn();

vi.mock("./server", () => ({
  createSupabaseServerClient: vi.fn(async () => {
    calls.push("ssr-client");
    return { auth: { getUser } };
  }),
}));

vi.mock("./admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    calls.push("admin-client");
    return { kind: "admin" };
  }),
}));

const {
  requireAnalyst,
  requireAnalystForPage,
  withAuthorizedAdmin,
  UnauthorizedError,
  ForbiddenError,
} = await import("./requireAnalyst");
const { createSupabaseAdminClient } = await import("./admin");

const analyst = { id: "analyst-1", email: "analyst@example.test" };

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
  getUser.mockImplementation(async () => {
    calls.push("getUser");
    return { data: { user: analyst }, error: null };
  });
});

describe("requireAnalyst", () => {
  it("returns the authenticated user validated via getUser()", async () => {
    const ctx = await requireAnalyst();
    expect(ctx.user).toEqual(analyst);
    expect(calls).toEqual(["ssr-client", "getUser"]);
  });

  it("throws UnauthorizedError when there is no user", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(requireAnalyst()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("throws UnauthorizedError when getUser() returns an error", async () => {
    getUser.mockResolvedValueOnce({
      data: { user: analyst },
      error: new Error("invalid JWT"),
    });
    await expect(requireAnalyst()).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe("withAuthorizedAdmin", () => {
  it("runs SSR client → getUser → authorize → admin client → operation, in order", async () => {
    const result = await withAuthorizedAdmin(
      () => {
        calls.push("authorize");
        return true;
      },
      async (admin, ctx) => {
        calls.push("operation");
        return { admin, userId: ctx.user.id };
      },
    );

    expect(calls).toEqual(["ssr-client", "getUser", "authorize", "admin-client", "operation"]);
    expect(result).toEqual({ admin: { kind: "admin" }, userId: "analyst-1" });
  });

  it("never creates the admin client for an unauthenticated caller", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const authorize = vi.fn(() => true);
    const operation = vi.fn();

    await expect(withAuthorizedAdmin(authorize, operation)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    expect(authorize).not.toHaveBeenCalled();
    expect(createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });

  it("never creates the admin client when the operation is not authorized", async () => {
    const operation = vi.fn();

    await expect(withAuthorizedAdmin(async () => false, operation)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });
});

describe("requireAnalystForPage", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function redirectOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof RedirectSignal) return error.url;
      throw error;
    }
    throw new Error("expected a redirect");
  }

  it("opts into dynamic rendering first, then verifies the analyst via getUser()", async () => {
    const ctx = await requireAnalystForPage("/graph");
    expect(ctx.user).toEqual(analyst);
    expect(calls).toEqual(["connection", "ssr-client", "getUser"]);
  });

  it("redirects unauthenticated visitors to sign-in with a return path", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect(await redirectOf(requireAnalystForPage("/graph"))).toBe("/auth/sign-in?next=%2Fgraph");
  });

  it("redirects (fails closed) when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await redirectOf(requireAnalystForPage("/"))).toBe("/auth/sign-in");
    expect(calls).toEqual(["connection"]);
  });

  it("does not swallow unexpected errors", async () => {
    getUser.mockRejectedValueOnce(new Error("boom"));
    await expect(requireAnalystForPage("/")).rejects.toThrow("boom");
  });
});
