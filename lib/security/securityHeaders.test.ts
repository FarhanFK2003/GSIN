import { describe, expect, it, vi } from "vitest";
import nextConfig from "@/next.config";
import { contentSecurityPolicy, originOf, securityHeaders } from "./securityHeaders";

// The root layout imports its stylesheet; the test only needs its metadata.
vi.mock("@/app/globals.css", () => ({}));
const { metadata } = await import("@/app/layout");

const SUPABASE = "https://abcdefghijklmnopqrst.supabase.co";

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources] as const;
    }),
  );
}

describe("originOf", () => {
  it("keeps only the origin of an http(s) URL", () => {
    expect(originOf(`${SUPABASE}/rest/v1?x=1`)).toBe(SUPABASE);
    expect(originOf("http://127.0.0.1:54321/")).toBe("http://127.0.0.1:54321");
  });

  it("rejects missing, invalid and non-http values", () => {
    for (const value of [undefined, "", "not a url", "javascript:alert(1)", "data:text/html,x"]) {
      expect(originOf(value)).toBeNull();
    }
  });
});

describe("Content-Security-Policy", () => {
  const production = directives(contentSecurityPolicy({ supabaseUrl: `${SUPABASE}/`, isDev: false }));

  it("forbids framing, plugins, foreign base URLs and foreign form targets", () => {
    expect(production.get("frame-ancestors")).toEqual(["'none'"]);
    expect(production.get("object-src")).toEqual(["'none'"]);
    expect(production.get("base-uri")).toEqual(["'self'"]);
    expect(production.get("form-action")).toEqual(["'self'"]);
    expect(production.get("default-src")).toEqual(["'self'"]);
  });

  it("allows exactly the configured Supabase origin for connections and evidence images", () => {
    expect(production.get("connect-src")).toEqual(["'self'", SUPABASE]);
    expect(production.get("img-src")).toEqual(["'self'", "data:", "blob:", SUPABASE]);
  });

  it("never allows eval in production, only in development", () => {
    expect(production.get("script-src")).not.toContain("'unsafe-eval'");
    const dev = directives(contentSecurityPolicy({ supabaseUrl: SUPABASE, isDev: true }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
  });

  it("contains no wildcard or scheme-wide sources", () => {
    for (const [name, sources] of production) {
      for (const source of sources) {
        expect(source, name).not.toMatch(/\*|^https?:$|^wss?:$/);
      }
    }
  });

  it("fails closed without a valid Supabase URL (no extra origin is allowed)", () => {
    for (const supabaseUrl of [undefined, "not a url"]) {
      const csp = directives(contentSecurityPolicy({ supabaseUrl, isDev: false }));
      expect(csp.get("connect-src")).toEqual(["'self'"]);
      expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
    }
  });
});

describe("security headers", () => {
  it("include the required headers", () => {
    const headers = Object.fromEntries(securityHeaders({ supabaseUrl: SUPABASE, isDev: false }).map((h) => [h.key, h.value]));
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Robots-Tag"]).toBe("noindex, nofollow");
    expect(headers["Content-Security-Policy"]).toMatch(/frame-ancestors 'none'/);
  });

  it("are applied to every route by next.config.ts, which also hides X-Powered-By", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(nextConfig.serverExternalPackages).toContain("unpdf");
    const rules = await nextConfig.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe("/:path*");
    expect(rules[0].headers.map((h) => h.key)).toEqual(
      expect.arrayContaining(["Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy"]),
    );
  });
});

describe("search engine indexing (demo)", () => {
  it("the root layout asks search engines not to index or follow", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
