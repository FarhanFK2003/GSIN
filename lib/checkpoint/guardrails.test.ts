// Task 16 — static safety guardrails over the source tree (Requirements 10.1, 10.2, 10.4).
// These complement the behavioural tests: they fail when a future change adds raw-HTML
// rendering, a new outbound network path (external publication), accusatory UI copy, or a
// client component that imports server-only code.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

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

  it("the investigation disclaimer is fixed system text, stored with every report", () => {
    const generator = read("lib/investigation/reportGenerator.ts");
    expect(generator).toMatch(/disclaimer: INVESTIGATION_DISCLAIMER/);
    expect(read("lib/investigation/citations.ts")).toMatch(/investigative leads, not legal determinations\. No automated accusation of criminal activity is made/);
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
