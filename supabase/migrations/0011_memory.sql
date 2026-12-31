-- 0011_memory.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0010 first. Works with the app version before it.
--
-- Mihak's memory: what the compliance officer told it to keep in mind.
--   ORDER  a standing order. The text is the end of "Hold the sale if ...", so
--          an order can only ever stop a sale, never let one through.
--   NOTE   background to remember. It changes no decision.
-- The AI proposes the words, an officer keeps them, and only an officer ends
-- them. Nothing is ever deleted or edited.
--   memories, memory_uses   what is remembered, and which holds came from it
--   propose_memory          the AI, while it answers a question
--   answer_memory           an officer: KEEP, DECLINE or END
--   load_memories, ai_hold_for_orders   the investigator, on every later sale

begin;

create table if not exists public.memories (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id),
  question_id  uuid not null references public.officer_questions (id), -- where it was said
  kind         text not null check (kind in ('ORDER', 'NOTE')),
  text         text not null check (length(trim(text)) between 5 and 300),
  customer_id  uuid, -- when it is about one customer
  status       text not null default 'proposed' check (status in ('proposed', 'active', 'declined', 'ended')),
  proposed_at  timestamptz not null default clock_timestamp(),
  answered_by  uuid,
  answered_at  timestamptz,
  ended_by     uuid,
  ended_at     timestamptz,
  check ((status = 'proposed') = (answered_at is null)),
  check ((status = 'ended') = (ended_at is not null)),
  check ((answered_at is null) = (answered_by is null) and (ended_at is null) = (ended_by is null)),
  constraint memories_customer_fk foreign key (customer_id, shop_id) references public.customers (id, shop_id),
  constraint memories_answered_fk foreign key (answered_by, shop_id) references public.staff (id, shop_id),
  constraint memories_ended_fk foreign key (ended_by, shop_id) references public.staff (id, shop_id)
);
create index if not exists memories_shop on public.memories (shop_id, status);
create index if not exists memories_question on public.memories (question_id);

-- Which standing orders a hold came from.
create table if not exists public.memory_uses (
  hold_id    uuid not null references public.holds (id),
  memory_id  uuid not null references public.memories (id),
  primary key (hold_id, memory_id)
);
create index if not exists memory_uses_memory on public.memory_uses (memory_id);

alter table public.memories enable row level security;
alter table public.memory_uses enable row level security;
revoke all on public.memories, public.memory_uses from anon, authenticated;

-- The words never change; a memory only moves forward.
create or replace function private.guard_memories()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a memory is not allowed: end it';
  end if;
  if not ((old.status = 'proposed' and new.status in ('active', 'declined'))
          or (old.status = 'active' and new.status = 'ended')) then
    raise exception 'A memory can only be kept, declined or ended';
  end if;
  if (to_jsonb(new) - array['status', 'answered_by', 'answered_at', 'ended_by', 'ended_at'])
     <> (to_jsonb(old) - array['status', 'answered_by', 'answered_at', 'ended_by', 'ended_at'])
     or (old.status = 'active' and (new.answered_by, new.answered_at) is distinct from (old.answered_by, old.answered_at)) then
    raise exception 'A memory cannot be edited';
  end if;
  return new;
end;
$$;
drop trigger if exists memories_guard on public.memories;
create trigger memories_guard before update or delete on public.memories
  for each row execute function private.guard_memories();
drop trigger if exists memories_no_truncate on public.memories;
create trigger memories_no_truncate before truncate on public.memories
  for each statement execute function private.forbid_change();
drop trigger if exists memory_uses_guard on public.memory_uses;
create trigger memory_uses_guard before update or delete or truncate on public.memory_uses
  for each statement execute function private.forbid_change();

-- One new reason for a hold, and one new audit event.
alter table public.holds drop constraint if exists holds_reason_code_check;
alter table public.holds add constraint holds_reason_code_check check (reason_code in (
  'STRUCTURING', 'NEAR_THRESHOLD', 'SCREENING_CONCERN', 'INCONSISTENT_DETAILS', 'UNUSUAL_PATTERN', 'STANDING_ORDER'));
