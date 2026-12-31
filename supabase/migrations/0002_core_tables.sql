-- 0002_core_tables.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001_lockdown.sql first.
--
-- Mihak's memory: shops, staff, customers, cases, payments, ID documents,
-- screenings, decisions, reviews and reports. Design rule: facts an
-- inspector relies on cannot be rewritten afterwards, not even by our own
-- server code. Re-running checks adds new rows; the newest counts.
--
-- Access: only the server's secret key (service_role). RLS is switched on
-- for every table by 0001's event trigger and there are no policies, so the
-- browser roles (anon, authenticated) see nothing.
-- Value lists are CHECK constraints, not enum types: easier to change.

begin;

-- ---------------------------------------------------------------------------
-- Guard functions (in `private`, which the Data API never exposes)
-- ---------------------------------------------------------------------------

-- For rows that must never change: screenings, decisions, reviews...
create or replace function private.forbid_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% on %.% is not allowed: this record is permanent',
    tg_op, tg_table_schema, tg_table_name;
end;
$$;

-- Cases: only status/closed_at may change, customer_id may be set once,
-- and a closed case stays closed.
create or replace function private.guard_cases()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a case is not allowed';
  end if;
  if old.status = 'closed' then
    raise exception 'A closed case cannot be changed';
  end if;
  if old.customer_id is not null and new.customer_id is distinct from old.customer_id then
    raise exception 'A case''s customer cannot be changed once set';
  end if;
  if (to_jsonb(new) - array['status', 'closed_at', 'customer_id'])
     <> (to_jsonb(old) - array['status', 'closed_at', 'customer_id']) then
    raise exception 'Only status, closed_at and customer_id of a case may change';
  end if;
  return new;
end;
$$;

-- Payments: never edited or deleted, only voided once (with a reason).
create or replace function private.guard_payments()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a payment is not allowed: void it with a reason';
  end if;
  if old.voided_at is not null then
    raise exception 'This payment is already voided';
  end if;
  if (to_jsonb(new) - array['voided_at', 'voided_by', 'void_reason'])
     <> (to_jsonb(old) - array['voided_at', 'voided_by', 'void_reason']) then
    raise exception 'A payment cannot be edited: void it and record a new one';
  end if;
  return new;
end;
$$;

-- Reports: the draft may be refreshed until it is submitted, then frozen.
create or replace function private.guard_reports()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a report is not allowed';
  end if;
  if old.status = 'SUBMITTED' then
    raise exception 'A submitted report cannot be changed';
  end if;
  if (to_jsonb(new) - array['draft', 'status', 'submitted_at', 'submitted_by', 'goaml_reference'])
     <> (to_jsonb(old) - array['draft', 'status', 'submitted_at', 'submitted_by', 'goaml_reference']) then
    raise exception 'Only the draft and submission details of a report may change';
  end if;
  return new;
end;
$$;

-- Reviews: only a compliance officer of the case's own shop may review.
create or replace function private.check_reviewer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.staff s
    join public.cases c on c.shop_id = s.shop_id
    where s.id = new.reviewer_id
      and s.role = 'compliance_officer'
      and c.id = new.case_id
  ) then
    raise exception 'Only a compliance officer of this shop can review this case';
  end if;
  return new;
end;
$$;

revoke all on all functions in schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.shops (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 2 and 120),
  created_at  timestamptz not null default now()
);

-- One row per staff login; id is the Supabase Auth user id. It is also the
-- external_client_id our backend gives Napster for voice sessions.
create table if not exists public.staff (
  id            uuid primary key references auth.users (id) on delete restrict,
  shop_id       uuid not null references public.shops (id),
  display_name  text not null check (length(trim(display_name)) between 1 and 80),
  role          text not null default 'staff' check (role in ('staff', 'compliance_officer')),
  created_at    timestamptz not null default now(),
  unique (id, shop_id) -- lets other tables check "same shop" with a foreign key
);

-- "Same customer" = same document number + nationality (docs/TOOLS.md 2.3).
-- Needed because linked cash payments can span several cases.
create table if not exists public.customers (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid not null references public.shops (id),
  nationality      text not null check (nationality ~ '^[A-Z]{3}$'),   -- ISO alpha-3
  document_number  text not null check (document_number ~ '^[A-Z0-9]{3,20}$'), -- cleaned
  created_at       timestamptz not null default now(),
  unique (shop_id, nationality, document_number),
  unique (id, shop_id)
);

