-- 0003_audit_log.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 and 0002 first.
--
-- The audit log an inspector sees: every step on a case, in order, with
-- proof nobody edited it afterwards. Each shop has its own hash chain:
--   hash = sha256(this row's content + previous row's hash)
-- so changing, removing or inserting a row in the middle breaks every hash
-- after it, and verify_audit_chain() points at the first broken row.
--
-- Enforced by Postgres, not by convention:
--   * Nobody can INSERT/UPDATE/DELETE/TRUNCATE the table directly, not even
--     the server key. The only way in is append_audit() (= appendAudit()).
--   * A trigger rejects edits as a second layer.
-- Limit: a database owner could recompute the whole chain. Production fix:
-- copy the latest hash outside the database regularly (anchoring).

begin;

create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  shop_id     uuid not null references public.shops (id),
  seq         bigint not null check (seq > 0), -- 1, 2, 3... per shop, no gaps
  case_id     uuid references public.cases (id),
  actor       text not null check (
                actor ~ '^(staff:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|agent|system)$'),
  event       text not null check (event in (
                'case_opened', 'payment_recorded', 'payment_voided',
                'id_uploaded', 'id_extracted', 'id_unreadable',
                'rule_checked', 'screened', 'decided', 'report_drafted',
                'review_recorded', 'report_marked_submitted', 'case_closed',
                'ai_output')),
  -- Ids and outcomes only: never ID images, never secrets.
  data        jsonb not null default '{}'::jsonb
                check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 8192),
  created_at  timestamptz not null,
  prev_hash   text not null check (prev_hash ~ '^[0-9a-f]{64}$'),
  hash        text not null unique check (hash ~ '^[0-9a-f]{64}$'),
  unique (shop_id, seq)
);
create index if not exists audit_log_case on public.audit_log (case_id, seq);

-- What gets hashed. jsonb prints keys in a fixed order, and the time is
-- written out in UTC, so the same row always gives the same text no matter
-- the session's settings.
create or replace function private.audit_row_hash(
  p_shop_id uuid, p_seq bigint, p_case_id uuid, p_actor text, p_event text,
  p_data jsonb, p_created_at timestamptz, p_prev_hash text
) returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'shop_id', p_shop_id,
    'seq', p_seq,
    'case_id', p_case_id,
    'actor', p_actor,
    'event', p_event,
    'data', p_data,
    'created_at', to_char(p_created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'prev_hash', p_prev_hash
  )::text, 'UTF8')), 'hex');
$$;

-- The only writer. Appends 1-50 events for one shop in order, in one
-- transaction, and returns the new head of the chain.
create or replace function public.append_audit(p_shop_id uuid, p_events jsonb)
returns table (seq bigint, hash text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  e jsonb;
  v_seq bigint;
  v_prev text;
  v_case uuid;
  v_data jsonb;
  v_time timestamptz;
  v_hash text;
begin
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) not between 1 and 50 then
    raise exception 'append_audit: events must be an array of 1 to 50 items';
  end if;
  if not exists (select 1 from public.shops s where s.id = p_shop_id) then
    raise exception 'append_audit: unknown shop';
  end if;

  -- One writer per shop chain at a time, so two requests can't both build
  -- on the same last hash and split the chain. Released at commit.
  perform pg_advisory_xact_lock(hashtextextended('mihak_audit:' || p_shop_id::text, 0));

  select a.seq, a.hash into v_seq, v_prev
  from public.audit_log a
  where a.shop_id = p_shop_id
  order by a.seq desc
  limit 1;
  v_seq := coalesce(v_seq, 0);
  v_prev := coalesce(v_prev, repeat('0', 64)); -- the first row links to zeros

  for e in select value from jsonb_array_elements(p_events) loop
    v_case := nullif(e ->> 'case_id', '')::uuid;
    if v_case is not null and not exists (
      select 1 from public.cases c where c.id = v_case and c.shop_id = p_shop_id
    ) then
      raise exception 'append_audit: case does not belong to this shop';
    end if;

    v_seq := v_seq + 1;
    v_data := coalesce(e -> 'data', '{}'::jsonb);
    v_time := clock_timestamp();
    v_hash := private.audit_row_hash(p_shop_id, v_seq, v_case, e ->> 'actor', e ->> 'event',
                                     v_data, v_time, v_prev);

    insert into public.audit_log (shop_id, seq, case_id, actor, event, data, created_at, prev_hash, hash)
    values (p_shop_id, v_seq, v_case, e ->> 'actor', e ->> 'event', v_data, v_time, v_prev, v_hash);

    v_prev := v_hash;
  end loop;

  return query select v_seq, v_prev;
end;
$$;

