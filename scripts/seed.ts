// GSIN seed script (Task 11): `npm run seed`
//
//   node --env-file-if-exists=.env.local --conditions=react-server \
//        --import ./scripts/register-ts-paths.mjs scripts/seed.ts
//
// Plain Node runs this TypeScript file with its built-in type stripping (no tsx
// dependency); the "react-server" condition makes `server-only` a no-op, so the seed uses
// the same service-role client (lib/supabase/admin.ts) as the server. Requires
// NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SEED_ANALYST_PASSWORD (used only
// when the two seed Analyst accounts must be created; never printed). Safe to re-run:
// existing seed rows are left untouched and only missing ones are added.
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { runSeed } from "@/lib/seed/runSeed";

async function main(): Promise<number> {
  const password = process.env.SEED_ANALYST_PASSWORD ?? "";
  if (password.length < 12) {
    console.error("SEED_ANALYST_PASSWORD must be set (at least 12 characters) for the seed Analyst accounts.");
    return 1;
  }
  const admin = createSupabaseAdminClient();
  const result = await runSeed(admin, { analystPassword: password });

  console.log("GSIN seed");
  console.log(`  analysts    created ${result.analysts.created}, existing ${result.analysts.existing}`);
  console.log(`  reports     created ${result.reports.created}, existing ${result.reports.existing}`);
  console.log(
    `  evidence    created ${result.evidence.created}, existing ${result.evidence.existing} (uploaded ${result.evidence.uploaded}, already stored ${result.evidence.alreadyStored})`,
  );
  console.log(`  indicators  created ${result.indicators.created}, existing ${result.indicators.existing}`);
  console.log(`  matching    ${result.matching.map((m) => `${m.report}:${m.status}`).join(" ")}`);
  console.log(`  relationships: ${result.relationships.found.length} of 7 expected found`);
  for (const key of result.relationships.missing) console.log(`    MISSING    ${key}`);
  for (const key of result.relationships.unexpected) console.log(`    UNEXPECTED ${key}`);
  const corroborated = Object.entries(result.corroboration).filter(([, level]) => level === "corroborated").map(([key]) => key);
  console.log(`  corroborated indicators: ${corroborated.join(", ") || "none"}`);
  for (const d of result.drift) console.log(`  DRIFT ${d}`);

  const ok = result.relationships.ok && result.drift.length === 0 && result.matching.every((m) => m.status === "succeeded");
  console.log(ok ? "Seed complete: expected relationships verified." : "Seed finished with problems (see above).");
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`Seed failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