create table if not exists public.cases (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id),
  opened_by    uuid not null,
  customer_id  uuid, -- empty until the ID is uploaded
  status       text not null default 'open' check (status in ('open', 'closed')),
  opened_at    timestamptz not null default now(),
  closed_at    timestamptz,
  check ((status = 'closed') = (closed_at is not null)),
  -- The opener and the customer must belong to the case's own shop.
  foreign key (opened_by, shop_id) references public.staff (id, shop_id),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id)
);
-- One open case per staff member: makes "add to my open case" unambiguous.
create unique index if not exists cases_one_open_per_staff
  on public.cases (opened_by) where status = 'open';
create index if not exists cases_shop_status on public.cases (shop_id, status);
create index if not exists cases_customer on public.cases (customer_id);

create table if not exists public.payments (
  id           uuid primary key default gen_random_uuid(),
  case_id      uuid not null references public.cases (id),
  -- Whole fils (1/100 AED), like the cash rule: no rounding at the 55k line.
  amount_fils  bigint not null check (amount_fils > 0 and amount_fils <= 1000000000), -- max AED 10m
  method       text not null check (method in ('cash', 'card', 'transfer', 'other')),
  paid_at      timestamptz not null,
  recorded_by  uuid not null references public.staff (id),
  source       text not null check (source in ('voice', 'dashboard')),
  created_at   timestamptz not null default now(),
  voided_at    timestamptz,
  voided_by    uuid references public.staff (id),
  void_reason  text,
  check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and length(trim(void_reason)) >= 5)
  )
);
create index if not exists payments_case_paid on public.payments (case_id, paid_at);

-- Only readable documents get a row; an unreadable upload is recorded in the
-- audit log. The image itself is encrypted by our server before upload.
create table if not exists public.id_documents (
  id                 uuid primary key default gen_random_uuid(),
  case_id            uuid not null references public.cases (id),
  customer_id        uuid not null references public.customers (id),
  document_type      text not null check (document_type in ('passport', 'emirates_id')),
  full_name          text not null check (length(trim(full_name)) between 1 and 200),
  mrz_name           text,
  nationality        text not null check (nationality ~ '^[A-Z]{3}$'),
  date_of_birth      date not null,
  document_number    text not null check (document_number ~ '^[A-Z0-9]{3,20}$'),
  expiry_date        date not null,
  mrz_valid          boolean, -- null = this document has no MRZ
  image_path         text not null, -- object path in the id-images bucket
  image_key_version  int not null check (image_key_version > 0),
  extraction_model   text not null,
  uploaded_by        uuid not null references public.staff (id),
  created_at         timestamptz not null default now()
);
create index if not exists id_documents_case on public.id_documents (case_id);

create table if not exists public.screenings (
  id              uuid primary key default gen_random_uuid(),
  case_id         uuid not null references public.cases (id),
  id_document_id  uuid not null references public.id_documents (id),
  outcome         text not null check (outcome in ('CLEAR', 'POSSIBLE_MATCH', 'MATCH')),
  list_versions   jsonb not null,
  candidates      jsonb not null, -- top 3 with score breakdown (ScreeningResult)
  screened_at     timestamptz not null default now()
);
create index if not exists screenings_case on public.screenings (case_id);

create table if not exists public.decisions (
  id               uuid primary key default gen_random_uuid(),
  case_id          uuid not null references public.cases (id),
  id_document_id   uuid references public.id_documents (id), -- null = ID unreadable
  screening_id     uuid references public.screenings (id),   -- null = NOT_SCREENED
  cdd              text not null check (cdd in ('OK', 'ID_UNREADABLE', 'MRZ_MISMATCH', 'ID_EXPIRED')),
  screening        text not null check (screening in ('CLEAR', 'POSSIBLE_MATCH', 'MATCH', 'NOT_SCREENED')),
  report           text not null check (report in ('NOT_REQUIRED', 'DPMSR_REQUIRED')),
  action           text not null check (action in ('STOP_AND_ESCALATE', 'PAUSE_FOR_REVIEW', 'NEED_DOCUMENT', 'PROCEED')),
  reasons          text[] not null,
  unverified       text[] not null,
  report_due_date  date,
  rule_result      jsonb not null, -- the cash-rule result this decision used
  decided_at       timestamptz not null default now(),
  check ((report = 'DPMSR_REQUIRED') = (report_due_date is not null)),
  check ((screening = 'NOT_SCREENED') = (screening_id is null))
);
create index if not exists decisions_case_time on public.decisions (case_id, decided_at desc);

