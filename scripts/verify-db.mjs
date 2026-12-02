#!/usr/bin/env node
// Runs the GSIN database verification with psql (no npm dependencies).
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
// 1. Runs every supabase/verify/*.sql script (except the shim and "_" includes); each runs
//    in one transaction that is rolled back.
// 2. Runs multi-session race checks that need real elapsed time and separate sessions
//    (ten-file capacity, duplicate claim/finalize, finalize vs expiry, cleanup vs
//    finalization). These commit temporary rows under fixed test ids and delete them.
//
// Set PSQL to the psql executable if it is not on PATH.
import { spawn, spawnSync } from "node:child_process";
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
const SHIM = "plain_postgres_supabase_shim.sql";

function runSqlFile(file) {
  console.log(`\n>>> ${file}`);
  // Query results go to the null device; NOTICE (PASS) and ERROR (FAIL) lines still print.
  const args = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-o", devNull, "-d", dbUrl, "-f", file];
  const result = spawnSync(psql, args, { stdio: "inherit" });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function sql(text) {
  return new Promise((resolve) => {
    const child = spawn(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-d", dbUrl, "-c", text]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

async function sqlOk(text) {
  const r = await sql(text);
  if (r.code !== 0) throw new Error(`SQL failed: ${r.stderr}\n${text}`);
  return r.stdout;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function timed(promise) {
  const start = Date.now();
  const result = await promise;
  return { ...result, ms: Date.now() - start };
}

// ---- Fixtures ---------------------------------------------------------------------
const U = "99999999-9999-4999-8999-999999999999";
const R = "c4000000-0000-4000-8000-0000000000c4";
const HASH = "a".repeat(64);

const R7 = "c7000000-0000-4000-8000-0000000000c7";
const U2 = "88888888-8888-4888-8888-888888888888";
const F4 = "e4000000-0000-4000-8000-0000000000e4";
const F7 = "e7000000-0000-4000-8000-0000000000e7";
const cleanup = `
  delete from public.investigation_reports where id in (select investigation_report_id from public.investigation_report_sources where scam_report_id in ('${R}', '${R7}'));
  delete from public.indicator_corroboration_evidence where indicator_id in (select id from public.indicators where report_id in ('${R}', '${R7}'));
  delete from public.relationships where report_a_id in ('${R}', '${R7}') or report_b_id in ('${R}', '${R7}');
  delete from public.indicators where report_id = '${R7}';
  delete from public.evidence_files where report_id = '${R7}';
  delete from public.scam_reports where id = '${R7}';
  delete from public.evidence_upload_reservations where report_id = '${R}';
  delete from public.indicators where report_id = '${R}';
  delete from storage.objects where name like '${R}/%';
  delete from public.evidence_files where report_id = '${R}';
  delete from public.scam_reports where id = '${R}';`;
// The fixture user is kept between races: analyst_audit_log is append-only and references
// it once a race performs an audited action (e.g. edit_indicator).

// Two reports by the fixture analyst, each with the same normalized URL.
async function matchFixture() {
  await setup();
  await sqlOk(`insert into public.scam_reports (id, analyst_id, title, description) values ('${R7}', '${U}', 'Race 2', 'Race 2');`);
  const add = async (report) => {
    const id = await sqlOk(
      `select public.add_manual_indicator('${report}', '${U}', 'url', 'https://novatrade.com/') ->> 'indicator_id';`,
    );
    await sqlOk(`select public.apply_indicator_normalization('${id}', 'https://novatrade.com/', 'https://novatrade.com/', 'url_canonicalization_v1');`);
    return id;
  };
  return { x: await add(R), y: await add(R7) };
}

// Task 8: an independent pair (different analysts, files and content hashes).
async function corroborationFixture() {
  await setup();
  await sqlOk(`
    insert into auth.users (id, email) values ('${U2}', 'race2@example.test') on conflict (id) do nothing;
    insert into public.scam_reports (id, analyst_id, title, description) values ('${R7}', '${U2}', 'Race 2', 'Race 2');
    insert into public.evidence_files (id, report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path) values
      ('${F4}', '${R}', 'a.txt', '${R}/a.txt', 'text/plain', 1, repeat('4', 64), 'direct_text'),
      ('${F7}', '${R7}', 'b.txt', '${R7}/b.txt', 'text/plain', 1, repeat('7', 64), 'direct_text');`);
  const add = async (report, analyst, file) => {
    const id = await sqlOk(
      `select public.add_manual_indicator('${report}', '${analyst}', 'url', 'https://novatrade.com/', '${file}') ->> 'indicator_id';`,
    );
    await sqlOk(`select public.apply_indicator_normalization('${id}', 'https://novatrade.com/', 'https://novatrade.com/', 'url_canonicalization_v1');`);
    return id;
  };
  const x = await add(R, U, F4);
  const y = await add(R7, U2, F7);
  const rel = await sqlOk(`select public.record_relationship('${x}', '${R}', '${y}', '${R7}', 'exact_match', 1.0, null) ->> 'relationship_id';`);
  return { x, y, rel };
}

async function setup(existingEvidence = 0) {
  await sqlOk(cleanup);
  const evidence = Array.from(
    { length: existingEvidence },
    (_, i) =>
      `insert into public.evidence_files (report_id, file_name, storage_path, mime_type, size_bytes, content_hash, extraction_path)
       values ('${R}', 'e${i}.txt', '${R}/existing-${i}.txt', 'text/plain', 1, lpad(to_hex(${i + 1}), 64, '0'), 'direct_text');`,
  ).join("\n");
  await sqlOk(`
    insert into auth.users (id, email) values ('${U}', 'race@example.test') on conflict (id) do nothing;
    insert into public.scam_reports (id, analyst_id, title, description) values ('${R}', '${U}', 'Race', 'Race');
    ${evidence}`);
}

const reserveSql = (name) =>
  `select public.reserve_evidence_upload('${R}', '${U}', '${name}', 'text/plain', 1)`;

async function reserve(name) {
  return JSON.parse(await sqlOk(`${reserveSql(name)};`));
}
async function claim(id, leaseSeconds = 300) {
  return JSON.parse(await sqlOk(`select public.claim_evidence_upload('${id}', '${U}', ${leaseSeconds});`));
}
const finalizeSql = (id, lease) =>
  `select public.finalize_evidence_upload('${id}', '${lease}', '${HASH}', 1, 'text/plain')`;
const statusOf = (id) => sqlOk(`select status from public.evidence_upload_reservations where id = '${id}';`);
const evidenceCountFor = (path) => sqlOk(`select count(*) from public.evidence_files where storage_path = '${path}';`);

// ---- Races ------------------------------------------------------------------------
const races = {
  async "two sessions reserve the last slot (9 accepted)"() {
    await setup(9);
    const a = sql(`begin; ${reserveSql("a.txt")}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${reserveSql("b.txt")};`));
    const ra = await a;
    const active = await sqlOk(`select count(*) from public.evidence_upload_reservations where report_id = '${R}' and status = 'pending';`);
    return [
      ["first session reserved", ra.code === 0],
      ["second session rejected by capacity", b.code !== 0 && /evidence_upload_capacity/.test(b.stderr)],
      ["second session waited for the report lock", b.ms >= 700],
      ["exactly one active reservation", active === "1"],
    ];
  },

  async "two sessions claim the same upload"() {
    await setup();
    const { reservation_id: id } = await reserve("a.txt");
    const a = sql(`begin; select public.claim_evidence_upload('${id}', '${U}'); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`select public.claim_evidence_upload('${id}', '${U}') ->> 'outcome';`));
    await a;
    return [
      ["second claim waited on the row lock", b.ms >= 700],
      ["second claim reports in_progress (single lease holder)", b.stdout === "in_progress"],
      ["reservation is processing", (await statusOf(id)) === "processing"],
    ];
  },

  async "two sessions finalize the same upload"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id);
    const a = sql(`begin; ${finalizeSql(id, lease)}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${finalizeSql(id, lease)};`));
    const ra = await a;
    return [
      ["first finalize committed", ra.code === 0],
      ["second finalize refused after waiting", b.code !== 0 && /evidence_upload_not_processing/.test(b.stderr) && b.ms >= 700],
      ["exactly one evidence row", (await evidenceCountFor(path)) === "1"],
      ["reservation finalized", (await statusOf(id)) === "finalized"],
    ];
  },

  async "finalize holds the row while its lease lapses; expiry skips it"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id, 2);
    const a = sql(`begin; ${finalizeSql(id, lease)}; select pg_sleep(3); commit;`);
    await sleep(2500); // lease has now lapsed by wall clock, but finalize already holds the row
    const b = await timed(sql(`select public.expire_evidence_uploads();`));
    const ra = await a;
    return [
      ["expiry did not block (SKIP LOCKED)", b.ms < 500],
      ["expiry skipped the locked row", b.stdout === "0"],
      ["finalize committed", ra.code === 0],
      ["reservation finalized, one evidence row", (await statusOf(id)) === "finalized" && (await evidenceCountFor(path)) === "1"],
    ];
  },

  async "expiry wins after the lease lapses; finalize is then refused"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id, 1);
    await sleep(1500);
    const expired = await sqlOk(`select public.expire_evidence_uploads();`);
    const fin = await sql(`${finalizeSql(id, lease)};`);
    const again = JSON.parse(await sqlOk(`select public.claim_evidence_upload('${id}', '${U}');`));
    return [
      ["lapsed lease expired", expired === "1" && (await statusOf(id)) === "expired"],
      ["late finalize refused", fin.code !== 0 && /evidence_upload_not_processing/.test(fin.stderr)],
      ["expired reservation cannot be re-claimed", again.outcome === "expired"],
      ["no evidence row", (await evidenceCountFor(path)) === "0"],
    ];
  },

  async "two overlapping cron runs expire each lapsed lease exactly once"() {
    await setup();
    const ids = [];
    for (const name of ["a.txt", "b.txt", "c.txt"]) {
      const { reservation_id: id } = await reserve(name);
      await claim(id, 1);
      ids.push(id);
    }
    await sleep(1500);
    const a = sql(`begin; select public.expire_evidence_uploads(); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`select public.expire_evidence_uploads();`));
    const ra = await a;
    const reasons = await sqlOk(
      `select string_agg(status || ':' || failure_reason, ',' order by id) from public.evidence_upload_reservations where report_id = '${R}';`,
    );
    return [
      ["first run expired all three", ra.code === 0 && ra.stdout.split("\n")[0] === "3"],
      ["overlapping run skipped locked rows without blocking", b.stdout === "0" && b.ms < 500],
      ["each row expired once with lease_expired", reasons === "expired:lease_expired,expired:lease_expired,expired:lease_expired"],
    ];
  },

  async "quarantine cleanup never lists an upload that is being finalized"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id);
    await sqlOk(`insert into storage.objects (bucket_id, name, created_at) values ('evidence-uploads', '${path}', now() - interval '10 minutes');`);
    const listed = `select count(*) from public.list_quarantine_garbage() n where n = '${path}';`;
    const whileProcessing = await sqlOk(listed);
    await sqlOk(`${finalizeSql(id, lease)};`);
    const afterFinalize = await sqlOk(listed);
    return [
      ["not listed while the lease is held", whileProcessing === "0"],
      ["listed as a leftover once finalized (evidence lives in the other bucket)", afterFinalize === "1"],
    ];
  },

  async "orphan cleanup stays conservative for a lapsed but not yet expired lease"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id, 1);
    await sqlOk(`insert into storage.objects (bucket_id, name, created_at) values ('evidence', '${path}', now() - interval '2 hours');`);
    await sleep(1500);
    const listed = `select count(*) from public.list_evidence_orphans() n where n = '${path}';`;
    const beforeExpiry = await sqlOk(listed);
    await sqlOk(`select public.expire_evidence_uploads();`);
    const afterExpiry = await sqlOk(listed);
    const lateFinalize = await sql(`${finalizeSql(id, lease)};`);
    return [
      ["not listed while the reservation is still processing", beforeExpiry === "0"],
      ["listed once expired (it can never be finalized)", afterExpiry === "1"],
      ["late finalize refused", lateFinalize.code !== 0 && /evidence_upload_not_processing/.test(lateFinalize.stderr)],
    ];
  },

  async "two concurrent extraction runs record each AI indicator once"() {
    await setup();
    const rows = JSON.stringify([
      { type: "url", value: "https://novatrade-capital.com/invest", confidence: 0.9, evidence_file_id: null },
      { type: "company_identity", value: "NovaTrade Capital LLC", confidence: 0.4, evidence_file_id: null },
    ]);
    const record = `select public.record_ai_indicators('${R}', 'race-model', '${rows}')`;
    const a = sql(`begin; ${record}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${record};`));
    const ra = await a;
    const count = await sqlOk(`select count(*) from public.indicators where report_id = '${R}';`);
    return [
      ["first run inserted both", ra.code === 0 && ra.stdout.split("\n")[0] === "2"],
      ["second run waited, then inserted nothing", b.code === 0 && b.stdout === "0" && b.ms >= 700],
      ["exactly two indicators stored", count === "2"],
    ];
  },

  async "two concurrent extraction requests cannot both take the last rate-limit slot"() {
    await setup();
    const consume = `select public.consume_ai_extraction_quota('${R}', '${U}') ->> 'allowed'`;
    await sqlOk(`${consume}; ${consume};`); // 2 of 3 per-report slots used
    const a = sql(`begin; ${consume}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${consume};`));
    const ra = await a;
    const recorded = await sqlOk(`select count(*) from public.ai_extraction_requests where report_id = '${R}';`);
    return [
      ["first session took the last slot", ra.code === 0 && ra.stdout.split("\n")[0] === "true"],
      ["second session waited, then was refused", b.stdout === "false" && b.ms >= 700],
      ["exactly three runs recorded", recorded === "3"],
    ];
  },

  async "per-analyst limit holds under concurrent requests on different reports"() {
    await setup();
    const R2 = "d5000000-0000-4000-8000-0000000000d5";
    await sqlOk(`insert into public.scam_reports (id, analyst_id, title, description) values ('${R2}', '${U}', 'Second', 'Second');`);
    try {
      // Analyst limit 2 for this check: one run already used on R.
      const consume = (report) => `select public.consume_ai_extraction_quota('${report}', '${U}', 3, 600, 2, 3600) ->> 'allowed'`;
      await sqlOk(`${consume(R)};`);
      const a = sql(`begin; ${consume(R)}; select pg_sleep(1.5); commit;`);
      await sleep(400);
      const b = await timed(sql(`${consume(R2)};`));
      const ra = await a;
      return [
        ["session on report A allowed", ra.code === 0 && ra.stdout.split("\n")[0] === "true"],
        ["session on report B waited on the analyst lock, then was refused", b.stdout === "false" && b.ms >= 700],
      ];
    } finally {
      await sql(`delete from public.scam_reports where id = '${R2}';`);
    }
  },

  async "a normalization computed before a concurrent correction is rejected as stale"() {
    await setup();
    await sqlOk(
      `select public.record_ai_indicators('${R}', 'race-model', '[{"type":"phone_number","value":"+1 555 0147","confidence":0.9,"evidence_file_id":null}]');`,
    );
    const id = await sqlOk(`select id from public.indicators where report_id = '${R}';`);
    // Session A: the Analyst's correction holds the row; session B applies a result
    // computed from the old raw value meanwhile.
    const a = sql(`begin; select public.edit_indicator('${id}', '${U}', '+1 202 555 0147'); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(
      sql(`select public.apply_indicator_normalization('${id}', '+1 555 0147', null, 'phone_e164_libphonenumber_v1') ->> 'status';`),
    );
    await a;
    const row = await sqlOk(
      `select coalesce(normalized_value, '<null>') || '|' || normalization_rule || '|' || review_status from public.indicators where id = '${id}';`,
    );
    return [
      ["stale apply waited for the correction's lock", b.ms >= 700],
      ["stale apply was rejected", b.stdout === "stale"],
      ["corrected indicator left pending (not flagged by the stale result)", row === "<null>|pending_normalization|reviewed"],
    ];
  },

  async "concurrent recording of the same pair creates exactly one relationship"() {
    const { x, y } = await matchFixture();
    const call = `select public.record_relationship('${x}', '${R}', '${y}', '${R7}', 'exact_match', 1.0, null) ->> 'status'`;
    const a = sql(`begin; ${call}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${call};`));
    const ra = await a;
    const count = await sqlOk(`select count(*) from public.relationships where indicator_a_id = '${x}' and indicator_b_id = '${y}';`);
    return [
      ["first session created the relationship", ra.code === 0 && ra.stdout.split("\n")[0] === "created"],
      ["second session waited, then reported it as existing (no error)", b.code === 0 && b.stdout === "exists" && b.ms >= 700],
      ["exactly one row", count === "1"],
    ];
  },

  async "a correction in flight blocks recording; the pair is then rejected, never stored on the stale value"() {
    const { x, y } = await matchFixture();
    const a = sql(`begin; select public.edit_indicator('${y}', '${U}', 'https://other.example/'); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(
      sql(`select public.record_relationship('${x}', '${R}', '${y}', '${R7}', 'exact_match', 1.0, null) ->> 'reason';`),
    );
    await a;
    const count = await sqlOk(`select count(*) from public.relationships where indicator_b_id = '${y}';`);
    return [
      ["recording waited for the correction's lock", b.ms >= 700],
      ["recording rejected (value no longer normalized)", b.stdout === "not_normalized"],
      ["no relationship stored", count === "0"],
    ];
  },

  async "re-evaluation racing a correction never confirms a relationship on the old value"() {
    const { x, y } = await matchFixture();
    const rel = (await sqlOk(`select public.record_relationship('${x}', '${R}', '${y}', '${R7}', 'exact_match', 1.0, null) ->> 'relationship_id';`));
    // Session B evaluated the old (still committed) values; the correction is in flight.
    const a = sql(`begin; select public.edit_indicator('${y}', '${U}', 'https://other.example/'); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(
      sql(`select public.reevaluate_relationship('${rel}', 'https://novatrade.com/', 'https://novatrade.com/', false, null) ->> 'status';`),
    );
    await a;
    const again = await sqlOk(`select public.reevaluate_relationship('${rel}', 'https://novatrade.com/', null, false, null) ->> 'status';`);
    return [
      ["re-evaluation waited for the correction's lock", b.ms >= 700],
      ["re-evaluation reported the concurrent change instead of 'unchanged'", b.stdout === "changed"],
      ["re-evaluating the current values moves it to needs_review", again === "needs_review"],
    ];
  },

  async "concurrent corroboration recalculation is serialized and idempotent"() {
    const { x } = await corroborationFixture();
    const call = `select public.recalculate_indicator_corroboration('${x}') ->> 'status'`;
    const a = sql(`begin; ${call}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${call};`));
    const ra = await a;
    const audits = await sqlOk(`select count(*) from public.analyst_audit_log where target_id = '${x}' and action_type = 'indicator_corroborated';`);
    const rows = await sqlOk(`select count(*) from public.indicator_corroboration_evidence where indicator_id = '${x}';`);
    return [
      ["first session corroborated", ra.code === 0 && ra.stdout.split("\n")[0] === "corroborated"],
      ["second session waited, then found nothing to change", b.code === 0 && b.stdout === "unchanged" && b.ms >= 700],
      ["one audit entry, one independence row", audits === "1" && rows === "1"],
    ];
  },

  async "recalculation racing a dispute of its only support never keeps stale corroboration"() {
    const { x, rel } = await corroborationFixture();
    await sqlOk(`select public.recalculate_indicator_corroboration('${x}');`);
    const a = sql(`begin; select public.review_corroboration('relationships', '${rel}', '${U2}', 'disputed'); select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`select public.recalculate_indicator_corroboration('${x}') ->> 'status';`));
    await a;
    const level = await sqlOk(`select corroboration_level from public.indicators where id = '${x}';`);
    return [
      ["recalculation waited for the dispute's lock", b.ms >= 700],
      ["recalculation saw the committed dispute and downgraded", b.stdout === "downgraded"],
      ["indicator is unverified", level === "unverified"],
    ];
  },

  async "concurrent identical investigation report submissions create exactly one report"() {
    const { x } = await corroborationFixture();
    const summary = `[[report:${R}]] and [[report:${R7}]] share [[indicator:${x}]].`;
    const call = `select public.record_investigation_report('${U}', array['${R}', '${R7}']::uuid[], 'Race', '${summary}',
      array['${R}', '${R7}']::uuid[], array['${x}']::uuid[], 'Leads, not legal determinations.', 'm')`;
    const a = sql(`begin; ${call} ->> 'status'; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const b = await timed(sql(`${call} ->> 'status';`));
    const ra = await a;
    const count = await sqlOk(
      `select count(*) from public.investigation_reports r where exists (select 1 from public.investigation_report_sources s where s.investigation_report_id = r.id and s.scam_report_id = '${R}');`,
    );
    return [
      ["first session created the report", ra.code === 0 && ra.stdout.split("\n")[0] === "created"],
      ["second session waited, then received the existing report", b.code === 0 && b.stdout === "duplicate" && b.ms >= 700],
      ["exactly one report stored", count === "1"],
    ];
  },

  async "cleanup listing during and after finalization never lists the evidence"() {
    await setup();
    const { reservation_id: id, upload_path: path } = await reserve("a.txt");
    const { lease_id: lease } = await claim(id);
    // The verified copy already sits in the evidence bucket (old enough to pass the age filter).
    await sqlOk(`insert into storage.objects (bucket_id, name, created_at) values ('evidence', '${path}', now() - interval '2 hours');`);
    const listed = `select count(*) from public.list_evidence_orphans() n where n = '${path}';`;
    const a = sql(`begin; ${finalizeSql(id, lease)}; select pg_sleep(1.5); commit;`);
    await sleep(400);
    const during = await sql(listed); // finalize uncommitted: reservation still processing
    await a;
    const after = await sqlOk(listed); // committed: evidence_files row references the object
    return [
      ["not listed while finalization is in flight", during.stdout === "0"],
      ["not listed after finalization", after === "0"],
      ["reservation finalized", (await statusOf(id)) === "finalized"],
    ];
  },
};

async function runRaces() {
  let failed = 0;
  for (const [name, race] of Object.entries(races)) {
    console.log(`\n>>> race: ${name}`);
    try {
      for (const [label, ok] of await race()) {
        console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
        if (!ok) failed++;
      }
    } catch (error) {
      console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
      failed++;
    } finally {
      await sql(cleanup);
    }
  }
  if (failed) {
    console.error(`\n${failed} RACE CHECK(S) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nALL RACE CHECKS PASSED");
  }
}

if (process.argv.includes("--bootstrap-plain-postgres")) {
  runSqlFile(join(verifyDir, SHIM));
  for (const name of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    runSqlFile(join(migrationsDir, name));
  }
}

// --races-only skips the single-session SQL scripts (e.g. to re-run only the races).
if (!process.argv.includes("--races-only")) {
  for (const name of readdirSync(verifyDir)
    .filter((f) => f.endsWith(".sql") && f !== SHIM && !f.startsWith("_"))
    .sort()) {
    runSqlFile(join(verifyDir, name));
  }
}

await runRaces();
