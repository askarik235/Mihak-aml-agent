-- 0005_payments_checks_review.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0004 first.
--
-- Payments, check results, reviews and finishing a case. Like 0004, every
-- function saves its change AND its audit events in one transaction, and
-- looks the shop up from the case, never from the caller.
--   record_payment        add a payment to your open case
--   void_payment          cancel a wrong payment (payments are never edited)
--   load_case_for_checks  everything runChecks() needs, in one call
--   save_checks           screening + decision + 3 audit events
--   record_review         compliance officer clears or escalates
--   finish_case           close a case once it is decided
-- Error codes the app turns into messages:
--   MH001 not this person's open case       MH004 no checks run yet
--   MH005 already reviewed                  MH006 changed since the last check
--   MH007 waiting for a review              MH008 nothing to review here
--   MH009 not a compliance officer of this shop
--   MH010 payment can't be voided (already voided, or case closed)

begin;

-- Shared check: the case is open and was opened by this staff member.
-- Locks it, so two requests on one case wait for each other.
create or replace function private.lock_own_case(p_staff_id uuid, p_case_id uuid)
returns public.cases
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
begin
  select * into v_case from public.cases c
    where c.id = p_case_id and c.opened_by = p_staff_id and c.status = 'open'
    for update;
  if not found then
    raise exception using errcode = 'MH001', message = 'not an open case of this staff member';
  end if;
  return v_case;
end;
$$;

-- The payments a check must count: this case's, plus the same customer's
-- from their other cases in this shop (cash split across visits), not voided.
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
    and (p.case_id = p_case.id or (p_case.customer_id is not null and c.customer_id = p_case.customer_id));
$$;

create or replace function private.linked_payment_ids(p_case public.cases)
returns uuid[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(l.id order by l.id), '{}') from private.linked_payments(p_case) l;
$$;

-- The payment ids a decision counted, as saved in its rule_result.
create or replace function private.counted_ids(p_rule jsonb)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(x::uuid order by x::uuid), '{}')
  from jsonb_array_elements_text(coalesce(p_rule -> 'payment_ids', '[]')) x;
$$;

-- Voice tool calls are logged as "agent", dashboard clicks as the person.
create or replace function private.actor(p_staff_id uuid, p_via text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_via when 'voice' then 'agent' else 'staff:' || p_staff_id end;
$$;

create or replace function public.record_payment(
  p_staff_id uuid, p_case_id uuid, p_amount_fils bigint, p_method text, p_paid_at timestamptz, p_source text
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype := private.lock_own_case(p_staff_id, p_case_id);
  v_payment uuid;
begin
  -- Allows a minute of clock difference between our server and the database.
  if p_paid_at > now() + interval '1 minute' or p_paid_at < now() - interval '1 year' then
    raise exception 'record_payment: payment date must be within the last year and not in the future';
  end if;

  insert into public.payments (case_id, amount_fils, method, paid_at, recorded_by, source)
    values (v_case.id, p_amount_fils, p_method, p_paid_at, p_staff_id, p_source)
    returning id into v_payment;

  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', private.actor(p_staff_id, p_source), 'event', 'payment_recorded',
    'data', jsonb_build_object('payment_id', v_payment, 'amount_fils', p_amount_fils,
      'method', p_method, 'paid_at', p_paid_at, 'source', p_source))));
  return v_payment;
end;
$$;

create or replace function public.void_payment(p_staff_id uuid, p_payment_id uuid, p_reason text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
begin
  select c.* into v_case from public.cases c
    join public.payments p on p.case_id = c.id
    where p.id = p_payment_id and p.voided_at is null
      and c.opened_by = p_staff_id and c.status = 'open'
    for update of c;
  if not found then
    raise exception using errcode = 'MH010', message = 'void_payment: payment not found, already voided or case closed';
  end if;

  update public.payments
    set voided_at = now(), voided_by = p_staff_id, void_reason = trim(p_reason)
    where id = p_payment_id;
  -- The reason stays in the payments table: free text may name people.
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_staff_id, 'event', 'payment_voided',
    'data', jsonb_build_object('payment_id', p_payment_id))));
end;
$$;

