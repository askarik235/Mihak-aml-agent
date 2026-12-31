-- 0006_ai_watcher.sql
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to run again. Needs 0001 to 0005 first.
--
-- The AI watcher (decided 22 Dec): after every check an AI agent looks at
-- the case. It writes an opinion and MAY add a hold. It can never clear,
-- release or lower anything: code sets the floor, the AI can only raise it,
-- a human compliance officer has the last word.
--   ai_reviews       one per check: running -> done | failed, the AI's opinion
--   holds            AI holds; only a compliance officer's review resolves one
--   start_ai_review  load_ai_context  ai_place_hold  finish_ai_review
--   claim_alert      record one alert per check (email), never twice
--   record_review    now also resolves holds, and waits for a running AI
--   finish_case      now also refuses with an open hold or a running AI
-- New error codes:
--   MH011 an AI hold is still open      MH012 the AI is still reviewing
--   MH013 AI review not running (finished, or not this case's)

begin;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.ai_reviews (
  id              uuid primary key default gen_random_uuid(),
  case_id         uuid not null references public.cases (id),
  decision_id     uuid not null unique references public.decisions (id), -- one per check
  status          text not null default 'running' check (status in ('running', 'done', 'failed')),
  started_at      timestamptz not null default clock_timestamp(),
  finished_at     timestamptz,
  model           text not null check (length(model) between 1 and 100),
  prompt_version  text not null check (length(prompt_version) between 1 and 40),
  -- The opinion. Advice for the officer, never a decision.
  risk            text check (risk in ('low', 'medium', 'high')),
  recommendation  text check (recommendation in ('proceed', 'review', 'escalate')),
  summary         text check (length(summary) between 1 and 2000),
  evidence        jsonb check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 10),
  draft_note      text check (length(draft_note) <= 2000),
  failure         text check (failure ~ '^[a-z_]{1,40}$'), -- a code, never free text
  alert_sent_at   timestamptz,
  check ((status = 'running') = (finished_at is null)),
  check ((status = 'done') = (risk is not null and recommendation is not null and summary is not null)),
  check ((status = 'failed') = (failure is not null))
);
create index if not exists ai_reviews_case on public.ai_reviews (case_id);

create table if not exists public.holds (
  id            uuid primary key default gen_random_uuid(),
  case_id       uuid not null references public.cases (id),
  ai_review_id  uuid not null references public.ai_reviews (id),
  reason_code   text not null check (reason_code in (
                  'STRUCTURING', 'NEAR_THRESHOLD', 'SCREENING_CONCERN', 'INCONSISTENT_DETAILS', 'UNUSUAL_PATTERN')),
  evidence      text not null check (length(trim(evidence)) between 10 and 1000),
  placed_at     timestamptz not null default clock_timestamp(),
  -- Resolved only by a compliance officer's review, once.
  resolved_at   timestamptz,
  review_id     uuid references public.reviews (id),
  resolution    text check (resolution in ('CLEARED', 'ESCALATED')),
  check ((resolved_at is null) = (review_id is null) and (resolved_at is null) = (resolution is null))
);
create index if not exists holds_case on public.holds (case_id);

