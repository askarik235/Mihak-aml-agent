-- 0009_same_person.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0008 first. Works with the app version before it.
--
-- One person can use two passports, and Mihak counts cash per passport. The AI
-- can point at such a pair, but only a compliance officer can say "same person".
-- From then on the cash of both passports is counted together, by the same code
-- as always, so the cash report follows by itself.
--   customer_links       every answer, kept forever; the newest one per pair counts
--   answer_same_person   the officer's answer: yes, no, or a correction later
-- A changed link makes the last check of an open sale out of date (MH006): it
-- must be counted again, which the officer may now do too (may_check).
-- The AI has no way in here: it can't link customers and can't undo a link.

begin;

create table if not exists public.customer_links (
  id           bigint generated always as identity primary key,
  shop_id      uuid not null references public.shops (id),
  customer_a   uuid not null,
  customer_b   uuid not null,
  same_person  boolean not null,
  case_id      uuid not null references public.cases (id), -- the sale the officer was looking at
  answered_by  uuid not null,
  answered_at  timestamptz not null default clock_timestamp(),
  check (customer_a < customer_b), -- each pair is stored one way round
  -- Both customers and the officer belong to the same shop.
  constraint customer_links_a_fk foreign key (customer_a, shop_id) references public.customers (id, shop_id),
  constraint customer_links_b_fk foreign key (customer_b, shop_id) references public.customers (id, shop_id),
  constraint customer_links_staff_fk foreign key (answered_by, shop_id) references public.staff (id, shop_id)
);
create index if not exists customer_links_pair on public.customer_links (customer_a, customer_b, id desc);
create index if not exists customer_links_b on public.customer_links (customer_b);
alter table public.customer_links enable row level security;
revoke all on public.customer_links from anon, authenticated;

drop trigger if exists customer_links_guard on public.customer_links;
create trigger customer_links_guard before update or delete or truncate on public.customer_links
  for each statement execute function private.forbid_change();

-- One new audit event: the officer answered.
alter table public.audit_log drop constraint if exists audit_log_event_check;
alter table public.audit_log add constraint audit_log_event_check check (event in (
  'case_opened', 'payment_recorded', 'payment_voided',
  'id_uploaded', 'id_extracted', 'id_unreadable',
  'rule_checked', 'screened', 'decided', 'report_drafted',
  'review_recorded', 'report_marked_submitted', 'case_closed',
  'ai_output', 'alert_sent', 'question_answered', 'same_person_answered'));

-- ---------------------------------------------------------------------------
-- Who is one person
-- ---------------------------------------------------------------------------

