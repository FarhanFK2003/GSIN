-- Shared assertion helpers for the GSIN verification scripts. Included with \ir inside each
-- script's transaction, so everything here is dropped by that script's ROLLBACK.

create schema gsin_test;
grant usage on schema gsin_test to anon, authenticated, service_role;

create function gsin_test.expect_error(
  label text, stmt text, expected_state text, expected_message text default null
) returns void language plpgsql as $$
declare
  st  text;
  msg text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st <> expected_state then
      raise exception 'FAIL %: expected SQLSTATE %, got % (%)', label, expected_state, st, msg;
    end if;
    if expected_message is not null and position(expected_message in msg) = 0 then
      raise exception 'FAIL %: expected message containing "%", got "%"', label, expected_message, msg;
    end if;
    raise notice 'PASS %', label;
    return;
  end;
  raise exception 'FAIL %: statement succeeded, expected SQLSTATE %', label, expected_state;
end;
$$;

create function gsin_test.expect_ok(label text, stmt text) returns void language plpgsql as $$
declare
  st  text;
  msg text;
begin
  execute stmt;
  raise notice 'PASS %', label;
exception when others then
  get stacked diagnostics st = returned_sqlstate, msg = message_text;
  raise exception 'FAIL %: unexpected error % (%)', label, st, msg;
end;
$$;

create function gsin_test.expect_value(label text, query text, expected text) returns void
language plpgsql as $$
declare
  actual text;
begin
  execute query into actual;
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, coalesce(expected, 'NULL'), coalesce(actual, 'NULL');
  end if;
  raise notice 'PASS %', label;
end;
$$;

grant execute on all functions in schema gsin_test to anon, authenticated, service_role;
