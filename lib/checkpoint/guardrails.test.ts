// Task 16 — static safety guardrails over the source tree (Requirements 10.1, 10.2, 10.4).
// These complement the behavioural tests: they fail when a future change adds raw-HTML
// rendering, a new outbound network path (external publication), accusatory UI copy, or a
// client component that imports server-only code.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { relationshipClasses } from "@/lib/graph/buildGraph";
import { relationshipStatus } from "@/lib/investigation/investigationContext";
import { LEAD_REVIEWED_LABEL, LEVEL_LABELS, relationshipLevelLabel } from "@/lib/matching/corroborationView";

vi.mock("server-only", () => ({}));
const { readExtractionConfig } = await import("@/lib/extraction/config");
const { readSummaryConfig } = await import("@/lib/investigation/summaryConfig");

const ROOT = process.cwd();

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !/Fixtures\.ts$/.test(name)) out.push(path.replace(/\\/g, "/"));
  }
  return out;
}

const files = [...sourceFiles("app"), ...sourceFiles("lib")];
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const strip = (text: string) => text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""); // ignore comments

describe("rendering", () => {
  it("nothing renders raw HTML (AI text, evidence text and user input are always rendered as text)", () => {
    const offenders = files.filter((f) => /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write\(/.test(strip(read(f))));
    expect(offenders).toEqual([]);
  });
});

describe("no automated external publication (Requirement 10.4)", () => {
  it("outbound HTTP exists only in the AI providers (configured endpoint) and same-origin calls", () => {
    const allowed = new Set(["lib/extraction/openaiProvider.ts", "lib/investigation/summaryProvider.ts"]);
    const offenders: string[] = [];
    for (const file of files) {
      const code = strip(read(file));
      for (const match of code.matchAll(/\bfetch\s*\(\s*([^,)]*)/g)) {
        const target = match[1].trim();
        if (allowed.has(file)) continue;
        if (/^[`'"]\/(api|investigations|reports)\//.test(target)) continue; // same-origin route
        offenders.push(`${relative(ROOT, file)}: fetch(${target})`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no other outbound channel exists (XHR, beacons, sockets, event streams, Node network modules)", () => {
    const channel = /\bXMLHttpRequest\b|\bsendBeacon\s*\(|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|from\s+["'](node:)?(http|https|net|tls|dgram)["']|require\(\s*["'](node:)?(http|https|net|tls|dgram)["']\s*\)|\.channel\s*\(/;
    expect(files.filter((f) => channel.test(strip(read(f))))).toEqual([]);
  });

  it("no messaging, publishing or tracking libraries are installed", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(
      ["@supabase/ssr", "@supabase/supabase-js", "cytoscape", "libphonenumber-js", "next", "react", "react-dom", "server-only", "unpdf", "zod"].sort(),
    );
  });
});

describe("user-facing wording (Requirements 10.1, 10.2)", () => {
  const ui = files.filter((f) => f.endsWith(".tsx"));

  it("no page or component labels anyone as guilty, criminal, a scammer or a fraudster, or claims proof", () => {
    const offenders = ui.filter((f) => /\b(guilty|convicted|criminals?|scammers?|fraudsters?|proven|proves)\b/i.test(strip(read(f))));
    expect(offenders).toEqual([]);
  });

  it("every UI label for a similarity lead says it is not confirmed", () => {
    for (const file of ui) {
      const code = strip(read(file));
      if (!/Potential lead/i.test(code)) continue;
      expect(code, file).toMatch(/not a confirmed match|\(not confirmed\)|POTENTIAL_LEAD_LABEL/);
    }
  });

  it("a similarity lead reviewed by an Analyst is still never presented as confirmed (Req 4.2, 4.7, 10.1)", () => {
    expect(relationshipLevelLabel("similarity_lead", "human-reviewed")).toBe(LEAD_REVIEWED_LABEL);
    expect(LEAD_REVIEWED_LABEL).toMatch(/not a confirmed match/);
    expect(LEAD_REVIEWED_LABEL).not.toMatch(/\bconfirmation\b|\bconfirmed (connection|identity)\b/i);
    expect(relationshipLevelLabel("exact_match", "human-reviewed")).toBe(LEVEL_LABELS["human-reviewed"]);
    for (const level of ["unverified", "disputed", "invalidated"]) {
      expect(relationshipLevelLabel("similarity_lead", level)).toBe(LEVEL_LABELS[level]);
    }
    expect(relationshipStatus({ relationship_type: "similarity_lead", review_status: "active", corroboration_level: "human-reviewed", similarity_score: 0.9 }))
      .toMatch(/^POTENTIAL LEAD — .*unconfirmed$/);
  });

  it("a similarity lead edge never gets a corroborated or human-reviewed style, whatever its level", () => {
    for (const level of ["unverified", "corroborated", "human-reviewed", "disputed", "invalidated"]) {
      for (const reviewStatus of ["active", "needs_review"] as const) {
        const classes = relationshipClasses({ type: "similarity_lead", reviewStatus, corroborationLevel: level as never });
        expect(classes, `${level}/${reviewStatus}`).toContain("lead");
        expect(classes).not.toContain("human-reviewed");
        expect(classes).not.toContain("corroborated");
      }
    }
  });

  it("every UI place that shows a relationship's level goes through relationshipLevelLabel", () => {
    const offenders = ui.filter((f) => /LEVEL_LABELS\[\s*rel\b/.test(strip(read(f))));
    expect(offenders).toEqual([]);
    for (const file of ["app/reports/[id]/relationship-panel.tsx", "app/graph/detail-panel.tsx", "app/dashboard/page.tsx"]) {
      expect(read(file), file).toMatch(/relationshipLevelLabel\(/);
    }
  });

  it("the investigation disclaimer is fixed system text, stored with every report", () => {
    const generator = read("lib/investigation/reportGenerator.ts");
    expect(generator).toMatch(/disclaimer: INVESTIGATION_DISCLAIMER/);
    expect(read("lib/investigation/citations.ts")).toMatch(/investigative leads, not legal determinations\. No automated accusation of criminal activity is made/);
  });
});

describe("no secrets in Analyst-visible errors", () => {
  // Configuration errors are stored on reports and shown to every Analyst, so a value pasted
  // into the wrong variable (e.g. an API key in *_PROVIDER) must never be echoed back.
  it("configuration errors never echo the configured value", () => {
    fc.assert(
      // Key-like values ("sk-" never occurs in the messages, so a hit can only be an echo).
      fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{4,57}$/).map((s) => `sk-${s}`), (value) => {
        const extraction = readExtractionConfig({ EXTRACTION_PROVIDER: value, EXTRACTION_MODEL: "m", AI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv);
        const summary = readSummaryConfig({ SUMMARY_PROVIDER: value, SUMMARY_MODEL: "m", AI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv);
        const token = value.trim().slice(0, 40);
        return !extraction.ok && !summary.ok && !extraction.error.includes(token) && !summary.error.includes(token);
      }),
      { numRuns: 200 },
    );
  });
});

describe("server/client boundary", () => {
  const serverOnly = /from\s+["']@\/lib\/(supabase\/admin|storage\/storageService|extraction\/(config|openaiProvider|providerFactory|reportExtraction|indicatorService)|investigation\/(summaryConfig|summaryProvider|contextLoader|reportLoader|reportGenerator)|graph\/graphData|dashboard\/dashboardData|seed\/runSeed|matching\/(matchingEngine|corroboration|reviewService|matchingService))["']/;

  it("no client component imports server-only modules", () => {
    const offenders = files.filter((f) => /^\s*["']use client["']/.test(read(f)) && serverOnly.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("every module that touches the service-role key or AI configuration is marked server-only", () => {
    const sensitive = files.filter((f) => /SUPABASE_SERVICE_ROLE_KEY|AI_API_KEY|CRON_SECRET/.test(strip(read(f))) && !f.startsWith("app/"));
    expect(sensitive.length).toBeGreaterThan(0);
    for (const file of sensitive) expect(read(file), file).toMatch(/^import "server-only";$/m);
  });
});