-- Read-only. The customer's payments come from ALL their cases in this shop:
-- that is how cash split across visits is linked.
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
    where c.id = p_case_id and c.opened_by = p_staff_id and c.status = 'open';
  if not found then
    raise exception using errcode = 'MH001', message = 'not an open case of this staff member';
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
  v_case public.cases%rowtype := private.lock_own_case(p_staff_id, p_case_id);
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

create or replace function public.record_review(
  p_officer_id uuid, p_decision_id uuid, p_disposition text, p_reason text, p_ai_draft_used boolean
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_decision public.decisions%rowtype;
  v_case public.cases%rowtype;
  v_review uuid;
begin
  select * into v_decision from public.decisions d where d.id = p_decision_id;
  select * into v_case from public.cases c where c.id = v_decision.case_id for update;
  -- Only the newest decision of an open case, and only one that asked for a person.
  if v_decision.id is null or v_case.status <> 'open'
     or v_decision.action not in ('PAUSE_FOR_REVIEW', 'STOP_AND_ESCALATE')
     or exists (select 1 from public.decisions n where n.case_id = v_case.id and n.decided_at > v_decision.decided_at) then
    raise exception using errcode = 'MH008', message = 'record_review: nothing to review here';
  end if;
  if not exists (select 1 from public.staff s
                 where s.id = p_officer_id and s.shop_id = v_case.shop_id and s.role = 'compliance_officer') then
    raise exception using errcode = 'MH009', message = 'record_review: not a compliance officer of this shop';
  end if;
  if exists (select 1 from public.reviews r where r.decision_id = p_decision_id) then
    raise exception using errcode = 'MH005', message = 'record_review: already reviewed';
  end if;

  insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason, ai_draft_used)
    values (v_case.id, p_decision_id, p_officer_id, p_disposition, trim(p_reason), p_ai_draft_used)
    returning id into v_review;
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_officer_id, 'event', 'review_recorded',
    'data', jsonb_build_object('review_id', v_review, 'decision_id', p_decision_id,
      'disposition', p_disposition, 'ai_draft_used', p_ai_draft_used))));
  return v_review;
end;
$$;

create or replace function public.finish_case(p_staff_id uuid, p_case_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype := private.lock_own_case(p_staff_id, p_case_id);
  v_decision public.decisions%rowtype;
  v_disposition text;
begin
  select * into v_decision from public.decisions d where d.case_id = v_case.id order by d.decided_at desc limit 1;
  if not found then
    raise exception using errcode = 'MH004', message = 'finish_case: run the checks first';
  end if;
  -- A payment added or voided, or a newer ID, since the check: it is stale.
  -- Compared by ids, not times: two changes can share one timestamp.
  if private.counted_ids(v_decision.rule_result) <> private.linked_payment_ids(v_case)
     or v_decision.id_document_id is distinct from (
       select d.id from public.id_documents d where d.case_id = v_case.id order by d.created_at desc, d.id limit 1) then
    raise exception using errcode = 'MH006', message = 'finish_case: changed since the last check';
  end if;
  select r.disposition into v_disposition from public.reviews r where r.decision_id = v_decision.id;
  if v_decision.action in ('PAUSE_FOR_REVIEW', 'STOP_AND_ESCALATE') and v_disposition is null then
    raise exception using errcode = 'MH007', message = 'finish_case: waiting for a compliance officer';
  end if;

  update public.cases set status = 'closed', closed_at = now() where id = v_case.id;
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_staff_id, 'event', 'case_closed',
    'data', jsonb_build_object('reason', 'finished', 'decision_id', v_decision.id,
      'action', v_decision.action, 'review', v_disposition))));
end;
$$;

revoke all on function private.lock_own_case(uuid, uuid) from public, anon, authenticated;
revoke all on function private.actor(uuid, text) from public, anon, authenticated;
revoke all on function private.linked_payments(public.cases) from public, anon, authenticated;
revoke all on function private.linked_payment_ids(public.cases) from public, anon, authenticated;
revoke all on function private.counted_ids(jsonb) from public, anon, authenticated;
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.record_payment(uuid, uuid, bigint, text, timestamptz, text)',
    'public.void_payment(uuid, uuid, text)',
    'public.load_case_for_checks(uuid, uuid)',
    'public.save_checks(uuid, uuid, uuid, text, jsonb, jsonb, jsonb)',
    'public.record_review(uuid, uuid, text, text, boolean)',
    'public.finish_case(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
