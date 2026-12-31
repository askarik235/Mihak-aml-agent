-- 0012_login_limit.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 first. The app works before and after it.
--
-- Slows down password guessing, per visitor. Supabase has its own limit, but it
-- only sees our server's address: one stranger guessing passwords would stop
-- every shop from signing in. This one counts each visitor on their own.
--   login_attempts  one row per try: scrambled codes (HMAC) of the email and the
--                   internet address, never the real ones. Gone after a day.
--   allow_login     counts a try and says yes or no, in one step.

begin;

create table if not exists public.login_attempts (
  id        bigint generated always as identity primary key,
  email_key text not null check (email_key ~ '^[0-9a-f]{64}$'),
  ip_key    text not null check (ip_key ~ '^[0-9a-f]{64}$'),
  tried_at  timestamptz not null default clock_timestamp()
);
create index if not exists login_attempts_ip on public.login_attempts (ip_key, tried_at);
create index if not exists login_attempts_time on public.login_attempts (tried_at);
alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from public, anon, authenticated;

create or replace function public.allow_login(p_email_key text, p_ip_key text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ip int;
  v_both int;
begin
  -- One try at a time per address, so many at once can't slip past the count.
  perform pg_advisory_xact_lock(hashtextextended('mihak_login:' || p_ip_key, 0));
  delete from public.login_attempts a where a.tried_at < clock_timestamp() - interval '1 day';

  select count(*), count(*) filter (where a.email_key = p_email_key) into v_ip, v_both
    from public.login_attempts a
    where a.ip_key = p_ip_key and a.tried_at > clock_timestamp() - interval '15 minutes';
  -- Per login and address, never per login alone: otherwise a stranger could
  -- lock an officer out by typing wrong passwords for them. A refused try isn't
  -- counted, so the way in opens again by itself.
  if v_both >= 10 or v_ip >= 20 then
    return false;
  end if;
  insert into public.login_attempts (email_key, ip_key) values (p_email_key, p_ip_key);
  return true;
end;
$$;
revoke all on function public.allow_login(text, text) from public, anon, authenticated;
grant execute on function public.allow_login(text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Self-test: tries everything, then undoes it. Any failure stops the migration.
-- ---------------------------------------------------------------------------
do $$
declare
  ann text := repeat('a', 64);
  bob text := repeat('b', 64);
  home text := repeat('1', 64);
  away text := repeat('2', 64);
begin
  begin
    for i in 1 .. 10 loop
      if not public.allow_login(ann, home) then raise exception 'Self-test: refused try %', i; end if;
    end loop;
    if public.allow_login(ann, home) then raise exception 'Self-test: an 11th try was allowed'; end if;
    if not public.allow_login(ann, away) then raise exception 'Self-test: locked out from another address'; end if;
    for i in 1 .. 10 loop
      if not public.allow_login(bob, home) then raise exception 'Self-test: refused another person at try %', i; end if;
    end loop;
    if public.allow_login(repeat('c', 64), home) then raise exception 'Self-test: a 21st try from one address was allowed'; end if;

    update public.login_attempts set tried_at = tried_at - interval '16 minutes' where ip_key = home;
    if not public.allow_login(ann, home) then raise exception 'Self-test: still refused after 16 minutes'; end if;
    update public.login_attempts set tried_at = tried_at - interval '2 days' where ip_key = home;
    perform public.allow_login(ann, away);
    if exists (select 1 from public.login_attempts where ip_key = home) then raise exception 'Self-test: old tries are kept'; end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if has_function_privilege('anon', 'public.allow_login(text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.allow_login(text, text)', 'execute')
     or has_table_privilege('anon', 'public.login_attempts', 'select')
     or has_table_privilege('authenticated', 'public.login_attempts', 'delete') then
    raise exception 'Self-test: the browser key can reach the login limit';
  end if;
  raise notice '0012 OK: password guessing is limited';
end;
$$;

commit;

select '0012 OK: 10 tries per login and 20 per address in 15 minutes' as result;
