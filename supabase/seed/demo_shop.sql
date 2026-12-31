-- demo_shop.sql: one synthetic demo shop. Run after 0002 (SQL Editor).
-- Safe to run again. Staff rows come with the login step: they need real
-- Supabase Auth users.
insert into public.shops (id, name)
values ('00000000-0000-4000-8000-000000000001', 'Demo Gold Souk Shop (synthetic)')
on conflict (id) do nothing;
