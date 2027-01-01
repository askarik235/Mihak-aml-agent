-- 0013_close_rls_helper.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again (idempotent).
--
-- Why: Supabase's own helper public.rls_auto_enable() switches on Row Level
-- Security for new tables. It may be called by everyone, so the Security
-- Advisor warns about it. 0001 took the right away from anon and
-- authenticated, but not from PUBLIC, which both of them belong to.
-- A call from outside only gives an error, because Postgres runs such a
-- function only as an event trigger. This closes it anyway.
-- The helper keeps working: Postgres does not ask for this right when an
-- event trigger fires.

begin;

do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- Self-test: nobody from outside may call it, and new tables still get RLS.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null
     and (has_function_privilege('anon', 'public.rls_auto_enable()', 'execute')
       or has_function_privilege('authenticated', 'public.rls_auto_enable()', 'execute')) then
    raise exception '0013 failed: rls_auto_enable() can still be called from outside';
  end if;

  create table public.zz_0013_test (id int);
  if not (select relrowsecurity from pg_class where oid = 'public.zz_0013_test'::regclass) then
    raise exception '0013 failed: a new table did not get Row Level Security';
  end if;
  drop table public.zz_0013_test;
end $$;

commit;

select '0013 OK: the helper is closed, and new tables still get Row Level Security' as result;