-- Server key only (0001 does this for every new table too; said here so it
-- doesn't depend on that).
alter table public.ai_reviews enable row level security;
alter table public.holds enable row level security;
revoke all on public.ai_reviews, public.holds from anon, authenticated;

-- An opinion is written once; afterwards only alert_sent_at may be set, once.
create or replace function private.guard_ai_reviews()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting an AI review is not allowed';
  end if;
  if old.status = 'running' then
    if (to_jsonb(new) - array['status', 'finished_at', 'risk', 'recommendation', 'summary', 'evidence', 'draft_note', 'failure'])
       <> (to_jsonb(old) - array['status', 'finished_at', 'risk', 'recommendation', 'summary', 'evidence', 'draft_note', 'failure']) then
      raise exception 'Only the outcome of a running AI review may be written';
    end if;
  elsif (to_jsonb(new) - 'alert_sent_at') <> (to_jsonb(old) - 'alert_sent_at') or old.alert_sent_at is not null then
    raise exception 'A finished AI review is permanent (only the alert time may be set, once)';
  end if;
  return new;
end;
$$;

-- A hold is never deleted or edited; it is resolved once, by a review.
create or replace function private.guard_holds()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Deleting a hold is not allowed';
  end if;
  if old.resolved_at is not null then
    raise exception 'This hold is already resolved';
  end if;
  if (to_jsonb(new) - array['resolved_at', 'review_id', 'resolution'])
     <> (to_jsonb(old) - array['resolved_at', 'review_id', 'resolution']) then
    raise exception 'A hold cannot be edited, only resolved by a review';
  end if;
  return new;
end;
$$;

drop trigger if exists ai_reviews_guard on public.ai_reviews;
create trigger ai_reviews_guard before update or delete on public.ai_reviews
  for each row execute function private.guard_ai_reviews();
drop trigger if exists holds_guard on public.holds;
create trigger holds_guard before update or delete on public.holds
  for each row execute function private.guard_holds();
drop trigger if exists ai_reviews_no_truncate on public.ai_reviews;
create trigger ai_reviews_no_truncate before truncate on public.ai_reviews
  for each statement execute function private.forbid_change();
drop trigger if exists holds_no_truncate on public.holds;
create trigger holds_no_truncate before truncate on public.holds
  for each statement execute function private.forbid_change();

-- One new audit event: an alert went out.
alter table public.audit_log drop constraint if exists audit_log_event_check;
alter table public.audit_log add constraint audit_log_event_check check (event in (
  'case_opened', 'payment_recorded', 'payment_voided',
  'id_uploaded', 'id_extracted', 'id_unreadable',
  'rule_checked', 'screened', 'decided', 'report_drafted',
  'review_recorded', 'report_marked_submitted', 'case_closed',
  'ai_output', 'alert_sent'));

-- ---------------------------------------------------------------------------
-- Shared checks
-- ---------------------------------------------------------------------------

-- The AI of this check is still working (and not stuck: after 90 seconds a
-- running review no longer blocks anyone; the code's decision still stands).
create or replace function private.ai_running(p_decision_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.ai_reviews r
                 where r.decision_id = p_decision_id and r.status = 'running'
                   and r.started_at > clock_timestamp() - interval '90 seconds');
$$;

-- ---------------------------------------------------------------------------
-- The watcher's functions (called by our server only)
-- ---------------------------------------------------------------------------

-- Starts the AI review of the newest check of an open case. Returns null if
-- this check already has one (two tabs, a retry): never two AIs on one check.
create or replace function public.start_ai_review(p_decision_id uuid, p_model text, p_prompt_version text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
  v_review uuid;
begin
  select c.* into v_case from public.cases c join public.decisions d on d.case_id = c.id
    where d.id = p_decision_id and c.status = 'open'
      and not exists (select 1 from public.decisions n where n.case_id = c.id and n.decided_at > d.decided_at)
    for update of c;
  if not found then
    return null; -- closed, or already checked again: nothing to review
  end if;

  insert into public.ai_reviews (case_id, decision_id, model, prompt_version)
    values (v_case.id, p_decision_id, p_model, p_prompt_version)
    on conflict (decision_id) do nothing
    returning id into v_review;
  if v_review is null then
    return null;
  end if;

  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', 'review_started', 'ai_review_id', v_review,
      'decision_id', p_decision_id, 'model', p_model, 'prompt_version', p_prompt_version))));
  return v_review;
end;
$$;

-- Everything the AI may read about one check, in one call. Leaves out the
-- passport number and the photo: the AI doesn't need them.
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
      where v_case.customer_id is not null and c.customer_id = v_case.customer_id and c.id <> v_case.id), '[]'::jsonb)
  );
end;
$$;

