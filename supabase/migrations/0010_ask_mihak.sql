-- 0010_ask_mihak.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0009 first. Works with the app version before it.
--
-- "Ask Mihak": the compliance officer gives the AI a job in their own words and
-- the AI picks its own steps. Same limits as the investigator: it can read this
-- shop's records and pause a sale. It can't clear, release, link or file.
--   officer_questions       each question with its answer, kept forever
--   officer_question_steps  what the AI did, in order, written by our code
--   ask_mihak               a new question (officers only, one at a time, 100 a day)
--   log_question_step  hold_from_question  finish_question   used while it works
-- holds now come from either an AI review or a question. Everything that already
-- waits for holds (finishing, reviewing, the officer's queue) works unchanged.

begin;

create table if not exists public.officer_questions (
  id              uuid primary key default gen_random_uuid(),
  shop_id         uuid not null references public.shops (id),
  officer_id      uuid not null,
  question        text not null check (length(trim(question)) between 3 and 500),
  status          text not null default 'running' check (status in ('running', 'done', 'failed')),
  model           text not null check (length(model) between 1 and 100),
  prompt_version  text not null check (length(prompt_version) between 1 and 40),
  asked_at        timestamptz not null default clock_timestamp(),
  finished_at     timestamptz,
  answer          text check (length(answer) between 1 and 4000),
  draft           text check (length(draft) between 1 and 2000), -- text the officer may copy
  links           jsonb not null default '[]' check (jsonb_typeof(links) = 'array' and jsonb_array_length(links) <= 8),
  failure         text check (failure ~ '^[a-z_]{1,40}$'), -- a code, never free text
  check ((status = 'running') = (finished_at is null)),
  check ((status = 'done') = (answer is not null)),
  check ((status = 'failed') = (failure is not null)),
  constraint officer_questions_staff_fk foreign key (officer_id, shop_id) references public.staff (id, shop_id)
);
create index if not exists officer_questions_recent on public.officer_questions (officer_id, asked_at desc);
create index if not exists officer_questions_shop on public.officer_questions (shop_id, asked_at desc);

create table if not exists public.officer_question_steps (
  question_id  uuid not null references public.officer_questions (id),
  step_no      int not null check (step_no between 1 and 40),
  tool         text not null check (tool ~ '^[a-z_]{1,40}$'),
  why          text check (length(why) <= 300),          -- the AI's own words
  finding      text not null check (length(finding) between 1 and 600), -- our code's words
  created_at   timestamptz not null default clock_timestamp(),
  primary key (question_id, step_no)
);

alter table public.officer_questions enable row level security;
alter table public.officer_question_steps enable row level security;
revoke all on public.officer_questions, public.officer_question_steps from anon, authenticated;

-- An answer is written once; the question itself never changes.
create or replace function private.guard_officer_questions()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a question is not allowed';
  end if;
  if old.status <> 'running' then
    raise exception 'A finished answer is permanent';
  end if;
  if (to_jsonb(new) - array['status', 'finished_at', 'answer', 'draft', 'links', 'failure'])
     <> (to_jsonb(old) - array['status', 'finished_at', 'answer', 'draft', 'links', 'failure']) then
    raise exception 'Only the answer to a running question may be written';
  end if;
  return new;
end;
$$;
drop trigger if exists officer_questions_guard on public.officer_questions;
create trigger officer_questions_guard before update or delete on public.officer_questions
  for each row execute function private.guard_officer_questions();
drop trigger if exists officer_questions_no_truncate on public.officer_questions;
create trigger officer_questions_no_truncate before truncate on public.officer_questions
  for each statement execute function private.forbid_change();
drop trigger if exists officer_question_steps_guard on public.officer_question_steps;
create trigger officer_question_steps_guard before update or delete or truncate on public.officer_question_steps
  for each statement execute function private.forbid_change();

-- A hold comes from exactly one place: an AI review, or a question.
alter table public.holds alter column ai_review_id drop not null;
alter table public.holds add column if not exists question_id uuid references public.officer_questions (id);
alter table public.holds drop constraint if exists holds_one_source;
alter table public.holds add constraint holds_one_source check (num_nonnulls(ai_review_id, question_id) = 1);

-- One new audit event: the officer asked. The words stay in the table.
alter table public.audit_log drop constraint if exists audit_log_event_check;
alter table public.audit_log add constraint audit_log_event_check check (event in (
  'case_opened', 'payment_recorded', 'payment_voided',
  'id_uploaded', 'id_extracted', 'id_unreadable',
  'rule_checked', 'screened', 'decided', 'report_drafted',
  'review_recorded', 'report_marked_submitted', 'case_closed',
  'ai_output', 'alert_sent', 'question_answered', 'same_person_answered', 'officer_asked'));

-- ---------------------------------------------------------------------------
-- Functions (called by our server only)
-- ---------------------------------------------------------------------------

create or replace function public.ask_mihak(p_officer_id uuid, p_question text, p_model text, p_prompt_version text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_shop uuid;
  v_id uuid;
begin
  -- Locked, so two clicks at once can't both get past the checks below.
  select s.shop_id into v_shop from public.staff s
    where s.id = p_officer_id and s.role = 'compliance_officer' for update;
  if not found then
    raise exception using errcode = 'MH009', message = 'ask_mihak: not a compliance officer';
  end if;
  -- A question stuck for over 2 minutes no longer blocks the next one.
  if exists (select 1 from public.officer_questions q where q.officer_id = p_officer_id
             and q.status = 'running' and q.asked_at > clock_timestamp() - interval '2 minutes') then
    raise exception using errcode = 'MH017', message = 'ask_mihak: still working on the last question';
  end if;
  -- Every question costs AI credit.
  if (select count(*) from public.officer_questions q
      where q.shop_id = v_shop and q.asked_at > clock_timestamp() - interval '1 day') >= 100 then
    raise exception using errcode = 'MH018', message = 'ask_mihak: daily limit reached';
  end if;

  insert into public.officer_questions (shop_id, officer_id, question, model, prompt_version)
    values (v_shop, p_officer_id, trim(p_question), p_model, p_prompt_version) returning id into v_id;
  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'actor', 'staff:' || p_officer_id, 'event', 'officer_asked',
    'data', jsonb_build_object('question_id', v_id, 'model', p_model, 'prompt_version', p_prompt_version))));
  return v_id;
