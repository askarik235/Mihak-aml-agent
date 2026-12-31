-- demo_staff.sql: links the two demo login accounts to the demo shop.
-- Run in the SQL Editor AFTER creating these users yourself in
-- Authentication > Users > Add user (tick "Auto Confirm User"):
--   cashier@mihak.test   (you choose the password)
--   officer@mihak.test   (you choose the password)
-- .test addresses are reserved and receive no email, and keep personal
-- emails out of this repo. Safe to run again.

insert into public.staff (id, shop_id, display_name, role)
select u.id, '00000000-0000-4000-8000-000000000001', v.display_name, v.role
from (values
  ('cashier@mihak.test', 'Rashid', 'staff'),
  ('officer@mihak.test', 'Fatima', 'compliance_officer')
) as v (email, display_name, role)
join auth.users u on lower(u.email) = v.email
on conflict (id) do update
  set display_name = excluded.display_name,
      role = excluded.role;

-- Shows what is linked now: expect 2 rows. Fewer = a user wasn't created yet.
select s.display_name, s.role, u.email
from public.staff s
join auth.users u on u.id = s.id
order by s.role;
