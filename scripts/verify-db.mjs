#!/usr/bin/env node
// Runs the GSIN database verification SQL with psql (no npm dependencies).
//
// Usage:
//   GSIN_VERIFY_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
//     node scripts/verify-db.mjs                 # migrations already applied (e.g. supabase start)
//
//   GSIN_VERIFY_DB_URL=postgresql://postgres@127.0.0.1:54329/gsin_verify \
//     node scripts/verify-db.mjs --bootstrap-plain-postgres
//       # DISPOSABLE plain-PostgreSQL database only: applies the Supabase shim and all
//       # migrations first. Never use --bootstrap-plain-postgres against Supabase.
//
// Set PSQL to the psql executable if it is not on PATH.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";

const dbUrl = process.env.GSIN_VERIFY_DB_URL;
if (!dbUrl) {
  console.error("GSIN_VERIFY_DB_URL is not set.");
  process.exit(2);
}

const psql = process.env.PSQL ?? "psql";
const root = process.cwd();
const migrationsDir = join(root, "supabase", "migrations");
const verifyDir = join(root, "supabase", "verify");

function runSqlFile(file) {
  console.log(`\n>>> ${file}`);
  // Query results go to the null device; NOTICE (PASS) and ERROR (FAIL) lines still print.
  const args = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-o", devNull, "-d", dbUrl, "-f", file];
  const result = spawnSync(psql, args, {
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (process.argv.includes("--bootstrap-plain-postgres")) {
  runSqlFile(join(verifyDir, "plain_postgres_supabase_shim.sql"));
  for (const name of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    runSqlFile(join(migrationsDir, name));
  }
}

runSqlFile(join(verifyDir, "schema_integrity_and_rls.sql"));