-- The AI pauses the sale. Only while its review is running, only on an open
-- case, at most 3 per review, and not once an officer has already reviewed.
create or replace function public.ai_place_hold(p_ai_review_id uuid, p_reason_code text, p_evidence text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_case public.cases%rowtype;
  v_hold uuid;
begin
  select * into v_review from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running';
  select * into v_case from public.cases c where c.id = v_review.case_id and c.status = 'open' for update;
  if v_review.id is null or v_case.id is null
     or exists (select 1 from public.reviews x where x.decision_id = v_review.decision_id) then
    raise exception using errcode = 'MH013', message = 'ai_place_hold: AI review not running';
  end if;
  if (select count(*) from public.holds h where h.ai_review_id = p_ai_review_id) >= 3 then
    raise exception 'ai_place_hold: at most 3 holds per review';
  end if;

  insert into public.holds (case_id, ai_review_id, reason_code, evidence)
    values (v_case.id, p_ai_review_id, p_reason_code, trim(p_evidence))
    returning id into v_hold;
  -- The evidence text stays in the holds table: it may name the customer.
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'agent', 'event', 'ai_output',
    'data', jsonb_build_object('kind', 'hold_placed', 'hold_id', v_hold,
      'ai_review_id', p_ai_review_id, 'reason_code', p_reason_code))));
  return v_hold;
end;
$$;

-- Ends a running review with an opinion ('done') or a failure code ('failed').
create or replace function public.finish_ai_review(p_ai_review_id uuid, p_status text, p_opinion jsonb, p_failure text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_shop uuid;
begin
  select * into v_review from public.ai_reviews r where r.id = p_ai_review_id and r.status = 'running' for update;
  if not found then
    raise exception using errcode = 'MH013', message = 'finish_ai_review: AI review not running';
  end if;
  select c.shop_id into v_shop from public.cases c where c.id = v_review.case_id;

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

  -- Outcome codes only; the written opinion stays in ai_reviews.
  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'case_id', v_review.case_id, 'actor', 'agent', 'event', 'ai_output',
    'data', case when p_status = 'done'
      then jsonb_build_object('kind', 'opinion', 'ai_review_id', p_ai_review_id,
             'risk', p_opinion ->> 'risk', 'recommendation', p_opinion ->> 'recommendation',
             'holds', (select count(*) from public.holds h where h.ai_review_id = p_ai_review_id))
      else jsonb_build_object('kind', 'failed', 'ai_review_id', p_ai_review_id, 'failure', p_failure) end)));
end;
$$;

-- Claims the alert of one AI review before it is sent: true the first time,
-- false after. Claim first, so two runs can never send it twice.
create or replace function public.claim_alert(p_ai_review_id uuid, p_channel text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_review public.ai_reviews%rowtype;
  v_shop uuid;
begin
  select * into v_review from public.ai_reviews r
    where r.id = p_ai_review_id and r.status <> 'running' and r.alert_sent_at is null
    for update;
  if not found then
    return false;
  end if;
  update public.ai_reviews set alert_sent_at = clock_timestamp() where id = p_ai_review_id;
  select c.shop_id into v_shop from public.cases c where c.id = v_review.case_id;
  perform public.append_audit(v_shop, jsonb_build_array(jsonb_build_object(
    'case_id', v_review.case_id, 'actor', 'system', 'event', 'alert_sent',
    'data', jsonb_build_object('ai_review_id', p_ai_review_id, 'channel', p_channel))));
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reviews and finishing, now aware of holds and the AI
-- ---------------------------------------------------------------------------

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
  v_holds int;
begin
  select * into v_decision from public.decisions d where d.id = p_decision_id;
  select * into v_case from public.cases c where c.id = v_decision.case_id for update;
  -- Only the newest check of an open case, and only one that asked for a
  -- person: the code paused or stopped it, or an AI hold is open.
  if v_decision.id is null or v_case.status <> 'open'
     or exists (select 1 from public.decisions n where n.case_id = v_case.id and n.decided_at > v_decision.decided_at)
     or (v_decision.action not in ('PAUSE_FOR_REVIEW', 'STOP_AND_ESCALATE')
         and not exists (select 1 from public.holds h where h.case_id = v_case.id and h.resolved_at is null)) then
    raise exception using errcode = 'MH008', message = 'record_review: nothing to review here';
  end if;
  if not exists (select 1 from public.staff s
                 where s.id = p_officer_id and s.shop_id = v_case.shop_id and s.role = 'compliance_officer') then
    raise exception using errcode = 'MH009', message = 'record_review: not a compliance officer of this shop';
  end if;
  if exists (select 1 from public.reviews r where r.decision_id = p_decision_id) then
    raise exception using errcode = 'MH005', message = 'record_review: already reviewed';
  end if;
  -- Decide on everything at once: wait until the AI has said its piece.
  if private.ai_running(p_decision_id) then
    raise exception using errcode = 'MH012', message = 'record_review: the AI is still reviewing';
  end if;

  insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason, ai_draft_used)
    values (v_case.id, p_decision_id, p_officer_id, p_disposition, trim(p_reason), p_ai_draft_used)
    returning id into v_review;
  -- The officer's decision resolves every open hold on the case.
  update public.holds set resolved_at = clock_timestamp(), review_id = v_review, resolution = p_disposition
    where case_id = v_case.id and resolved_at is null;
  get diagnostics v_holds = row_count;

  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_officer_id, 'event', 'review_recorded',
    'data', jsonb_build_object('review_id', v_review, 'decision_id', p_decision_id,
      'disposition', p_disposition, 'ai_draft_used', p_ai_draft_used, 'holds_resolved', v_holds))));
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
  if private.ai_running(v_decision.id) then
    raise exception using errcode = 'MH012', message = 'finish_case: the AI is still reviewing';
  end if;
  if exists (select 1 from public.holds h where h.case_id = v_case.id and h.resolved_at is null) then
    raise exception using errcode = 'MH011', message = 'finish_case: an AI hold is open';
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

