-- 0008_ai_investigator.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0007 first. Works with the app version before it.
--
-- The AI now picks its own steps. This adds:
--   ai_steps      what it did, in order, for the officer (permanent)
--   ai_questions  one fixed, neutral question to the cashier, answered by a button
--   load_connected_customers  other customers of the shop who may belong together
-- Nothing here can clear a customer, release a hold or change a decision.
-- New error code: MH016 the AI is no longer waiting for this answer.

begin;

create table if not exists public.ai_steps (
  ai_review_id  uuid not null references public.ai_reviews (id),
  step_no       int not null check (step_no between 1 and 40),
  tool          text not null check (tool ~ '^[a-z_]{1,40}$'),
  why           text check (length(why) between 1 and 300),       -- the AI's own words
  finding       text not null check (length(finding) between 1 and 600), -- written by our code
  at            timestamptz not null default clock_timestamp(),
  primary key (ai_review_id, step_no)
);

create table if not exists public.ai_questions (
  id             uuid primary key default gen_random_uuid(),
  ai_review_id   uuid not null references public.ai_reviews (id),
  question_code  text not null check (question_code ~ '^[A-Z_]{1,40}$'),
  asked_at       timestamptz not null default clock_timestamp(),
  -- Closed once: by the cashier's answer, or without one when time is up.
  closed_at      timestamptz,
  answer         text check (answer ~ '^[A-Z_]{1,40}$'),
  answered_by    uuid references public.staff (id),
  unique (ai_review_id, question_code),
  check ((answer is null) = (answered_by is null)),
  check (answer is null or closed_at is not null)
);

alter table public.ai_steps enable row level security;
alter table public.ai_questions enable row level security;
revoke all on public.ai_steps, public.ai_questions from anon, authenticated;

create or replace function private.guard_ai_questions()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting an AI question is not allowed';
  end if;
  if old.closed_at is not null
     or (to_jsonb(new) - array['closed_at', 'answer', 'answered_by'])
        <> (to_jsonb(old) - array['closed_at', 'answer', 'answered_by']) then
    raise exception 'An AI question can only be answered or closed, once';
  end if;
  return new;
end;
$$;

drop trigger if exists ai_steps_guard on public.ai_steps;
create trigger ai_steps_guard before update or delete or truncate on public.ai_steps
  for each statement execute function private.forbid_change();
drop trigger if exists ai_questions_guard on public.ai_questions;
create trigger ai_questions_guard before update or delete on public.ai_questions
  for each row execute function private.guard_ai_questions();
drop trigger if exists ai_questions_no_truncate on public.ai_questions;
create trigger ai_questions_no_truncate before truncate on public.ai_questions
  for each statement execute function private.forbid_change();

-- One new audit event: the cashier answered.
alter table public.audit_log drop constraint if exists audit_log_event_check;
alter table public.audit_log add constraint audit_log_event_check check (event in (
  'case_opened', 'payment_recorded', 'payment_voided',
  'id_uploaded', 'id_extracted', 'id_unreadable',
  'rule_checked', 'screened', 'decided', 'report_drafted',
  'review_recorded', 'report_marked_submitted', 'case_closed',
  'ai_output', 'alert_sent', 'question_answered'));