end;
$$;

create or replace function private.lock_running_question(p_question_id uuid)
returns public.officer_questions
language plpgsql
set search_path = ''
as $$
declare
  v_question public.officer_questions%rowtype;
begin
  select * into v_question from public.officer_questions q
    where q.id = p_question_id and q.status = 'running' for update;
  if not found then
    raise exception using errcode = 'MH013', message = 'the AI is not working on this question';
  end if;
  return v_question;
end;
$$;

create or replace function public.log_question_step(p_question_id uuid, p_tool text, p_why text, p_finding text)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_question public.officer_questions%rowtype := private.lock_running_question(p_question_id);
  v_no int;
begin
  select coalesce(max(s.step_no), 0) + 1 into v_no from public.officer_question_steps s where s.question_id = v_question.id;
  insert into public.officer_question_steps (question_id, step_no, tool, why, finding)
    values (v_question.id, v_no, p_tool, nullif(trim(p_why), ''), p_finding);
  return v_no;
end;
$$;

-- The AI pauses an open sale of the officer's own shop, before anyone decided on
-- it. Ended only by an officer's review, like every other hold.
create or replace function public.hold_from_question(p_question_id uuid, p_case_id uuid, p_reason_code text, p_evidence text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_question public.officer_questions%rowtype := private.lock_running_question(p_question_id);
  v_case public.cases%rowtype;
  v_decision uuid;
  v_hold uuid;
begin
  -- A sale of another shop looks the same as no sale at all.
  select * into v_case from public.cases c
    where c.id = p_case_id and c.shop_id = v_question.shop_id and c.status = 'open' for update;
  if not found then
    raise exception using errcode = 'MH001', message = 'hold_from_question: not an open sale of this shop';
  end if;
  select d.id into v_decision from public.decisions d where d.case_id = v_case.id order by d.decided_at desc limit 1;
  -- Only a review ends a hold, and a review needs a check.
  if v_decision is null then
    raise exception using errcode = 'MH004', message = 'hold_from_question: this sale has no check yet';
  end if;
  if exists (select 1 from public.reviews r where r.decision_id = v_decision) then
    raise exception using errcode = 'MH005', message = 'hold_from_question: an officer already decided';
  end if;
  if exists (select 1 from public.holds h where h.case_id = v_case.id and h.resolved_at is null) then
    raise exception using errcode = 'MH011', message = 'hold_from_question: already on hold';
  end if;

  insert into public.holds (case_id, question_id, reason_code, evidence)
    values (v_case.id, v_question.id, p_reason_code, trim(p_evidence)) returning id into v_hold;
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', 'hold_placed', 'hold_id', v_hold,
      'question_id', v_question.id, 'reason_code', p_reason_code))));
  return v_hold;