-- Recomputes every hash of a shop's chain in order. Read-only.
create or replace function public.verify_audit_chain(p_shop_id uuid)
returns table (ok boolean, events bigint, first_bad_seq bigint, head_hash text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.audit_log%rowtype;
  v_expected_seq bigint := 0;
  v_prev text := repeat('0', 64);
begin
  for r in select * from public.audit_log a where a.shop_id = p_shop_id order by a.seq loop
    v_expected_seq := v_expected_seq + 1;
    if r.seq <> v_expected_seq
       or r.prev_hash <> v_prev
       or r.hash <> private.audit_row_hash(r.shop_id, r.seq, r.case_id, r.actor, r.event,
                                           r.data, r.created_at, r.prev_hash) then
      return query select false, v_expected_seq - 1, r.seq, v_prev;
      return;
    end if;
    v_prev := r.hash;
  end loop;
  return query select true, v_expected_seq, null::bigint,
    case when v_expected_seq = 0 then null else v_prev end;
end;
$$;

-- Permissions: the server key may read the log and call the two functions.
-- It may NOT write rows directly (Supabase grants it everything by default).
revoke all on public.audit_log from public, anon, authenticated, service_role;
grant select on public.audit_log to service_role;
revoke all on function public.append_audit(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.verify_audit_chain(uuid) from public, anon, authenticated;
revoke all on function private.audit_row_hash(uuid, bigint, uuid, text, text, jsonb, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.append_audit(uuid, jsonb) to service_role;
grant execute on function public.verify_audit_chain(uuid) to service_role;

-- Second layer: no edits, deletes or truncates, whoever asks.
drop trigger if exists audit_log_permanent on public.audit_log;
create trigger audit_log_permanent before update or delete on public.audit_log
  for each row execute function private.forbid_change();
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function private.forbid_change();

-- ---------------------------------------------------------------------------
-- Self-test: if anything is wrong, the whole migration rolls back.
-- ---------------------------------------------------------------------------
do $$
declare
  test_shop uuid;
  chain_ok boolean;
  chain_events bigint;
  edit_blocked boolean := false;
  tamper_found_at bigint;
begin
  -- Permissions
  if not has_table_privilege('service_role', 'public.audit_log', 'select') then
    raise exception 'Self-test: the server key cannot read audit_log';
  end if;
  if has_table_privilege('service_role', 'public.audit_log', 'insert')
     or has_table_privilege('service_role', 'public.audit_log', 'update')
     or has_table_privilege('service_role', 'public.audit_log', 'delete')
     or has_table_privilege('service_role', 'public.audit_log', 'truncate') then
    raise exception 'Self-test: the server key can write audit_log directly';
  end if;
  if has_table_privilege('anon', 'public.audit_log', 'select')
     or has_table_privilege('authenticated', 'public.audit_log', 'select') then
    raise exception 'Self-test: browser roles can read audit_log';
  end if;
  if not has_function_privilege('service_role', 'public.append_audit(uuid, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.append_audit(uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.append_audit(uuid, jsonb)', 'execute') then
    raise exception 'Self-test: wrong permissions on append_audit';
  end if;

  -- Chain behaviour, on test rows that are always rolled back.
  begin
    insert into public.shops (name) values ('selftest') returning id into test_shop;
    perform public.append_audit(test_shop, '[
      {"actor": "system", "event": "case_opened", "data": {"n": 1}},
      {"actor": "agent", "event": "payment_recorded", "data": {"amount_fils": 3000000}}
    ]'::jsonb);
    perform public.append_audit(test_shop, '[{"actor": "system", "event": "case_closed"}]'::jsonb);

    select c.ok, c.events into chain_ok, chain_events from public.verify_audit_chain(test_shop) c;
    if not chain_ok or chain_events <> 3 then
      raise exception 'Self-test: a fresh 3-event chain did not verify';
    end if;

    begin
      update public.audit_log set data = '{"n": 2}' where shop_id = test_shop and seq = 1;
    exception when raise_exception then
      edit_blocked := true;
    end;

    -- Simulate an attacker who got past the trigger: change event 2.
    alter table public.audit_log disable trigger audit_log_permanent;
    update public.audit_log set data = '{"amount_fils": 1500000}' where shop_id = test_shop and seq = 2;
    alter table public.audit_log enable trigger audit_log_permanent;
    select c.first_bad_seq into tamper_found_at from public.verify_audit_chain(test_shop) c;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if not edit_blocked then
    raise exception 'Self-test: an audit row could be edited';
  end if;
  if tamper_found_at is distinct from 2 then
    raise exception 'Self-test: tampering with event 2 was not detected (got %)', tamper_found_at;
  end if;

  raise notice '0003 OK: audit log append-only, chain verifies, tampering detected at seq 2';
end;
$$;

commit;