-- Still working, and not stuck: 90 seconds from the start, or from the last
-- question asked or closed (waiting for the cashier isn't being stuck).
create or replace function private.ai_running(p_decision_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.ai_reviews r
    where r.decision_id = p_decision_id and r.status = 'running'
      and greatest(r.started_at, (select max(greatest(q.asked_at, q.closed_at))
                                  from public.ai_questions q where q.ai_review_id = r.id))
          > clock_timestamp() - interval '90 seconds');
$$;

-- Writes down one step of a running review. Returns its number.
create or replace function public.log_ai_step(p_ai_review_id uuid, p_tool text, p_why text, p_finding text)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_no int;
begin
  perform 1 from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running' for update;
  if not found then
    raise exception using errcode = 'MH013', message = 'log_ai_step: AI review not running';
  end if;
  select coalesce(max(s.step_no), 0) + 1 into v_no from public.ai_steps s where s.ai_review_id = p_ai_review_id;
  insert into public.ai_steps (ai_review_id, step_no, tool, why, finding)
    values (p_ai_review_id, v_no, p_tool, nullif(trim(p_why), ''), p_finding);
  return v_no;
end;
$$;

-- Shows the cashier one question. At most 2 per review, one at a time.
create or replace function public.ai_ask_cashier(p_ai_review_id uuid, p_question_code text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_case public.cases%rowtype;
  v_question uuid;
begin
  select * into v_review from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running' for update;
  select * into v_case from public.cases c where c.id = v_review.case_id and c.status = 'open';
  if v_review.id is null or v_case.id is null then
    raise exception using errcode = 'MH013', message = 'ai_ask_cashier: AI review not running';
  end if;
  if (select count(*) from public.ai_questions q where q.ai_review_id = p_ai_review_id) >= 2
     or exists (select 1 from public.ai_questions q where q.ai_review_id = p_ai_review_id and q.closed_at is null) then
    raise exception 'ai_ask_cashier: too many questions';
  end if;
  insert into public.ai_questions (ai_review_id, question_code) values (p_ai_review_id, p_question_code)
    returning id into v_question;
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', 'question_asked', 'ai_review_id', p_ai_review_id,
      'question_id', v_question, 'question_code', p_question_code))));
  return v_question;
end;
$$;

-- The cashier who has the case open answers. Once, while the AI is waiting.
create or replace function public.answer_ai_question(p_staff_id uuid, p_question_id uuid, p_answer text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_question public.ai_questions%rowtype;
  v_case public.cases%rowtype;
begin
  select c.* into v_case from public.ai_questions q
    join public.ai_reviews r on r.id = q.ai_review_id
    join public.cases c on c.id = r.case_id
    where q.id = p_question_id and c.opened_by = p_staff_id and c.status = 'open' and r.status = 'running';
  if found then
    update public.ai_questions q
      set closed_at = clock_timestamp(), answer = p_answer, answered_by = p_staff_id
      where q.id = p_question_id and q.closed_at is null
      returning * into v_question;
  end if;
  if v_question.id is null then
    raise exception using errcode = 'MH016', message = 'answer_ai_question: no longer waiting for an answer';
  end if;
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_staff_id, 'event', 'question_answered',
    'data', jsonb_build_object('question_id', p_question_id,
      'question_code', v_question.question_code, 'answer', p_answer))));
end;
$$;

-- The AI's side of a question: the answer so far, or null. With p_close it
-- also stops waiting; an answer that arrived just before still counts.
create or replace function public.read_ai_answer(p_question_id uuid, p_close boolean)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_answer text;
begin
  if p_close then
    update public.ai_questions q set closed_at = clock_timestamp() where q.id = p_question_id and q.closed_at is null;
  end if;
  select q.answer into v_answer from public.ai_questions q where q.id = p_question_id;
  return v_answer;
end;
$$;

-- Other customers of this shop who paid cash inside the linking window or
-- share the date of birth. Our code then compares names; only real look-alikes
-- are shown to the AI. No passport numbers.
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
      where cu.shop_id = v_case.shop_id and cu.id is distinct from v_case.customer_id
        and (cash.list is not null or d.date_of_birth = v_dob)
      order by d.created_at desc limit 300) x), '[]'::jsonb);
end;
$$;

-- As in 0006, plus: an unanswered question is closed, and the audit log keeps
-- which tools the AI used, in order (names of tools only).
create or replace function public.finish_ai_review(p_ai_review_id uuid, p_status text, p_opinion jsonb, p_failure text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_shop uuid;
  v_steps jsonb;
begin
  select * into v_review from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running' for update;
  if not found then
    raise exception using errcode = 'MH013', message = 'finish_ai_review: AI review not running';
  end if;
  select c.shop_id into v_shop from public.cases c where c.id = v_review.case_id;
  update public.ai_questions q set closed_at = clock_timestamp()
    where q.ai_review_id = p_ai_review_id and q.closed_at is null;
  select coalesce(jsonb_agg(s.tool order by s.step_no), '[]'::jsonb) into v_steps
    from public.ai_steps s where s.ai_review_id = p_ai_review_id;

  if p_status = 'done' then
    update public.ai_reviews set
      status = 'done', finished_at = clock_timestamp(),
      risk = p_opinion ->> 'risk', recommendation = p_opinion ->> 'recommendation',
      summary = p_opinion ->> 'summary', evidence = coalesce(p_opinion -> 'evidence', '[]'::jsonb),
      draft_note = p_opinion ->> 'draft_note'
      where id = p_ai_review_id;
  else
    update public.ai_reviews set status = 'failed', finished_at = clock_timestamp(), failure = p_failure
      where id = p_ai_review_id;
  end if;

  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'case_id', v_review.case_id, 'actor', 'agent', 'event', 'ai_output',
    'data', case when p_status = 'done'
      then jsonb_build_object('kind', 'opinion', 'ai_review_id', p_ai_review_id,
             'risk', p_opinion ->> 'risk', 'recommendation', p_opinion ->> 'recommendation', 'steps', v_steps,
             'holds', (select count(*) from public.holds h where h.ai_review_id = p_ai_review_id))
      else jsonb_build_object('kind', 'failed', 'ai_review_id', p_ai_review_id, 'failure', p_failure,
             'steps', v_steps) end)));
