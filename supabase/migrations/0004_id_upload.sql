-- 0004_id_upload.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001, 0002 and 0003 first.
--
-- Three functions for the ID upload. Each does its change AND its audit
-- events in one transaction, so there is never an ID without a log entry or
-- a log entry without an ID:
--   open_case         start a case (or return the one already open)
--   save_id_document  customer + ID + "id_uploaded" + "id_extracted"
--   abandon_case      "start over", only while nothing real is recorded
--
-- The shop is always looked up from the staff row, never passed in. They run
-- with the server key's own rights (no "security definer"): no extra power.
-- Error codes the app turns into messages:
--   MH001 not this person's open case    MH002 case has another customer
--   MH003 case already has payments or a decision

begin;

create or replace function public.open_case(p_staff_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_shop uuid;
  v_case uuid;
begin
  select s.shop_id into v_shop from public.staff s where s.id = p_staff_id;
  if v_shop is null then
    raise exception 'open_case: unknown staff member';
  end if;

  -- One open case per person. Pressing the button twice returns the same one.
  insert into public.cases (shop_id, opened_by) values (v_shop, p_staff_id)
    on conflict (opened_by) where status = 'open' do nothing
    returning id into v_case;
  if v_case is null then
    select c.id into strict v_case from public.cases c
      where c.opened_by = p_staff_id and c.status = 'open';
    return v_case;
  end if;

  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'case_id', v_case, 'actor', 'staff:' || p_staff_id, 'event', 'case_opened')));
  return v_case;
end;
$$;

create or replace function public.save_id_document(
  p_staff_id uuid,
  p_case_id uuid,
  p_document jsonb,         -- document_type, full_name, mrz_name, nationality...
  p_image_path text,
  p_image_key_version int,
  p_image_sha256 text,      -- of the encrypted file, so a swap can be proven
  p_scanner text,
  p_attempts int
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
  v_customer uuid;
  v_document uuid;
  v_actor text := 'staff:' || p_staff_id;
begin
  -- The lock makes two uploads to one case wait for each other.
  select * into v_case from public.cases c
    where c.id = p_case_id and c.opened_by = p_staff_id and c.status = 'open'
    for update;
  if not found then
    raise exception using errcode = 'MH001', message = 'save_id_document: not an open case of this staff member';
  end if;
  if p_image_path not like v_case.shop_id || '/' || v_case.id || '/%' then
    raise exception 'save_id_document: image path does not belong to this case';
  end if;
  if p_image_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'save_id_document: bad image hash';
  end if;

  -- Same nationality + document number in this shop = same customer.
  insert into public.customers (shop_id, nationality, document_number)
    values (v_case.shop_id, p_document ->> 'nationality', p_document ->> 'document_number')
    on conflict (shop_id, nationality, document_number) do nothing;
  select cu.id into strict v_customer from public.customers cu
    where cu.shop_id = v_case.shop_id
      and cu.nationality = p_document ->> 'nationality'
      and cu.document_number = p_document ->> 'document_number';

  if v_case.customer_id is null then
    update public.cases set customer_id = v_customer where id = v_case.id;
  elsif v_case.customer_id <> v_customer then
    raise exception using errcode = 'MH002', message = 'save_id_document: case already has another customer';
  end if;

  insert into public.id_documents (
    case_id, customer_id, document_type, full_name, mrz_name, nationality, date_of_birth,
    document_number, expiry_date, mrz_valid, image_path, image_key_version, extraction_model, uploaded_by)
  values (
    v_case.id, v_customer, p_document ->> 'document_type', p_document ->> 'full_name',
    p_document ->> 'mrz_name', p_document ->> 'nationality', (p_document ->> 'date_of_birth')::date,
    p_document ->> 'document_number', (p_document ->> 'expiry_date')::date,
    (p_document ->> 'mrz_valid')::boolean, p_image_path, p_image_key_version, p_scanner, p_staff_id)
  returning id into v_document;

  -- Ids and outcomes only: no name, birth date or document number in the log.
  perform public.append_audit(v_case.shop_id, jsonb_build_array(
    jsonb_build_object('case_id', v_case.id, 'actor', v_actor, 'event', 'id_uploaded',
      'data', jsonb_build_object('id_document_id', v_document, 'file_sha256', p_image_sha256)),
    jsonb_build_object('case_id', v_case.id, 'actor', 'system', 'event', 'id_extracted',
      'data', jsonb_build_object('id_document_id', v_document, 'customer_id', v_customer,
        'document_type', p_document ->> 'document_type', 'mrz_valid', (p_document ->> 'mrz_valid')::boolean,
        'scanner', p_scanner, 'attempts', p_attempts))));
  return v_document;
end;
$$;

create or replace function public.abandon_case(p_staff_id uuid, p_case_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_shop uuid;
begin
  select c.shop_id into v_shop from public.cases c
    where c.id = p_case_id and c.opened_by = p_staff_id and c.status = 'open'
    for update;
  if not found then
    raise exception using errcode = 'MH001', message = 'abandon_case: not an open case of this staff member';
  end if;
  -- Otherwise "start over" would be a way to walk away from a bad result.
  if exists (select 1 from public.payments p where p.case_id = p_case_id)
     or exists (select 1 from public.decisions d where d.case_id = p_case_id) then
    raise exception using errcode = 'MH003', message = 'abandon_case: case already has payments or a decision';
  end if;

  update public.cases set status = 'closed', closed_at = now() where id = p_case_id;
  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'case_id', p_case_id, 'actor', 'staff:' || p_staff_id, 'event', 'case_closed',
    'data', jsonb_build_object('reason', 'started_over'))));