-- The newest answer about a pair: true, false, or null if nobody was asked.
create or replace function private.link_answer(p_one uuid, p_other uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select l.same_person from public.customer_links l
  where l.customer_a = least(p_one, p_other) and l.customer_b = greatest(p_one, p_other)
  order by l.id desc limit 1;
$$;

-- This customer and everyone confirmed to be the same person, also through a
-- third passport (A = B and B = C, so A = C).
create or replace function private.same_person(p_customer uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  with recursive pairs as (
    select distinct on (l.customer_a, l.customer_b) l.customer_a, l.customer_b, l.same_person
    from public.customer_links l
    where l.shop_id = (select cu.shop_id from public.customers cu where cu.id = p_customer)
    order by l.customer_a, l.customer_b, l.id desc
  ), person(id) as (
    select p_customer where p_customer is not null
    union
    select case when x.customer_a = person.id then x.customer_b else x.customer_a end
    from person join pairs x on x.same_person and person.id in (x.customer_a, x.customer_b)
  )
  select id from person;
$$;

-- Who may run the checks on a sale: the person who opened it, or a compliance
-- officer of its shop (after they linked two passports).
create or replace function private.may_check(p_staff_id uuid, p_case public.cases)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_case.opened_by = p_staff_id or exists (
    select 1 from public.staff s
    where s.id = p_staff_id and s.shop_id = p_case.shop_id and s.role = 'compliance_officer');
$$;

create or replace function private.lock_case_to_check(p_staff_id uuid, p_case_id uuid)
returns public.cases
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
begin
  select * into v_case from public.cases c
    where c.id = p_case_id and c.status = 'open' and private.may_check(p_staff_id, c)
    for update;
  if not found then
    raise exception using errcode = 'MH001', message = 'not an open case this person may check';
  end if;
  return v_case;
end;
$$;

-- The officer's answer. Only on an open sale that was checked and not decided
-- yet, and not while the AI works, so nobody decides on numbers that move.
create or replace function public.answer_same_person(
  p_officer_id uuid, p_case_id uuid, p_other_customer_id uuid, p_same_person boolean
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
  v_decision uuid;
begin
  select * into v_case from public.cases c where c.id = p_case_id for update;
  -- A case of another shop looks the same as no case at all.
  if v_case.id is null or not exists (
      select 1 from public.staff s
      where s.id = p_officer_id and s.shop_id = v_case.shop_id and s.role = 'compliance_officer') then
    raise exception using errcode = 'MH009', message = 'answer_same_person: not a compliance officer of this shop';
  end if;
  select d.id into v_decision from public.decisions d where d.case_id = v_case.id order by d.decided_at desc limit 1;
  if v_case.status <> 'open' or v_decision is null then
    raise exception using errcode = 'MH008', message = 'answer_same_person: this sale is closed or has no check';
  end if;
  if exists (select 1 from public.reviews r where r.decision_id = v_decision) then
    raise exception using errcode = 'MH005', message = 'answer_same_person: already reviewed';
  end if;
  if private.ai_running(v_decision) then
    raise exception using errcode = 'MH012', message = 'answer_same_person: the AI is still reviewing';
  end if;
  if p_same_person is null or p_other_customer_id is null or p_other_customer_id = v_case.customer_id
     or not exists (select 1 from public.customers cu where cu.id = p_other_customer_id and cu.shop_id = v_case.shop_id) then
    raise exception 'answer_same_person: not another customer of this shop';
  end if;
  -- The same answer again (a double click) changes nothing.
  if private.link_answer(v_case.customer_id, p_other_customer_id) is not distinct from p_same_person then
    return;
  end if;

  insert into public.customer_links (shop_id, customer_a, customer_b, same_person, case_id, answered_by)
    values (v_case.shop_id, least(v_case.customer_id, p_other_customer_id), greatest(v_case.customer_id, p_other_customer_id),
            p_same_person, v_case.id, p_officer_id);
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_officer_id, 'event', 'same_person_answered',
    'data', jsonb_build_object('customer_id', v_case.customer_id, 'other_customer_id', p_other_customer_id,
      'same_person', p_same_person))));
end;
$$;

-- ---------------------------------------------------------------------------
-- Counting, now per person instead of per passport
-- ---------------------------------------------------------------------------

-- The payments a check must count: this case's, plus the same person's from
-- their other cases in this shop, on any linked passport, not voided.
-- Load, save and finish all use this one definition.
create or replace function private.linked_payments(p_case public.cases)
returns setof public.payments
language sql
stable
set search_path = ''
as $$
  select p.* from public.payments p join public.cases c on c.id = p.case_id
  where p.voided_at is null
    and p.paid_at > now() - interval '1 year'
    and (p.case_id = p_case.id or c.customer_id in (select private.same_person(p_case.customer_id)));
$$;

-- As in 0005, but a compliance officer may run the checks too.
create or replace function public.load_case_for_checks(p_staff_id uuid, p_case_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
begin
  select * into v_case from public.cases c
    where c.id = p_case_id and c.status = 'open' and private.may_check(p_staff_id, c);
  if not found then
    raise exception using errcode = 'MH001', message = 'not an open case this person may check';
  end if;

  return jsonb_build_object(
    'case_id', v_case.id,
    'document', (
      select to_jsonb(d) - 'image_path' - 'image_key_version' from public.id_documents d
      where d.case_id = v_case.id order by d.created_at desc, d.id limit 1),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'case_id', l.case_id, 'amount_fils', l.amount_fils,
                                          'method', l.method, 'paid_at', l.paid_at) order by l.paid_at)
      from private.linked_payments(v_case) l), '[]'::jsonb)
  );
end;
$$;