-- ---------------------------------------------------------------------------
-- Permissions: the server key only
-- ---------------------------------------------------------------------------

revoke all on function private.guard_ai_reviews() from public, anon, authenticated;
revoke all on function private.guard_holds() from public, anon, authenticated;
revoke all on function private.ai_running(uuid) from public, anon, authenticated;
grant execute on function private.ai_running(uuid) to service_role;
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.start_ai_review(uuid, text, text)', 'public.load_ai_context(uuid)',
    'public.ai_place_hold(uuid, text, text)', 'public.finish_ai_review(uuid, text, jsonb, text)',
    'public.claim_alert(uuid, text)',
    'public.record_review(uuid, uuid, text, text, boolean)', 'public.finish_case(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Self-test: a whole AI-watched case, as the server key. Always rolled back.
-- ---------------------------------------------------------------------------
do $$
declare
  shop uuid;
  ann uuid := gen_random_uuid();   -- cashier
  olga uuid := gen_random_uuid();  -- compliance officer
  case_1 uuid;
  doc_id uuid;
  dec_1 uuid;
  dec_2 uuid;
  ai_1 uuid;
  ai_2 uuid;
  hold_1 uuid;
  ctx jsonb;
  got text;
  rule jsonb := '{"report_required": false, "linked_cash_total_aed": 54000, "linked_payment_count": 2, "window_days": 30}';
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  proceed jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "NOT_REQUIRED", "action": "PROCEED",
                     "reasons": [], "unverified": [], "report_due_date": null}';
  opinion jsonb := '{"risk": "high", "recommendation": "escalate", "summary": "Two cash payments just under the limit.",
                     "evidence": ["30,000 + 24,000 within 10 days"], "draft_note": "Possible structuring."}';
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST1", "expiry_date": "2031-03-13", "mrz_valid": true}';
begin
  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into auth.users (id, email) values (ann, 'selftest-ann6@mihak.test'), (olga, 'selftest-olga6@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values
      (ann, shop, 'Ann', 'staff'), (olga, shop, 'Olga', 'compliance_officer');
    set local role service_role;

    case_1 := public.open_case(ann);
    perform public.record_payment(ann, case_1, 3000000, 'cash', now() - interval '5 days', 'dashboard');
    perform public.record_payment(ann, case_1, 2400000, 'cash', now(), 'dashboard');
    doc_id := public.save_id_document(ann, case_1, doc, shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    rule := rule || jsonb_build_object('payment_ids',
      (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_1) -> 'payments') p));
    dec_1 := public.save_checks(ann, case_1, doc_id, 'dashboard', rule, scr, proceed);

    -- One AI per check.
    ai_1 := public.start_ai_review(dec_1, 'test-model', 'v1');
    if ai_1 is null or public.start_ai_review(dec_1, 'test-model', 'v1') is not null then
      raise exception 'Self-test: an AI review was not started exactly once';
    end if;

    -- The AI reads, without the passport number.
    ctx := public.load_ai_context(ai_1);
    if jsonb_array_length(ctx -> 'payments') <> 2 or ctx ->> 'document' ~ 'SELFTEST1'
       or ctx -> 'decision' -> 'rule_result' ? 'payment_ids' then
      raise exception 'Self-test: load_ai_context returned the wrong data: %', ctx;
    end if;

    -- While the AI works, nobody finishes or reviews.
    got := 'none';
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH012' then got := 'MH012'; end;
    if got <> 'MH012' then raise exception 'Self-test: a case was finished while the AI was reviewing'; end if;

    hold_1 := public.ai_place_hold(ai_1, 'STRUCTURING', 'Two cash payments adding up to just under 55,000.');
    got := 'none';
    begin perform public.ai_place_hold(ai_1, 'MADE_UP', 'Not a reason code we know.'); exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: an unknown hold reason was accepted'; end if;

    perform public.finish_ai_review(ai_1, 'done', opinion, null);
    got := 'none';
    begin perform public.ai_place_hold(ai_1, 'STRUCTURING', 'A hold after the review finished.'); exception when sqlstate 'MH013' then got := 'MH013'; end;
    if got <> 'MH013' then raise exception 'Self-test: a finished AI review could still place a hold'; end if;

    -- The hold blocks the sale, even though the code said PROCEED.
    got := 'none';
    begin perform public.finish_case(ann, case_1); exception when sqlstate 'MH011' then got := 'MH011'; end;
    if got <> 'MH011' then raise exception 'Self-test: a held case could be finished'; end if;

    -- An opinion is permanent; the hold can't be lifted by editing it.
    got := 'none';
    begin update public.ai_reviews set risk = 'low' where id = ai_1; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a finished AI opinion was edited'; end if;
    got := 'none';
    begin update public.holds set resolved_at = now(), resolution = 'CLEARED' where id = hold_1; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a hold was resolved without a review'; end if;
    got := 'none';
    begin update public.holds set evidence = 'Nothing to see here, all fine.' where id = hold_1; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a hold''s evidence was edited'; end if;
    got := 'none';
    begin delete from public.holds where id = hold_1; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a hold was deleted'; end if;

    -- One alert per check.
    if not public.claim_alert(ai_1, 'email') or public.claim_alert(ai_1, 'email') then
      raise exception 'Self-test: an alert was not claimed exactly once';
    end if;

    -- The officer's review resolves the hold (a PROCEED check, so only the hold made it reviewable).
    perform public.record_review(olga, dec_1, 'CLEARED', 'Customer showed salary slips; regular buyer.', true);
    if exists (select 1 from public.holds h where h.case_id = case_1 and h.resolved_at is null) then
      raise exception 'Self-test: the review did not resolve the hold';
    end if;

    -- A new check gets a new AI; a failed AI doesn't block the sale.
    dec_2 := public.save_checks(ann, case_1, doc_id, 'dashboard', rule, scr, proceed);
    ai_2 := public.start_ai_review(dec_2, 'test-model', 'v1');
    perform public.finish_ai_review(ai_2, 'failed', null, 'timeout');
    got := 'none';
    begin perform public.ai_place_hold(ai_1, 'STRUCTURING', 'An old review trying to hold again.'); exception when sqlstate 'MH013' then got := 'MH013'; end;
    if got <> 'MH013' then raise exception 'Self-test: an old AI review placed a hold'; end if;
    perform public.finish_case(ann, case_1);

    select string_agg(coalesce(a.data ->> 'kind', a.event), ' ' order by a.seq) into got
      from public.audit_log a where a.shop_id = shop and a.event in ('ai_output', 'alert_sent', 'review_recorded', 'case_closed');
    if got is distinct from 'review_started hold_placed opinion alert_sent review_recorded review_started failed case_closed' then
      raise exception 'Self-test: wrong audit trail: %', got;
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF|just under|salary') then
      raise exception 'Self-test: personal details or free text in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  raise notice '0006 OK: AI reviews, holds and alerts work; wrong ones are refused';
end;
$$;

commit;

select '0006 OK: the AI watcher''s tables and functions are ready' as result;