end;
$$;

revoke all on function public.open_case(uuid) from public, anon, authenticated;
revoke all on function public.save_id_document(uuid, uuid, jsonb, text, int, text, text, int) from public, anon, authenticated;
revoke all on function public.abandon_case(uuid, uuid) from public, anon, authenticated;
grant execute on function public.open_case(uuid) to service_role;
grant execute on function public.save_id_document(uuid, uuid, jsonb, text, int, text, text, int) to service_role;
grant execute on function public.abandon_case(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Self-test, as the server key. Test rows are always rolled back. If
-- anything is wrong, the whole migration rolls back.
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
  shop uuid;
  ann uuid := gen_random_uuid();
  bob uuid := gen_random_uuid();
  case_1 uuid;
  case_2 uuid;
  path text;
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}';
  h text := repeat('a', 64);
  got text;
  n int;
begin
  foreach f in array array['public.open_case(uuid)', 'public.abandon_case(uuid, uuid)',
                           'public.save_id_document(uuid, uuid, jsonb, text, int, text, text, int)'] loop
    if not has_function_privilege('service_role', f, 'execute')
       or has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Self-test: wrong permissions on %', f;
    end if;
  end loop;

  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into auth.users (id, email) values (ann, 'selftest-ann@mihak.test'), (bob, 'selftest-bob@mihak.test');
    insert into public.staff (id, shop_id, display_name) values (ann, shop, 'Ann'), (bob, shop, 'Bob');
    set local role service_role;

    case_1 := public.open_case(ann);
    if public.open_case(ann) <> case_1 then
      raise exception 'Self-test: a second click opened a second case';
    end if;
    path := shop || '/' || case_1 || '/';

    perform public.save_id_document(ann, case_1, doc, path || '1.bin', 1, h, 'selftest', 1);
    perform public.save_id_document(ann, case_1, doc, path || '2.bin', 1, h, 'selftest', 1); -- same person again: fine
    select count(*) into n from public.customers c where c.shop_id = shop;
    if n <> 1 then
      raise exception 'Self-test: the same ID created % customers', n;
    end if;

    -- Each of these must be refused, and leave nothing behind.
    got := 'allowed';
    begin
      perform public.save_id_document(ann, case_1, doc || '{"document_number": "SELFTEST2"}', path || '3.bin', 1, h, 'selftest', 1);
    exception when sqlstate 'MH002' then got := 'refused';
    end;
    if got <> 'refused' then raise exception 'Self-test: a second customer was accepted'; end if;

    got := 'allowed';
    begin
      perform public.save_id_document(bob, case_1, doc, path || '3.bin', 1, h, 'selftest', 1);
    exception when sqlstate 'MH001' then got := 'refused';
    end;
    if got <> 'refused' then raise exception 'Self-test: another staff member could add an ID'; end if;

    got := 'allowed';
    begin
      perform public.save_id_document(ann, case_1, doc, 'elsewhere/3.bin', 1, h, 'selftest', 1);
    exception when raise_exception then got := 'refused';
    end;
    if got <> 'refused' then raise exception 'Self-test: a photo outside the case folder was accepted'; end if;

    select count(*) into n from public.customers c where c.shop_id = shop;
    if n <> 1 then raise exception 'Self-test: a refused ID left a customer behind'; end if;

    -- Start over works on this case, and not once a payment exists.
    perform public.abandon_case(ann, case_1);
    case_2 := public.open_case(ann);
    if case_2 = case_1 then raise exception 'Self-test: start over reused the old case'; end if;
    insert into public.payments (case_id, amount_fils, method, paid_at, recorded_by, source)
      values (case_2, 100, 'cash', now(), ann, 'dashboard');
    got := 'allowed';
    begin
      perform public.abandon_case(ann, case_2);
    exception when sqlstate 'MH003' then got := 'refused';
    end;
    if got <> 'refused' then raise exception 'Self-test: a case with a payment was abandoned'; end if;

    select string_agg(a.event, ' ' order by a.seq) into got from public.audit_log a where a.shop_id = shop;
    if got is distinct from 'case_opened id_uploaded id_extracted id_uploaded id_extracted case_closed case_opened' then
      raise exception 'Self-test: wrong audit trail: %', got;
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|1991') then
      raise exception 'Self-test: personal details in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  raise notice '0004 OK: cases open, IDs save together with their audit events, wrong ones are refused';
end;
$$;

commit;

-- Shown as the result when everything worked.
select '0004 OK: ID upload is ready' as result;