create or replace function public.save_checks(
  p_staff_id uuid, p_case_id uuid, p_id_document_id uuid, p_via text,
  p_rule jsonb, p_screening jsonb, p_decision jsonb
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype := private.lock_case_to_check(p_staff_id, p_case_id);
  v_screening uuid;
  v_decision uuid;
begin
  if not exists (select 1 from public.id_documents d where d.id = p_id_document_id and d.case_id = v_case.id) then
    raise exception 'save_checks: ID document does not belong to this case';
  end if;
  -- A payment added or voided while the check ran: its result would be wrong.
  if private.counted_ids(p_rule) <> private.linked_payment_ids(v_case) then
    raise exception using errcode = 'MH006', message = 'save_checks: payments changed during the check';
  end if;

  insert into public.screenings (case_id, id_document_id, outcome, list_versions, candidates)
    values (v_case.id, p_id_document_id, p_screening ->> 'outcome', p_screening -> 'list_versions', p_screening -> 'candidates')
    returning id into v_screening;

  insert into public.decisions (case_id, id_document_id, screening_id, cdd, screening, report, action,
                                reasons, unverified, report_due_date, rule_result, decided_at)
    values (v_case.id, p_id_document_id, v_screening, p_decision ->> 'cdd', p_decision ->> 'screening',
            p_decision ->> 'report', p_decision ->> 'action',
            array(select jsonb_array_elements_text(p_decision -> 'reasons')),
            array(select jsonb_array_elements_text(p_decision -> 'unverified')),
            (p_decision ->> 'report_due_date')::date, p_rule,
            -- The real clock, not the transaction start (now()): "newest
            -- decision" must never be a tie.
            clock_timestamp())
    returning id into v_decision;

  -- Outcomes and ids only. Candidate names stay in the screenings table.
  perform public.append_audit(v_case.shop_id, jsonb_build_array(
    jsonb_build_object('case_id', v_case.id, 'actor', private.actor(p_staff_id, p_via), 'event', 'rule_checked',
      'data', p_rule),
    jsonb_build_object('case_id', v_case.id, 'actor', 'system', 'event', 'screened',
      'data', jsonb_build_object('screening_id', v_screening, 'outcome', p_screening ->> 'outcome',
        'list_versions', p_screening -> 'list_versions')),
    jsonb_build_object('case_id', v_case.id, 'actor', 'system', 'event', 'decided',
      'data', jsonb_build_object('decision_id', v_decision, 'action', p_decision ->> 'action',
        'cdd', p_decision ->> 'cdd', 'screening', p_decision ->> 'screening', 'report', p_decision ->> 'report',
        'report_due_date', p_decision ->> 'report_due_date', 'unverified', p_decision -> 'unverified'))));
  return v_decision;
end;
$$;

-- As in 0006, but the history covers every linked passport.
create or replace function public.load_ai_context(p_ai_review_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_case public.cases%rowtype;
  v_decision public.decisions%rowtype;
begin
  select * into v_review from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running';
  if not found then
    raise exception using errcode = 'MH013', message = 'load_ai_context: AI review not running';
  end if;
  select * into v_case from public.cases c where c.id = v_review.case_id;
  select * into v_decision from public.decisions d where d.id = v_review.decision_id;

  return jsonb_build_object(
    'case', jsonb_build_object('id', v_case.id, 'opened_at', v_case.opened_at),
    'document', (select jsonb_build_object('full_name', d.full_name, 'mrz_name', d.mrz_name,
                   'nationality', d.nationality, 'date_of_birth', d.date_of_birth, 'expiry_date', d.expiry_date)
                 from public.id_documents d where d.id = v_decision.id_document_id),
    'decision', jsonb_build_object('action', v_decision.action, 'cdd', v_decision.cdd,
                  'screening', v_decision.screening, 'report', v_decision.report,
                  'report_due_date', v_decision.report_due_date, 'reasons', to_jsonb(v_decision.reasons),
                  'rule_result', v_decision.rule_result - 'payment_ids', 'decided_at', v_decision.decided_at),
    'screening', (select jsonb_build_object('outcome', s.outcome, 'candidates', s.candidates)
                  from public.screenings s where s.id = v_decision.screening_id),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('this_visit', l.case_id = v_case.id, 'amount_fils', l.amount_fils,
                                          'method', l.method, 'paid_at', l.paid_at) order by l.paid_at)
      from private.linked_payments(v_case) l), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('opened_at', c.opened_at, 'status', c.status,
               'action', (select d.action from public.decisions d where d.case_id = c.id order by d.decided_at desc limit 1),
               'review', (select r.disposition from public.reviews r where r.case_id = c.id order by r.created_at desc limit 1))
             order by c.opened_at)
      from public.cases c
      where c.customer_id in (select private.same_person(v_case.customer_id)) and c.id <> v_case.id), '[]'::jsonb)
  );
end;
$$;