alter table public.audit_log drop constraint if exists audit_log_event_check;
alter table public.audit_log add constraint audit_log_event_check check (event in (
  'case_opened', 'payment_recorded', 'payment_voided',
  'id_uploaded', 'id_extracted', 'id_unreadable',
  'rule_checked', 'screened', 'decided', 'report_drafted',
  'review_recorded', 'report_marked_submitted', 'case_closed',
  'ai_output', 'alert_sent', 'question_answered', 'same_person_answered', 'officer_asked',
  'memory_changed'));

-- ---------------------------------------------------------------------------
-- Functions (called by our server only)
-- ---------------------------------------------------------------------------

-- The AI suggests something to remember. It has no effect until an officer keeps it.
create or replace function public.propose_memory(p_question_id uuid, p_kind text, p_text text, p_customer_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_question public.officer_questions%rowtype := private.lock_running_question(p_question_id);
  v_id uuid;
begin
  if p_customer_id is not null and not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.shop_id = v_question.shop_id) then
    raise exception using errcode = 'MH001', message = 'propose_memory: not a customer of this shop';
  end if;
  if (select count(*) from public.memories m where m.question_id = v_question.id) >= 3 then
    raise exception using errcode = 'MH019', message = 'propose_memory: at most 3 per question';
  end if;
  insert into public.memories (shop_id, question_id, kind, text, customer_id)
    values (v_question.shop_id, v_question.id, p_kind, trim(p_text), p_customer_id) returning id into v_id;
  -- The words stay in the memories table: they may name a customer.
  perform public.append_audit(v_question.shop_id, jsonb_build_array(jsonb_build_object(
    'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', 'memory_proposed', 'memory_id', v_id, 'memory_kind', p_kind,
      'question_id', v_question.id))));
  return v_id;
end;
$$;

create or replace function public.answer_memory(p_officer_id uuid, p_memory_id uuid, p_answer text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_shop uuid;
  v_memory public.memories%rowtype;
begin
  -- The whole shop is locked: two officers can't both get past the limit below.
  select s.shop_id into v_shop from public.staff s
    where s.id = p_officer_id and s.role = 'compliance_officer';
  if not found then
    raise exception using errcode = 'MH009', message = 'answer_memory: not a compliance officer';
  end if;
  perform 1 from public.shops s where s.id = v_shop for update;

  select * into v_memory from public.memories m
    where m.id = p_memory_id and m.shop_id = v_shop
      and m.status = case when p_answer = 'END' then 'active' else 'proposed' end for update;
  -- Another shop's memory looks the same as none at all.
  if not found or p_answer not in ('KEEP', 'DECLINE', 'END') then
    raise exception using errcode = 'MH020', message = 'answer_memory: nothing to answer';
  end if;
  -- Every active order is judged on every sale: more would make cashiers wait.
  if p_answer = 'KEEP' and (select count(*) from public.memories m
      where m.shop_id = v_shop and m.kind = v_memory.kind and m.status = 'active')
      >= (case v_memory.kind when 'ORDER' then 10 else 50 end) then
    raise exception using errcode = 'MH019', message = 'answer_memory: memory is full';
  end if;

  if p_answer = 'END' then
    update public.memories set status = 'ended', ended_by = p_officer_id, ended_at = clock_timestamp()
      where id = v_memory.id;
  else
    update public.memories set status = case p_answer when 'KEEP' then 'active' else 'declined' end,
      answered_by = p_officer_id, answered_at = clock_timestamp() where id = v_memory.id;
  end if;
  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'actor', 'staff:' || p_officer_id, 'event', 'memory_changed',
    'data', jsonb_build_object('memory_id', v_memory.id, 'memory_kind', v_memory.kind, 'answer', p_answer))));
end;
$$;