end;
$$;

-- Permissions: the server key only.
revoke all on function private.guard_ai_questions() from public, anon, authenticated;
do $$
declare
  f text;
begin
  foreach f in array array[
    'private.ai_running(uuid)', 'public.log_ai_step(uuid, text, text, text)', 'public.ai_ask_cashier(uuid, text)',
    'public.answer_ai_question(uuid, uuid, text)', 'public.read_ai_answer(uuid, boolean)',
    'public.load_connected_customers(uuid)', 'public.finish_ai_review(uuid, text, jsonb, text)'] loop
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
  ann uuid := gen_random_uuid();
  bob uuid := gen_random_uuid();   -- another cashier, same shop
  eve uuid := gen_random_uuid();   -- another shop
  case_a uuid;
  case_b uuid;
  case_e uuid;
  doc_id uuid;
  dec uuid;
  ai uuid;
  q1 uuid;
  q2 uuid;
  got text;
  others jsonb;
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "NOT_REQUIRED", "action": "PROCEED",
                     "reasons": [], "unverified": [], "report_due_date": null}';
  rule jsonb := '{"report_required": false, "linked_cash_total_aed": 30000, "linked_payment_count": 1, "window_days": 30}';
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}';
begin
  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into public.shops (name) values ('selftest b') returning id into shop_b;
    insert into auth.users (id, email) values (ann, 'selftest-ann8@mihak.test'), (bob, 'selftest-bob8@mihak.test'),
      (eve, 'selftest-eve8@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values
      (ann, shop, 'Ann', 'staff'), (bob, shop, 'Bob', 'staff'), (eve, shop_b, 'Eve', 'staff');
    set local role service_role;

    -- Another customer at Bob's counter, and one in another shop.
    case_b := public.open_case(bob);
    perform public.save_id_document(bob, case_b, doc || '{"document_number": "SELFTEST2", "full_name": "SELFF TEST"}',
      shop || '/' || case_b || '/1.bin', 1, repeat('b', 64), 'selftest', 1);
    perform public.record_payment(bob, case_b, 2800000, 'cash', now() - interval '2 days', 'dashboard');
    perform public.record_payment(bob, case_b, 1100000, 'card', now() - interval '2 days', 'dashboard');
    perform public.record_payment(bob, case_b, 1200000, 'cash', now() - interval '60 days', 'dashboard');
    case_e := public.open_case(eve);
    perform public.save_id_document(eve, case_e, doc || '{"document_number": "SELFTEST3", "full_name": "OTHER SHOP"}',
      shop_b || '/' || case_e || '/1.bin', 1, repeat('c', 64), 'selftest', 1);

    case_a := public.open_case(ann);
    doc_id := public.save_id_document(ann, case_a, doc, shop || '/' || case_a || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    perform public.record_payment(ann, case_a, 3000000, 'cash', now(), 'dashboard');
    rule := rule || jsonb_build_object('payment_ids',
      (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_a) -> 'payments') p));
    dec := public.save_checks(ann, case_a, doc_id, 'dashboard', rule, scr, proceed);
    ai := public.start_ai_review(dec, 'test-model', 'v3');

    others := public.load_connected_customers(ai);
    if jsonb_array_length(others) <> 1 or others -> 0 ->> 'full_name' <> 'SELFF TEST' or others::text ~ 'SELFTEST2' then
      raise exception 'Self-test: wrong connected customers: %', others;
    end if;
    if jsonb_array_length(others -> 0 -> 'cash') <> 1 or (others -> 0 -> 'cash' -> 0 ->> 'amount_fils')::int <> 2800000 then
      raise exception 'Self-test: wrong connected cash: %', others;
    end if;

    if public.log_ai_step(ai, 'get_case', null, 'Read the case') <> 1
       or public.log_ai_step(ai, 'search_lists', 'The name has another spelling', 'No close entry for SELF') <> 2 then
      raise exception 'Self-test: steps are not numbered in order';
    end if;
    got := 'none';
    begin update public.ai_steps set finding = 'Edited' where ai_review_id = ai; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: an AI step was edited'; end if;

    q1 := public.ai_ask_cashier(ai, 'PURCHASE_FOR');
    got := 'none';
    begin perform public.ai_ask_cashier(ai, 'MORE_PAYMENTS'); exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: two questions at once'; end if;
    if public.read_ai_answer(q1, false) is not null then raise exception 'Self-test: an answer from nowhere'; end if;
    got := 'none';
    begin perform public.answer_ai_question(bob, q1, 'SELF'); exception when sqlstate 'MH016' then got := 'MH016'; end;
    if got <> 'MH016' then raise exception 'Self-test: another cashier answered'; end if;
    perform public.answer_ai_question(ann, q1, 'OTHER');
    if public.read_ai_answer(q1, true) is distinct from 'OTHER' then raise exception 'Self-test: the answer was lost'; end if;
    got := 'none';
    begin perform public.answer_ai_question(ann, q1, 'SELF'); exception when sqlstate 'MH016' then got := 'MH016'; end;
    if got <> 'MH016' then raise exception 'Self-test: a question was answered twice'; end if;
    got := 'none';
    begin update public.ai_questions set answer = 'SELF' where id = q1; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: an answer was edited'; end if;

    -- Time runs out: closed without an answer, and a late click is refused.
    q2 := public.ai_ask_cashier(ai, 'MORE_PAYMENTS');
    if public.read_ai_answer(q2, true) is not null then raise exception 'Self-test: an answer from nowhere'; end if;
    got := 'none';
    begin perform public.answer_ai_question(ann, q2, 'YES'); exception when sqlstate 'MH016' then got := 'MH016'; end;
    if got <> 'MH016' then raise exception 'Self-test: a closed question was answered'; end if;
    got := 'none';
    begin perform public.ai_ask_cashier(ai, 'PHOTO_MATCH'); exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a third question'; end if;

    if not private.ai_running(dec) then raise exception 'Self-test: a working AI counts as stuck'; end if;
    perform public.finish_ai_review(ai, 'done', '{"risk": "medium", "recommendation": "review", "summary": "Buying for someone else.",
      "evidence": [], "draft_note": ""}', null);
    got := 'none';
    begin perform public.log_ai_step(ai, 'get_case', null, 'A step after the end'); exception when sqlstate 'MH013' then got := 'MH013'; end;
    if got <> 'MH013' then raise exception 'Self-test: a finished review logged a step'; end if;

    select string_agg(coalesce(a.data ->> 'kind', a.event), ' ' order by a.seq) into got
      from public.audit_log a where a.case_id = case_a and a.event in ('ai_output', 'question_answered');
    if got is distinct from 'review_started question_asked question_answered question_asked opinion' then
      raise exception 'Self-test: wrong audit trail: %', got;
    end if;
    if (select a.data -> 'steps' from public.audit_log a where a.case_id = case_a and a.data ->> 'kind' = 'opinion')
       is distinct from '["get_case", "search_lists"]'::jsonb then
      raise exception 'Self-test: the audit log is missing the steps';
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF[F ]|someone else|spelling') then
      raise exception 'Self-test: personal details or free text in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if has_function_privilege('anon', 'public.answer_ai_question(uuid, uuid, text)', 'execute')
     or has_table_privilege('anon', 'public.ai_steps', 'select') then
    raise exception 'Self-test: the browser key can reach the AI tables';
  end if;
  raise notice '0008 OK: AI steps, questions and connected customers work; wrong ones are refused';
end;
$$;

commit;

select '0008 OK: the AI investigator''s tables and functions are ready' as result;
