-- 0001_lockdown.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again (idempotent).
--
-- Why: Mihak only talks to Postgres from the server, with the secret key.
-- The browser-facing API roles (anon, authenticated) should see nothing in
-- `public` unless a later migration grants it on purpose. Supabase's default
-- is the opposite: new tables are granted to those roles, and tables created
-- with SQL do not get Row Level Security switched on.

begin;

-- 1. Take away what anon/authenticated can already reach in `public`.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

-- 2. Stop future objects created by `postgres` (the SQL Editor's role) from
--    being granted to them automatically.
alter default privileges for role postgres in schema public
  revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, public;

-- 3. Switch on RLS for every new table in `public`, automatically, so a
--    forgotten `enable row level security` can never leave a table open.
--    Lives in a `private` schema so the Data API never exposes it.
create schema if not exists private;
revoke all on schema private from anon, authenticated, public;

create or replace function private.enable_rls_on_new_tables()
returns event_trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  cmd record;
begin
  for cmd in
    select * from pg_event_trigger_ddl_commands()
    where object_type = 'table' and schema_name = 'public'
  loop
    -- object_identity is already schema-qualified and quoted.
    execute format('alter table %s enable row level security', cmd.object_identity);
  end loop;
end;
$$;

drop event trigger if exists enable_rls_on_new_tables;
create event trigger enable_rls_on_new_tables
  on ddl_command_end
  when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  execute function private.enable_rls_on_new_tables();

-- 4. Self-test: a fresh table must have RLS on and no anon access.
--    If either check fails, the whole migration rolls back with an error.
do $$
begin
  create table public._lockdown_selftest (id int);

  if not (select relrowsecurity from pg_class
          where oid = 'public._lockdown_selftest'::regclass) then
    raise exception 'Lockdown failed: RLS was not enabled on a new table';
  end if;

  if has_table_privilege('anon', 'public._lockdown_selftest', 'select') then
    raise exception 'Lockdown failed: anon can still read new tables';
  end if;

  drop table public._lockdown_selftest;
  raise notice 'Lockdown OK: new tables get RLS and no anon access';
end;
$$;

commit;