-- As in 0008, minus people the officer already answered about: linked ones are
-- counted anyway, and confirmed strangers must not pause every visit.
create or replace function public.load_connected_customers(p_ai_review_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
  v_dob date;
  v_from timestamptz;
begin
  select c.* into v_case from public.ai_reviews r join public.cases c on c.id = r.case_id
    where r.id = p_ai_review_id and r.status = 'running';
  if not found then
    raise exception using errcode = 'MH013', message = 'load_connected_customers: AI review not running';
  end if;
  select d.date_of_birth into v_dob from public.id_documents d
    where d.case_id = v_case.id order by d.created_at desc limit 1;
  select coalesce(max(p.paid_at), now()) - make_interval(days => (de.rule_result ->> 'window_days')::int) into v_from
    from public.ai_reviews r join public.decisions de on de.id = r.decision_id
    left join public.payments p on p.case_id = r.case_id and p.voided_at is null
    where r.id = p_ai_review_id group by de.rule_result;

  return coalesce((
    select jsonb_agg(x.j order by x.last_seen desc) from (
      select d.created_at as last_seen, jsonb_build_object(
        'full_name', d.full_name, 'mrz_name', d.mrz_name, 'date_of_birth', d.date_of_birth,
        'nationality', d.nationality,
        'escalated', exists (select 1 from public.reviews r join public.cases c on c.id = r.case_id
                             where c.customer_id = cu.id and r.disposition = 'ESCALATED'),
        'cash', coalesce(cash.list, '[]'::jsonb)) as j
      from public.customers cu
      cross join lateral (select i.* from public.id_documents i
                          where i.customer_id = cu.id order by i.created_at desc limit 1) d
      cross join lateral (
        select jsonb_agg(jsonb_build_object('amount_fils', p.amount_fils, 'paid_at', p.paid_at) order by p.paid_at) as list
        from public.payments p join public.cases c on c.id = p.case_id
        where c.customer_id = cu.id and p.method = 'cash' and p.voided_at is null and p.paid_at >= v_from) cash
      where cu.shop_id = v_case.shop_id
        and cu.id not in (select private.same_person(v_case.customer_id))
        and private.link_answer(cu.id, v_case.customer_id) is distinct from false
        and (cash.list is not null or d.date_of_birth = v_dob)
      order by d.created_at desc limit 300) x), '[]'::jsonb);
end;
$$;

-- Permissions: the server key only.
do $$
declare
  f text;
begin
  foreach f in array array[
    'private.link_answer(uuid, uuid)', 'private.same_person(uuid)', 'private.may_check(uuid, public.cases)',
    'private.lock_case_to_check(uuid, uuid)', 'private.linked_payments(public.cases)',
    'public.answer_same_person(uuid, uuid, uuid, boolean)', 'public.load_case_for_checks(uuid, uuid)',
    'public.save_checks(uuid, uuid, uuid, text, jsonb, jsonb, jsonb)', 'public.load_ai_context(uuid)',
    'public.load_connected_customers(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-test, as the server key. Always rolled back.
-- ---------------------------------------------------------------------------
do $$
declare
  shop uuid;
  shop_b uuid;
  ann uuid := gen_random_uuid();   -- cashier
  bob uuid := gen_random_uuid();   -- another cashier
  olga uuid := gen_random_uuid();  -- compliance officer
  eve uuid := gen_random_uuid();   -- compliance officer of another shop
  case_1 uuid; case_2 uuid; case_3 uuid; case_e uuid;
  cust_1 uuid; cust_2 uuid; cust_3 uuid; cust_e uuid;
  doc_2 uuid;
  dec uuid;
  ai uuid;
  got text;
  n int;
  rule jsonb;
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "NOT_REQUIRED", "action": "PROCEED",
                     "reasons": [], "unverified": [], "report_due_date": null}';
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}';
begin
  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into public.shops (name) values ('selftest b') returning id into shop_b;
    insert into auth.users (id, email) values (ann, 'selftest-ann9@mihak.test'), (bob, 'selftest-bob9@mihak.test'),
      (olga, 'selftest-olga9@mihak.test'), (eve, 'selftest-eve9@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values (ann, shop, 'Ann', 'staff'), (bob, shop, 'Bob', 'staff'),
      (olga, shop, 'Olga', 'compliance_officer'), (eve, shop_b, 'Eve', 'compliance_officer');
    set local role service_role;

    -- Three passports in this shop, one in another.
    case_1 := public.open_case(bob);
    perform public.save_id_document(bob, case_1, doc, shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    perform public.record_payment(bob, case_1, 2900000, 'cash', now() - interval '1 day', 'dashboard');
    case_3 := public.open_case(olga);
    perform public.save_id_document(olga, case_3, doc || '{"document_number": "SELFTEST3"}',
      shop || '/' || case_3 || '/1.bin', 1, repeat('c', 64), 'selftest', 1);
    perform public.record_payment(olga, case_3, 500000, 'cash', now() - interval '1 day', 'dashboard');
    case_e := public.open_case(eve);
    perform public.save_id_document(eve, case_e, doc || '{"document_number": "SELFTEST4"}',
      shop_b || '/' || case_e || '/1.bin', 1, repeat('d', 64), 'selftest', 1);
    case_2 := public.open_case(ann);
    doc_2 := public.save_id_document(ann, case_2, doc || '{"document_number": "SELFTEST2"}',
      shop || '/' || case_2 || '/1.bin', 1, repeat('b', 64), 'selftest', 1);
    perform public.record_payment(ann, case_2, 3000000, 'cash', now(), 'dashboard');
    select c.customer_id into cust_1 from public.cases c where c.id = case_1;
    select c.customer_id into cust_2 from public.cases c where c.id = case_2;
    select c.customer_id into cust_3 from public.cases c where c.id = case_3;
    select c.customer_id into cust_e from public.cases c where c.id = case_e;

    got := 'none';
    begin perform public.answer_same_person(olga, case_2, cust_1, true); exception when sqlstate 'MH008' then got := 'MH008'; end;
    if got <> 'MH008' then raise exception 'Self-test: linked before any check'; end if;

    -- A first check counts this passport only.
    rule := jsonb_build_object('report_required', false, 'linked_cash_total_aed', 30000, 'linked_payment_count', 1, 'window_days', 30,
      'payment_ids', (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_2) -> 'payments') p));
    if jsonb_array_length(rule -> 'payment_ids') <> 1 then raise exception 'Self-test: counted another passport unasked'; end if;
    dec := public.save_checks(ann, case_2, doc_2, 'dashboard', rule, scr, proceed);
    ai := public.start_ai_review(dec, 'test-model', 'v4');
    if jsonb_array_length(public.load_connected_customers(ai)) <> 2 then raise exception 'Self-test: wrong connected customers'; end if;

    got := 'none';
    begin perform public.answer_same_person(olga, case_2, cust_1, true); exception when sqlstate 'MH012' then got := 'MH012'; end;
    if got <> 'MH012' then raise exception 'Self-test: linked while the AI works'; end if;
    perform public.ai_place_hold(ai, 'STRUCTURING', 'Two passports, one person?');
    perform public.finish_ai_review(ai, 'failed', null, 'timeout');

    -- Only an officer of this shop, and only another customer of this shop.
    got := '';
    begin perform public.answer_same_person(ann, case_2, cust_1, true); exception when sqlstate 'MH009' then got := got || 'a'; end;
    begin perform public.answer_same_person(eve, case_2, cust_1, true); exception when sqlstate 'MH009' then got := got || 'b'; end;
    begin perform public.answer_same_person(olga, case_2, cust_2, true); exception when raise_exception then got := got || 'c'; end;
    begin perform public.answer_same_person(olga, case_2, cust_e, true); exception when raise_exception then got := got || 'd'; end;
    if got <> 'abcd' then raise exception 'Self-test: a wrong link was accepted (refused only: %)', got; end if;

    -- "Different people": nothing is counted together, and the AI isn't told again.
    perform public.answer_same_person(olga, case_2, cust_3, false);
    if jsonb_array_length(public.load_case_for_checks(ann, case_2) -> 'payments') <> 1 then
      raise exception 'Self-test: different people were counted together';
    end if;

    -- "Same person": counted together, and the old check no longer counts.
    perform public.answer_same_person(olga, case_2, cust_1, true);
    perform public.answer_same_person(olga, case_2, cust_1, true); -- a double click
    select count(*) into n from public.customer_links l where l.shop_id = shop;
    if n <> 2 then raise exception 'Self-test: % answers saved instead of 2', n; end if;
    got := 'none';
    begin perform public.finish_case(ann, case_2); exception when sqlstate 'MH006' then got := 'MH006'; end;
    if got <> 'MH006' then raise exception 'Self-test: a sale finished on the old count'; end if;

    -- The officer counts again; a cashier can't check someone else's sale.
    rule := rule || jsonb_build_object('report_required', true, 'linked_cash_total_aed', 59000, 'linked_payment_count', 2,
      'payment_ids', (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(olga, case_2) -> 'payments') p));
    if jsonb_array_length(rule -> 'payment_ids') <> 2 then raise exception 'Self-test: the linked cash is missing'; end if;
    got := '';
    begin perform public.load_case_for_checks(bob, case_2); exception when sqlstate 'MH001' then got := got || 'a'; end;
    begin perform public.save_checks(bob, case_2, doc_2, 'dashboard', rule, scr, proceed); exception when sqlstate 'MH001' then got := got || 'b'; end;
    begin perform public.load_case_for_checks(eve, case_2); exception when sqlstate 'MH001' then got := got || 'c'; end;
    begin perform public.save_checks(eve, case_2, doc_2, 'dashboard', rule, scr, proceed); exception when sqlstate 'MH001' then got := got || 'd'; end;
    if got <> 'abcd' then raise exception 'Self-test: someone else ran the checks (refused only: %)', got; end if;
    dec := public.save_checks(olga, case_2, doc_2, 'dashboard', rule, scr,
      proceed || '{"report": "DPMSR_REQUIRED", "report_due_date": "2027-01-07"}');

    -- The AI's hold is still there, and the officer's decision ends it.
    got := 'none';
    begin perform public.finish_case(ann, case_2); exception when sqlstate 'MH011' then got := 'MH011'; end;
    if got <> 'MH011' then raise exception 'Self-test: counting again lost the AI hold'; end if;

    -- The next check: history and payments cover both passports, and neither
    -- answered customer is a "connection" any more.
    ai := public.start_ai_review(dec, 'test-model', 'v4');
    if jsonb_array_length(public.load_ai_context(ai) -> 'history') <> 1
       or jsonb_array_length(public.load_ai_context(ai) -> 'payments') <> 2 then
      raise exception 'Self-test: the AI does not see the linked visit';
    end if;
    if jsonb_array_length(public.load_connected_customers(ai)) <> 0 then
      raise exception 'Self-test: the AI is told about answered customers again';
    end if;
    perform public.finish_ai_review(ai, 'failed', null, 'timeout');

    -- Three passports in a row are one person; correcting the middle link undoes it.
    perform public.answer_same_person(olga, case_2, cust_3, true);
    if (select count(*) from private.same_person(cust_1)) <> 3 then raise exception 'Self-test: three passports are not one person'; end if;
    perform public.answer_same_person(olga, case_2, cust_3, false);
    perform public.answer_same_person(olga, case_2, cust_1, false);
    if (select count(*) from private.same_person(cust_1)) <> 1 then raise exception 'Self-test: a corrected link still counts'; end if;
    perform public.answer_same_person(olga, case_2, cust_1, true);

    got := 'none';
    begin update public.customer_links set same_person = false where shop_id = shop; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: an answer was edited'; end if;

    perform public.record_review(olga, dec, 'ESCALATED', 'Same person, two passports', false);
    got := 'none';
    begin perform public.answer_same_person(olga, case_2, cust_1, false); exception when sqlstate 'MH005' then got := 'MH005'; end;
    if got <> 'MH005' then raise exception 'Self-test: a link changed after the decision'; end if;
    perform public.finish_case(ann, case_2);
    got := 'none';
    begin perform public.answer_same_person(olga, case_2, cust_1, false); exception when sqlstate 'MH008' then got := 'MH008'; end;
    if got <> 'MH008' then raise exception 'Self-test: a link changed on a closed sale'; end if;

    select string_agg(a.data ->> 'same_person', ' ' order by a.seq) into got from public.audit_log a
      where a.case_id = case_2 and a.event = 'same_person_answered' and a.actor = 'staff:' || olga;
    if got is distinct from 'false true true false false true' then raise exception 'Self-test: wrong audit trail: %', got; end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|Two passports') then
      raise exception 'Self-test: personal details in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if has_function_privilege('anon', 'public.answer_same_person(uuid, uuid, uuid, boolean)', 'execute')
     or has_function_privilege('anon', 'public.save_checks(uuid, uuid, uuid, text, jsonb, jsonb, jsonb)', 'execute')
     or has_table_privilege('anon', 'public.customer_links', 'select') then
    raise exception 'Self-test: the browser key can reach the links';
  end if;
  raise notice '0009 OK: an officer can link two passports, and their cash counts together';
end;
$$;

commit;

select '0009 OK: an officer can confirm "same person", and the cash is counted together' as result;