grant usage on schema private to service_role;
grant execute on function private.lock_own_case(uuid, uuid) to service_role;
grant execute on function private.actor(uuid, text) to service_role;
grant execute on function private.linked_payments(public.cases) to service_role;
grant execute on function private.linked_payment_ids(public.cases) to service_role;
grant execute on function private.counted_ids(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Self-test: one whole case, as the server key. Always rolled back. If
-- anything is wrong, the whole migration rolls back.
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
  shop uuid;
  ann uuid := gen_random_uuid();   -- cashier
  bob uuid := gen_random_uuid();   -- another cashier
  olga uuid := gen_random_uuid();  -- compliance officer
  case_1 uuid;
  doc_id uuid;
  pay_1 uuid;
  pay_2 uuid;
  dec_1 uuid;
  dec_2 uuid;
  loaded jsonb;
  got text;
  pause jsonb := '{"cdd": "OK", "screening": "POSSIBLE_MATCH", "report": "DPMSR_REQUIRED", "action": "PAUSE_FOR_REVIEW",
                   "reasons": ["SCREENING_POSSIBLE_MATCH", "DPMSR_REQUIRED"], "unverified": ["dpmsrDeadlineDays"],
                   "report_due_date": "2027-01-05"}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "DPMSR_REQUIRED", "action": "PROCEED",
                     "reasons": ["DPMSR_REQUIRED"], "unverified": ["dpmsrDeadlineDays"], "report_due_date": "2027-01-05"}';
  scr jsonb := '{"outcome": "POSSIBLE_MATCH", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  rule jsonb := '{"report_required": true, "linked_cash_total_aed": 60000, "linked_payment_count": 2, "window_days": 30}';
  counted jsonb;
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}';

  -- Runs one statement and says which error code it raised ('none' if it worked).
  -- (Inline blocks instead of a helper function: nothing may be left behind.)