end;
$$;

create or replace function public.finish_question(
  p_question_id uuid, p_status text, p_answer text, p_draft text, p_links jsonb, p_failure text
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_question public.officer_questions%rowtype := private.lock_running_question(p_question_id);
begin
  update public.officer_questions set
    status = p_status, finished_at = clock_timestamp(), answer = nullif(trim(p_answer), ''),
    draft = nullif(trim(p_draft), ''), links = coalesce(p_links, '[]'::jsonb), failure = p_failure
    where id = v_question.id;
  perform public.append_audit(v_question.shop_id, jsonb_build_array(jsonb_build_object(
    'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', case when p_status = 'done' then 'answer' else 'answer_failed' end,
      'question_id', v_question.id, 'failure', p_failure,
      'steps', coalesce((select jsonb_agg(s.tool order by s.step_no) from public.officer_question_steps s
                         where s.question_id = v_question.id), '[]'::jsonb),
      'holds', (select count(*) from public.holds h where h.question_id = v_question.id)))));
end;
$$;

-- Permissions: the server key only.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.ask_mihak(uuid, text, text, text)', 'private.lock_running_question(uuid)',
    'public.log_question_step(uuid, text, text, text)', 'public.hold_from_question(uuid, uuid, text, text)',
    'public.finish_question(uuid, text, text, text, jsonb, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
revoke all on function private.guard_officer_questions() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Self-test, as the server key. Always rolled back.
-- ---------------------------------------------------------------------------
do $$
declare
  shop uuid;
  shop_b uuid;
  ann uuid := gen_random_uuid();   -- cashier
  olga uuid := gen_random_uuid();  -- compliance officer
  eve uuid := gen_random_uuid();   -- compliance officer of another shop
  case_1 uuid; doc_1 uuid; dec uuid;
  q uuid; q_eve uuid;
  got text;
  n int;
  rule jsonb;
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "NOT_REQUIRED", "action": "PROCEED",
                     "reasons": [], "unverified": [], "report_due_date": null}';
