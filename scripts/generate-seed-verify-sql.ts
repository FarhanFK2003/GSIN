// Generates supabase/verify/task11_seed.sql from the seed plan (lib/seed/seedPlan.ts), so
// the database verification replays exactly the rows the seed script writes.
//   node --conditions=react-server --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
//        --import ./scripts/register-ts-paths.mjs scripts/generate-seed-verify-sql.ts
// lib/seed/seedPlan.test.ts fails if the committed SQL is out of date.
import { writeFileSync } from "node:fs";
import { classifyPair } from "@/lib/matching/matchRules";
import { renderSeedVerifySql } from "@/lib/seed/seedVerifySql";

writeFileSync("supabase/verify/task11_seed.sql", renderSeedVerifySql(classifyPair));
console.log("wrote supabase/verify/task11_seed.sql");