create table if not exists public.reviews (
  id             uuid primary key default gen_random_uuid(),
  case_id        uuid not null references public.cases (id),
  decision_id    uuid not null references public.decisions (id),
  reviewer_id    uuid not null references public.staff (id),
  disposition    text not null check (disposition in ('CLEARED', 'ESCALATED')),
  reason         text not null check (length(trim(reason)) >= 10),
  ai_draft_used  boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists reviews_case on public.reviews (case_id);

create table if not exists public.reports (
  id               uuid primary key default gen_random_uuid(),
  case_id          uuid not null references public.cases (id),
  report_type      text not null default 'DPMSR' check (report_type in ('DPMSR')),
  status           text not null default 'DRAFT' check (status in ('DRAFT', 'SUBMITTED')),
  draft            jsonb not null,
  due_date         date not null,
  created_at       timestamptz not null default now(),
  submitted_at     timestamptz,
  submitted_by     uuid references public.staff (id),
  goaml_reference  text,
  unique (case_id, report_type),
  check (
    (status = 'DRAFT' and submitted_at is null and submitted_by is null and goaml_reference is null)
    or (status = 'SUBMITTED' and submitted_at is not null and submitted_by is not null
        and length(trim(goaml_reference)) >= 3)
  )
);
create index if not exists reports_status_due on public.reports (status, due_date);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  -- Permanent records: no UPDATE, DELETE or TRUNCATE, ever.
  foreach t in array array['customers', 'id_documents', 'screenings', 'decisions', 'reviews'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_permanent', t);
    execute format(
      'create trigger %I before update or delete on public.%I
         for each row execute function private.forbid_change()', t || '_permanent', t);
  end loop;

  -- Nothing here is ever truncated (5-year record keeping).
  foreach t in array array['shops', 'staff', 'customers', 'cases', 'payments', 'id_documents',
                           'screenings', 'decisions', 'reviews', 'reports'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format(
      'create trigger %I before truncate on public.%I
         for each statement execute function private.forbid_change()', t || '_no_truncate', t);
  end loop;
end;
$$;

drop trigger if exists cases_guard on public.cases;
create trigger cases_guard before update or delete on public.cases
  for each row execute function private.guard_cases();

drop trigger if exists payments_guard on public.payments;
create trigger payments_guard before update or delete on public.payments
  for each row execute function private.guard_payments();

drop trigger if exists reports_guard on public.reports;
create trigger reports_guard before update or delete on public.reports
  for each row execute function private.guard_reports();

drop trigger if exists reviews_check_reviewer on public.reviews;
create trigger reviews_check_reviewer before insert on public.reviews
  for each row execute function private.check_reviewer();

-- ---------------------------------------------------------------------------
-- Storage: private bucket for ID images
-- ---------------------------------------------------------------------------
-- Our server encrypts every image (AES-256-GCM) before uploading it, so the
-- bucket only ever holds encrypted bytes. Allowing ONLY octet-stream means a
-- plain, unencrypted image upload is refused by storage itself.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('id-images', 'id-images', false, 10485760, array['application/octet-stream'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Self-test: if anything is wrong, the whole migration rolls back.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  test_shop uuid;
  test_customer uuid;
  blocked boolean := false;
begin
  foreach t in array array['shops', 'staff', 'customers', 'cases', 'payments', 'id_documents',
                           'screenings', 'decisions', 'reviews', 'reports'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'Self-test: RLS is off on %', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'select') then
      raise exception 'Self-test: browser roles can read %', t;
    end if;
    -- (checked one by one: a comma list is true if ANY privilege is held)
    if not has_table_privilege('service_role', 'public.' || t, 'select')
       or not has_table_privilege('service_role', 'public.' || t, 'insert') then
      raise exception 'Self-test: the server key cannot use %', t;
    end if;
  end loop;

  if (select public from storage.buckets where id = 'id-images') is distinct from false then
    raise exception 'Self-test: id-images bucket is missing or public';
  end if;

  -- A permanent record must refuse an update. Test rows live in a
  -- sub-block that is always rolled back, so nothing is left behind.
  begin
    insert into public.shops (name) values ('selftest') returning id into test_shop;
    insert into public.customers (shop_id, nationality, document_number)
      values (test_shop, 'UTO', 'SELFTEST1') returning id into test_customer;
    begin
      update public.customers set document_number = 'SELFTEST2' where id = test_customer;
    exception when raise_exception then
      blocked := true;
    end;
    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;
  if not blocked then
    raise exception 'Self-test: a permanent record could be updated';
  end if;

  raise notice '0002 OK: 10 tables locked down, permanent records guarded, private bucket ready';
end;
$$;

commit;