begin
  foreach f in array array[
    'public.record_payment(uuid, uuid, bigint, text, timestamptz, text)', 'public.void_payment(uuid, uuid, text)',
    'public.load_case_for_checks(uuid, uuid)', 'public.save_checks(uuid, uuid, uuid, text, jsonb, jsonb, jsonb)',
    'public.record_review(uuid, uuid, text, text, boolean)', 'public.finish_case(uuid, uuid)'] loop
    if not has_function_privilege('service_role', f, 'execute')
       or has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Self-test: wrong permissions on %', f;
    end if;
  end loop;

  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into auth.users (id, email) values
      (ann, 'selftest-ann@mihak.test'), (bob, 'selftest-bob@mihak.test'), (olga, 'selftest-olga@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values
      (ann, shop, 'Ann', 'staff'), (bob, shop, 'Bob', 'staff'), (olga, shop, 'Olga', 'compliance_officer');
    set local role service_role;

    -- Two cash payments, three days apart, then the ID.
    case_1 := public.open_case(ann);
    pay_1 := public.record_payment(ann, case_1, 3000000, 'cash', now() - interval '3 days', 'dashboard');
    pay_2 := public.record_payment(ann, case_1, 3000000, 'cash', now(), 'voice');
    doc_id := public.save_id_document(ann, case_1, doc, shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);

    got := 'none';
    begin
      perform public.record_payment(ann, case_1, 100, 'cash', now() + interval '1 day', 'dashboard');
    exception when others then got := 'refused';
    end;
    if got <> 'refused' then raise exception 'Self-test: a payment in the future was accepted'; end if;

    got := 'none';
    begin
      perform public.record_payment(bob, case_1, 100, 'cash', now(), 'dashboard');
    exception when sqlstate 'MH001' then got := 'MH001';
    end;
    if got <> 'MH001' then raise exception 'Self-test: another cashier could add a payment'; end if;

    loaded := public.load_case_for_checks(ann, case_1);
    if jsonb_array_length(loaded -> 'payments') <> 2 or loaded -> 'document' ->> 'id' <> doc_id::text
       or loaded -> 'document' ? 'image_path' then
      raise exception 'Self-test: load_case_for_checks returned the wrong data';
    end if;

    -- The payments the check counted, exactly as runChecks() passes them.
    counted := rule || jsonb_build_object('payment_ids',
      (select jsonb_agg(p ->> 'id') from jsonb_array_elements(loaded -> 'payments') p));
    got := 'none';
    begin perform public.save_checks(ann, case_1, doc_id, 'dashboard', rule, scr, pause); exception when sqlstate 'MH006' then got := 'MH006'; end;
    if got <> 'MH006' then raise exception 'Self-test: a check that missed payments was saved'; end if;

    -- A check that pauses: finishing must wait for a compliance officer.
    dec_1 := public.save_checks(ann, case_1, doc_id, 'dashboard', counted, scr, pause);
    got := 'none';
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH007' then got := 'MH007'; end;
    if got <> 'MH007' then raise exception 'Self-test: a paused case could be finished without review'; end if;

    got := 'none';
    begin perform public.record_review(bob, dec_1, 'CLEARED', 'Cashier trying to clear', false); exception when sqlstate 'MH009' then got := 'MH009'; end;
    if got <> 'MH009' then raise exception 'Self-test: a cashier could review'; end if;

    perform public.record_review(olga, dec_1, 'CLEARED', 'Different date of birth and nationality', false);
    got := 'none';
    begin perform public.record_review(olga, dec_1, 'ESCALATED', 'Second opinion on same case', false); exception when sqlstate 'MH005' then got := 'MH005'; end;
    if got <> 'MH005' then raise exception 'Self-test: a decision was reviewed twice'; end if;

    -- A voided payment after the check makes it stale.
    perform public.void_payment(ann, pay_2, 'Typed the wrong amount');
    got := 'none';
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH006' then got := 'MH006'; end;
    if got <> 'MH006' then raise exception 'Self-test: a stale check let the case finish'; end if;
    if jsonb_array_length(public.load_case_for_checks(ann, case_1) -> 'payments') <> 1 then
      raise exception 'Self-test: a voided payment was still counted';
    end if;

    -- Check again, then finish. Nothing more can happen to a closed case.
    counted := rule || jsonb_build_object('payment_ids',
      (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_1) -> 'payments') p));
    dec_2 := public.save_checks(ann, case_1, doc_id, 'dashboard', counted, scr, proceed);
    perform public.finish_case(ann, case_1);
    got := 'none';
    begin perform public.void_payment(ann, pay_1, 'After the case closed'); exception when sqlstate 'MH010' then got := 'MH010'; end;
    if got <> 'MH010' then raise exception 'Self-test: a payment was voided on a closed case'; end if;

    -- Cash split across two cases of the same customer must be linked.
    case_1 := public.open_case(ann);
    perform public.save_id_document(ann, case_1, doc, shop || '/' || case_1 || '/2.bin', 1, repeat('a', 64), 'selftest', 1);
    perform public.record_payment(ann, case_1, 2500000, 'cash', now(), 'dashboard');
    if jsonb_array_length(public.load_case_for_checks(ann, case_1) -> 'payments') <> 2 then
      raise exception 'Self-test: an earlier case''s cash was not linked';
    end if;

    select string_agg(a.event || '/' || split_part(a.actor, ':', 1), ' ' order by a.seq) into got
      from public.audit_log a where a.shop_id = shop;
    if got is distinct from 'case_opened/staff payment_recorded/staff payment_recorded/agent id_uploaded/staff id_extracted/system '
        || 'rule_checked/staff screened/system decided/system review_recorded/staff payment_voided/staff '
        || 'rule_checked/staff screened/system decided/system case_closed/staff '
        || 'case_opened/staff id_uploaded/staff id_extracted/system payment_recorded/staff' then
      raise exception 'Self-test: wrong audit trail: %', got;
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|1991|wrong amount') then
      raise exception 'Self-test: personal details or free text in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  raise notice '0005 OK: payments, checks, reviews and finishing work; wrong ones are refused';
end;
$$;

commit;

select '0005 OK: payments, checks and reviews are ready' as result;
