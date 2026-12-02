import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const adminCreated = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: vi.fn(() => {
    adminCreated();
    return { kind: "admin" };
  }),
}));

const runEvidenceCleanup = vi.fn();
vi.mock("@/lib/storage/evidenceCleanup", () => ({ runEvidenceCleanup: (...args: unknown[]) => runEvidenceCleanup(...args) }));

const { GET } = await import("./route");
const { authorizeCronRequest } = await import("@/lib/supabase/systemAdmin");

const SECRET = "s3cr3t-value-with-enough-entropy";
const call = (authorization?: string) =>
  GET(
    new NextRequest("http://localhost:3000/api/cron/evidence-cleanup", {
      headers: authorization === undefined ? undefined : { authorization },
    }),
  );

beforeEach(() => {
  adminCreated.mockReset();
  runEvidenceCleanup.mockReset().mockResolvedValue({
    expired: 2,
    quarantineDeleted: 5,
    orphansDeleted: 1,
    failures: 0,
    budgetExhausted: false,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/cron/evidence-cleanup", () => {
  it("fails closed when CRON_SECRET is missing", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "not_configured" });
    expect(adminCreated).not.toHaveBeenCalled();
  });

  it("fails closed when CRON_SECRET is too short to be safe", async () => {
    vi.stubEnv("CRON_SECRET", "short");
    expect((await call("Bearer short")).status).toBe(500);
    expect(adminCreated).not.toHaveBeenCalled();
  });

  it.each([
    ["no header", undefined],
    ["wrong secret", "Bearer not-the-secret-at-all-000000"],
    ["secret without Bearer", SECRET],
    ["prefix of the secret", `Bearer ${SECRET.slice(0, -1)}`],
  ])("rejects %s with 401 and creates no admin client", async (_label, header) => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const response = await call(header);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(adminCreated).not.toHaveBeenCalled();
    expect(runEvidenceCleanup).not.toHaveBeenCalled();
  });

  it("runs the cleanup with the correct secret and returns counts only", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ expired: 2, quarantineDeleted: 5, orphansDeleted: 1, failures: 0, budgetExhausted: false });
    expect(adminCreated).toHaveBeenCalledTimes(1);
    expect(runEvidenceCleanup).toHaveBeenCalledWith({ kind: "admin" }, { budgetMs: 45_000 });
  });

  it("returns a generic 500 when cleanup throws", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    runEvidenceCleanup.mockRejectedValueOnce(new Error("path a4/x.txt failed with token abc"));
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toBe(JSON.stringify({ error: "cleanup_failed" }));
  });
});

describe("authorizeCronRequest", () => {
  it("compares in constant time regardless of header length", () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    expect(authorizeCronRequest(`Bearer ${SECRET}`)).toBe("ok");
    expect(authorizeCronRequest("x".repeat(10_000))).toBe("unauthorized"); // different length: no throw
    expect(authorizeCronRequest(null)).toBe("unauthorized");
  });
});