-- What the investigator has to keep in mind for this sale: every active order,
-- and the notes about the shop or this customer.
create or replace function public.load_memories(p_ai_review_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
begin
  select c.* into v_case from public.ai_reviews r join public.cases c on c.id = r.case_id
    where r.id = p_ai_review_id and r.status = 'running';
  if not found then
    raise exception using errcode = 'MH013', message = 'load_memories: AI review not running';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'kind', m.kind, 'text', m.text, 'kept_at', m.answered_at, 'kept_by', s.display_name,
      'about', case when m.customer_id is not null then jsonb_build_object(
        'name', d.full_name, 'date_of_birth', d.date_of_birth,
        'this_customer', same.yes,
        'officer_said_different_person', private.link_answer(m.customer_id, v_case.customer_id) is not distinct from false) end,
      -- This order already stopped this very sale: it still does, or an officer
      -- cleared it and no payment came in since. Holding again would go in circles.
      'settled', exists (
        select 1 from public.memory_uses u join public.holds h on h.id = u.hold_id
        join public.ai_reviews r on r.id = h.ai_review_id join public.decisions de on de.id = r.decision_id
        where u.memory_id = m.id and h.case_id = v_case.id
          and (h.resolved_at is null or not exists (
            select 1 from public.payments p where p.case_id = v_case.id and p.voided_at is null
              and not (de.rule_result -> 'payment_ids') ? p.id::text)))
      ) order by m.answered_at, m.id)
    from public.memories m
    join public.staff s on s.id = m.answered_by
    left join lateral (select i.full_name, i.date_of_birth from public.id_documents i
                       where i.customer_id = m.customer_id order by i.created_at desc limit 1) d on true
    cross join lateral (select m.customer_id is not null and v_case.customer_id is not null
                          and m.customer_id in (select private.same_person(v_case.customer_id)) as yes) same
    where m.shop_id = v_case.shop_id and m.status = 'active'
      and (m.kind = 'ORDER' or m.customer_id is null or same.yes)), '[]'::jsonb);
end;
$$;

-- One hold for all the orders that apply to this sale.
create or replace function public.ai_hold_for_orders(p_ai_review_id uuid, p_memory_ids uuid[], p_evidence text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_hold uuid;
  v_shop uuid;
begin
  -- Checks that the AI is running on an open sale nobody decided on yet.
  v_hold := public.ai_place_hold(p_ai_review_id, 'STANDING_ORDER', p_evidence);
  select c.shop_id into v_shop from public.holds h join public.cases c on c.id = h.case_id where h.id = v_hold;
  insert into public.memory_uses (hold_id, memory_id)
    select v_hold, m.id from public.memories m
    where m.id = any (p_memory_ids) and m.shop_id = v_shop and m.kind = 'ORDER' and m.status = 'active';
  if not found then
    raise exception using errcode = 'MH020', message = 'ai_hold_for_orders: no such standing order';
  end if;
  return v_hold;
end;
$$;

-- Permissions: the server key only.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.propose_memory(uuid, text, text, uuid)', 'public.answer_memory(uuid, uuid, text)',
    'public.load_memories(uuid)', 'public.ai_hold_for_orders(uuid, uuid[], text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
revoke all on function private.guard_memories() from public, anon, authenticated;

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
  case_1 uuid; doc_1 uuid; dec uuid; cust uuid; rev uuid;
  q uuid; q_eve uuid;
  m_order uuid; m_note uuid; m_no uuid; m_eve uuid; m_extra uuid; hold_1 uuid;
  got text;
  n int;
  j jsonb;
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "NOT_REQUIRED", "action": "PROCEED",
                     "reasons": [], "unverified": [], "report_due_date": null}';
  opinion jsonb := '{"risk": "low", "recommendation": "proceed", "summary": "ok", "evidence": [], "draft_note": ""}';
  rule jsonb;