begin
  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into public.shops (name) values ('selftest b') returning id into shop_b;
    insert into auth.users (id, email) values (ann, 'selftest-ann10@mihak.test'),
      (olga, 'selftest-olga10@mihak.test'), (eve, 'selftest-eve10@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values (ann, shop, 'Ann', 'staff'),
      (olga, shop, 'Olga', 'compliance_officer'), (eve, shop_b, 'Eve', 'compliance_officer');
    set local role service_role;

    -- Officers only, one question at a time.
    got := '';
    begin perform public.ask_mihak(ann, 'What needs me today?', 'm', 'v1'); exception when sqlstate 'MH009' then got := got || 'a'; end;
    q := public.ask_mihak(olga, '  What needs SELFTEST today?  ', 'm', 'v1');
    begin perform public.ask_mihak(olga, 'And now?', 'm', 'v1'); exception when sqlstate 'MH017' then got := got || 'b'; end;
    if got <> 'ab' then raise exception 'Self-test: a question was wrongly accepted (refused only: %)', got; end if;
    q_eve := public.ask_mihak(eve, 'What needs me today?', 'm', 'v1');

    case_1 := public.open_case(ann);
    doc_1 := public.save_id_document(ann, case_1,
      '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
        "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}',
      shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    perform public.record_payment(ann, case_1, 3000000, 'cash', now(), 'dashboard');

    got := 'none';
    begin perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH004' then got := 'MH004'; end;
    if got <> 'MH004' then raise exception 'Self-test: held a sale nobody could release'; end if;

    rule := jsonb_build_object('report_required', false, 'linked_cash_total_aed', 30000, 'linked_payment_count', 1, 'window_days', 30,
      'payment_ids', (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_1) -> 'payments') p));
    dec := public.save_checks(ann, case_1, doc_1, 'dashboard', rule, scr, proceed);

    -- Another shop's sale can't be held; its own can, once.
    got := '';
    begin perform public.hold_from_question(q_eve, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH001' then got := got || 'a'; end;
    if public.log_question_step(q, 'todays_work', 'To see what waits', 'Looked at SELF TEST.') <> 1
       or public.log_question_step(q, 'hold_sale', null, 'Put the sale on hold.') <> 2 then
      raise exception 'Self-test: wrong step numbers';
    end if;
    perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?');
    begin perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH011' then got := got || 'b'; end;
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH011' then got := got || 'c'; end;
    if got <> 'abc' then raise exception 'Self-test: a hold from the chat does not hold (refused only: %)', got; end if;

    perform public.finish_question(q, 'done', 'One sale waits for you: SELF TEST.', '', '[{"kind": "review"}]', null);
    -- Finished: nothing more can be written, held or changed.
    got := '';
    begin perform public.log_question_step(q, 'todays_work', null, 'Late'); exception when sqlstate 'MH013' then got := got || 'a'; end;
    begin perform public.finish_question(q, 'done', 'Another answer', null, null, null); exception when sqlstate 'MH013' then got := got || 'b'; end;
    begin perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH013' then got := got || 'c'; end;
    begin update public.officer_questions set answer = 'Edited' where id = q; exception when others then got := got || 'd'; end;
    begin delete from public.officer_questions where id = q_eve; exception when others then got := got || 'e'; end;
    begin update public.officer_question_steps set finding = 'Edited' where question_id = q; exception when others then got := got || 'f'; end;
    begin update public.officer_questions set question = 'Edited' where id = q_eve; exception when others then got := got || 'g'; end;
    begin insert into public.holds (case_id, reason_code, evidence) values (case_1, 'STRUCTURING', 'From nowhere at all'); exception when check_violation then got := got || 'h'; end;
    if got <> 'abcdefgh' then raise exception 'Self-test: a finished question changed (refused only: %)', got; end if;

    -- The officer's review ends the hold; after it, no new one.
    perform public.record_review(olga, dec, 'CLEARED', 'Looked at both passports', false);
    if exists (select 1 from public.holds h where h.case_id = case_1 and h.resolved_at is null) then
      raise exception 'Self-test: the review did not end the hold';
    end if;
    q := public.ask_mihak(olga, 'Hold that sale', 'm', 'v1');
    got := 'none';
    begin perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH005' then got := 'MH005'; end;
    if got <> 'MH005' then raise exception 'Self-test: held a sale the officer already decided'; end if;
    perform public.finish_question(q, 'failed', null, null, null, 'timeout');
    perform public.finish_case(ann, case_1);
    q := public.ask_mihak(olga, 'Hold that sale', 'm', 'v1');
    got := 'none';
    begin perform public.hold_from_question(q, case_1, 'STRUCTURING', 'Two passports, one person?'); exception when sqlstate 'MH001' then got := 'MH001'; end;
    if got <> 'MH001' then raise exception 'Self-test: held a finished sale'; end if;
    perform public.finish_question(q, 'failed', null, null, null, 'timeout');

    -- The daily limit (this shop has 3 questions so far).
    for i in 4 .. 100 loop
      q := public.ask_mihak(olga, 'Again', 'm', 'v1');
      perform public.finish_question(q, 'failed', null, null, null, 'timeout');
    end loop;
    got := 'none';
    begin perform public.ask_mihak(olga, 'One too many', 'm', 'v1'); exception when sqlstate 'MH018' then got := 'MH018'; end;
    if got <> 'MH018' then raise exception 'Self-test: no daily limit'; end if;

    select count(*) into n from public.audit_log a where a.shop_id = shop and a.event = 'officer_asked' and a.actor = 'staff:' || olga;
    if n <> 100 then raise exception 'Self-test: % questions logged instead of 100', n; end if;
    select a.data ->> 'steps' || (a.data ->> 'holds') into got from public.audit_log a
      where a.shop_id = shop and a.actor = 'agent' and a.data ->> 'kind' = 'answer';
    if got is distinct from '["todays_work", "hold_sale"]1' then raise exception 'Self-test: wrong answer in the audit log: %', got; end if;
    if not exists (select 1 from public.audit_log a where a.case_id = case_1 and a.data ->> 'kind' = 'hold_placed' and a.data ? 'question_id') then
      raise exception 'Self-test: the hold is missing from the audit log';
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|Two passports') then
      raise exception 'Self-test: personal details in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if has_function_privilege('anon', 'public.ask_mihak(uuid, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.hold_from_question(uuid, uuid, text, text)', 'execute')
     or has_table_privilege('anon', 'public.officer_questions', 'select')
     or has_table_privilege('authenticated', 'public.officer_question_steps', 'select') then
    raise exception 'Self-test: the browser key can reach the questions';
  end if;
  raise notice '0010 OK: officers can ask Mihak';
end;
$$;

commit;

select '0010 OK: officers can ask Mihak, and it can only read and hold' as result;