begin
  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into public.shops (name) values ('selftest b') returning id into shop_b;
    insert into auth.users (id, email) values (ann, 'selftest-ann11@mihak.test'),
      (olga, 'selftest-olga11@mihak.test'), (eve, 'selftest-eve11@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values (ann, shop, 'Ann', 'staff'),
      (olga, shop, 'Olga', 'compliance_officer'), (eve, shop_b, 'Eve', 'compliance_officer');
    set local role service_role;

    case_1 := public.open_case(ann);
    doc_1 := public.save_id_document(ann, case_1,
      '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
        "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}',
      shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    select customer_id into cust from public.cases where id = case_1;
    perform public.record_payment(ann, case_1, 1000000, 'cash', now(), 'dashboard');

    -- The AI proposes; only this shop's customers, at most 3 per question.
    q := public.ask_mihak(olga, 'Remember this', 'm', 'v1');
    q_eve := public.ask_mihak(eve, 'Remember this', 'm', 'v1');
    m_order := public.propose_memory(q, 'ORDER', 'SELF TEST comes back', cust);
    m_note := public.propose_memory(q, 'NOTE', 'Buys for a wedding', cust);
    m_no := public.propose_memory(q, 'ORDER', 'somebody sneezes', null);
    m_eve := public.propose_memory(q_eve, 'ORDER', 'anybody comes at all', null);
    got := '';
    begin perform public.propose_memory(q, 'NOTE', 'One too many', null); exception when sqlstate 'MH019' then got := got || 'a'; end;
    begin perform public.propose_memory(q_eve, 'ORDER', 'their customer', cust); exception when sqlstate 'MH001' then got := got || 'b'; end;
    -- Only an officer of the shop answers, and only once.
    begin perform public.answer_memory(ann, m_order, 'KEEP'); exception when sqlstate 'MH009' then got := got || 'c'; end;
    begin perform public.answer_memory(eve, m_order, 'KEEP'); exception when sqlstate 'MH020' then got := got || 'd'; end;
    begin perform public.answer_memory(olga, m_order, 'END'); exception when sqlstate 'MH020' then got := got || 'e'; end;
    perform public.answer_memory(olga, m_no, 'DECLINE');
    begin perform public.answer_memory(olga, m_no, 'KEEP'); exception when sqlstate 'MH020' then got := got || 'f'; end;
    begin perform public.answer_memory(olga, m_order, 'ERASE'); exception when sqlstate 'MH020' then got := got || 'g'; end;
    if got <> 'abcdefg' then raise exception 'Self-test: memory wrongly changed (refused only: %)', got; end if;

    rule := jsonb_build_object('report_required', false, 'linked_cash_total_aed', 10000, 'linked_payment_count', 1, 'window_days', 30,
      'payment_ids', (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_1) -> 'payments') p));
    dec := public.save_checks(ann, case_1, doc_1, 'dashboard', rule, scr, proceed);
    rev := public.start_ai_review(dec, 'm', 'v1');
    -- A proposal nobody kept has no effect.
    if public.load_memories(rev) <> '[]'::jsonb then raise exception 'Self-test: an unconfirmed memory is used'; end if;
    got := 'none';
    begin perform public.ai_hold_for_orders(rev, array[m_order], 'Came back, as ordered'); exception when sqlstate 'MH020' then got := 'MH020'; end;
    if got <> 'MH020' or exists (select 1 from public.holds h where h.case_id = case_1) then
      raise exception 'Self-test: held for an order nobody kept';
    end if;

    perform public.answer_memory(olga, m_order, 'KEEP');
    perform public.answer_memory(olga, m_note, 'KEEP');
    perform public.answer_memory(eve, m_eve, 'KEEP');
    j := public.load_memories(rev);
    if jsonb_array_length(j) <> 2 or (j #>> '{0,text}') <> 'SELF TEST comes back' or (j #>> '{0,kept_by}') <> 'Olga'
       or (j #> '{0,about,this_customer}') <> 'true' or (j #> '{0,settled}') <> 'false' or (j #>> '{1,kind}') <> 'NOTE' then
      raise exception 'Self-test: wrong memories: %', j;
    end if;

    got := '';
    -- Another shop's order, or a note, is no reason to hold.
    begin perform public.ai_hold_for_orders(rev, array[m_eve, m_note], 'Came back, as ordered'); exception when sqlstate 'MH020' then got := got || 'a'; end;
    hold_1 := public.ai_hold_for_orders(rev, array[m_order], 'Came back, as ordered');
    if (public.load_memories(rev) #> '{0,settled}') <> 'true' then raise exception 'Self-test: the same order would hold twice'; end if;
    perform public.finish_ai_review(rev, 'done', opinion, null);
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH011' then got := got || 'b'; end;
    begin perform public.load_memories(rev); exception when sqlstate 'MH013' then got := got || 'c'; end;
    if got <> 'abc' then raise exception 'Self-test: a standing order does not hold (refused only: %)', got; end if;

    -- Cleared by the officer: not again, unless more is paid.
    perform public.record_review(olga, dec, 'CLEARED', 'I know this customer', false);
    dec := public.save_checks(ann, case_1, doc_1, 'dashboard', rule, scr, proceed);
    rev := public.start_ai_review(dec, 'm', 'v1');
    if (public.load_memories(rev) #> '{0,settled}') <> 'true' then raise exception 'Self-test: a cleared order comes back'; end if;
    perform public.record_payment(ann, case_1, 1000000, 'cash', now(), 'dashboard');
    if (public.load_memories(rev) #> '{0,settled}') <> 'false' then raise exception 'Self-test: a new payment escapes the order'; end if;

    -- Ended: no effect from now on, still on record, nothing editable.
    perform public.answer_memory(olga, m_order, 'END');
    got := '';
    if jsonb_array_length(public.load_memories(rev)) = 1 then got := got || 'a'; end if;
    begin perform public.answer_memory(olga, m_order, 'END'); exception when sqlstate 'MH020' then got := got || 'b'; end;
    begin update public.memories set status = 'active', ended_by = null, ended_at = null where id = m_order; exception when others then got := got || 'c'; end;
    begin update public.memories set text = 'Something else', status = 'ended', ended_by = olga, ended_at = now() where id = m_note; exception when others then got := got || 'd'; end;
    begin delete from public.memories where id = m_note; exception when others then got := got || 'e'; end;
    begin delete from public.memory_uses where hold_id = hold_1; exception when others then got := got || 'f'; end;
    if got <> 'abcdef' then raise exception 'Self-test: memory is not permanent (refused only: %)', got; end if;
    perform public.finish_question(q, 'done', 'Ok', null, null, null);
    got := 'none';
    begin perform public.propose_memory(q, 'NOTE', 'Too late now', null); exception when sqlstate 'MH013' then got := 'MH013'; end;
    if got <> 'MH013' then raise exception 'Self-test: proposed after the answer'; end if;

    -- At most 10 active orders.
    for i in 1 .. 11 loop
      q := public.ask_mihak(olga, 'Remember this', 'm', 'v1');
      m_extra := public.propose_memory(q, 'ORDER', 'order number ' || i, null);
      perform public.finish_question(q, 'done', 'Ok', null, null, null);
      if i <= 10 then perform public.answer_memory(olga, m_extra, 'KEEP'); end if;
    end loop;
    got := 'none';
    begin perform public.answer_memory(olga, m_extra, 'KEEP'); exception when sqlstate 'MH019' then got := 'MH019'; end;
    if got <> 'MH019' then raise exception 'Self-test: no limit on orders'; end if;

    select count(*) into n from public.audit_log a where a.shop_id = shop and a.event = 'memory_changed' and a.actor = 'staff:' || olga;
    if n <> 14 then raise exception 'Self-test: % memory changes logged instead of 14', n; end if;
    if not exists (select 1 from public.audit_log a where a.case_id = case_1 and a.data ->> 'kind' = 'hold_placed'
                   and a.data ->> 'reason_code' = 'STANDING_ORDER') then
      raise exception 'Self-test: the hold is missing from the audit log';
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|wedding|sneezes|as ordered') then
      raise exception 'Self-test: personal details in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  if has_function_privilege('anon', 'public.answer_memory(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.propose_memory(uuid, text, text, uuid)', 'execute')
     or has_table_privilege('anon', 'public.memories', 'select')
     or has_table_privilege('authenticated', 'public.memory_uses', 'select') then
    raise exception 'Self-test: the browser key can reach the memory';
  end if;
  raise notice '0011 OK: Mihak has a memory';
end;
$$;

commit;

select '0011 OK: Mihak remembers what an officer tells it, and orders can only hold' as result;
