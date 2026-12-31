-- 0007_report_submission.sql: the officer marks a cash report (DPMSR) as filed.
-- Paste into the Supabase SQL Editor and run. Safe to run twice.
--
-- Mihak never files anything. The draft is built fresh from the case each time
-- it is opened; this saves the exact version the officer filed on goAML, with
-- the goAML reference, and freezes it (guard_reports in 0002).
--
--   mark_report_submitted   one report per case, compliance officers only
-- New error codes:
--   MH014 no report to submit here (sale still open, an older check, or none needed)
--   MH015 already marked as submitted

begin;

create or replace function public.mark_report_submitted(
  p_officer_id uuid, p_case_id uuid, p_decision_id uuid, p_draft jsonb, p_goaml_reference text
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_case public.cases%rowtype;
  v_decision public.decisions%rowtype;
  v_reference text := trim(p_goaml_reference);
  v_report uuid;
begin
  -- Locked, so two clicks at once can't both submit.
  select * into v_case from public.cases c where c.id = p_case_id for update;
  -- A case of another shop looks the same as no case at all.
  if v_case.id is null or not exists (
      select 1 from public.staff s
      where s.id = p_officer_id and s.shop_id = v_case.shop_id and s.role = 'compliance_officer') then
    raise exception using errcode = 'MH009', message = 'mark_report_submitted: not a compliance officer of this shop';
  end if;
  if exists (select 1 from public.reports r where r.case_id = v_case.id and r.status = 'SUBMITTED') then
    raise exception using errcode = 'MH015', message = 'mark_report_submitted: already submitted';
  end if;
  -- The sale is over, and the officer saw its newest check.
  select * into v_decision from public.decisions d where d.case_id = v_case.id order by d.decided_at desc limit 1;
  if v_case.status <> 'closed' or v_decision.id is distinct from p_decision_id
     or v_decision.report <> 'DPMSR_REQUIRED' then
    raise exception using errcode = 'MH014', message = 'mark_report_submitted: no report to submit here';
  end if;
  if v_reference is null or v_reference !~ '^[A-Za-z0-9][A-Za-z0-9 ./_-]{2,59}$' then
    raise exception 'mark_report_submitted: the goAML reference must be 3 to 60 letters, digits, spaces or . / _ -';
  end if;
  if jsonb_typeof(p_draft) is distinct from 'object' or octet_length(p_draft::text) > 65536 then
    raise exception 'mark_report_submitted: invalid draft';
  end if;

  insert into public.reports (case_id, status, draft, due_date, submitted_at, submitted_by, goaml_reference)
    values (v_case.id, 'SUBMITTED', p_draft, v_decision.report_due_date, clock_timestamp(), p_officer_id, v_reference)
    returning id into v_report;
  -- The draft (names, passport number) stays in the reports table.
  perform public.append_audit(v_case.shop_id, jsonb_build_array(jsonb_build_object(
    'case_id', v_case.id, 'actor', 'staff:' || p_officer_id, 'event', 'report_marked_submitted',
    'data', jsonb_build_object('report_id', v_report, 'decision_id', v_decision.id, 'report_type', 'DPMSR',
      'goaml_reference', v_reference, 'due_date', v_decision.report_due_date))));
  return v_report;
end;
$$;

revoke all on function public.mark_report_submitted(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.mark_report_submitted(uuid, uuid, uuid, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------
-- Self-test: one sale and its report, as the server key. Always rolled back.
-- ---------------------------------------------------------------------------
do $$
declare
  shop uuid;
  shop_2 uuid;
  ann uuid := gen_random_uuid();   -- cashier
  olga uuid := gen_random_uuid();  -- compliance officer
  eve uuid := gen_random_uuid();   -- compliance officer of another shop
  case_1 uuid;
  case_2 uuid;
  doc_id uuid;
  dec_old uuid;
  dec_1 uuid;
  dec_2 uuid;
  rep uuid;
  got text;
  a_draft jsonb := '{"customer": {"fullName": "SELF TEST"}}';
  rule jsonb := '{"report_required": true, "linked_cash_total_aed": 60000, "linked_payment_count": 1, "window_days": 30}';
  scr jsonb := '{"outcome": "CLEAR", "list_versions": [{"source": "UN", "version": "t"}], "candidates": []}';
  dec jsonb := '{"cdd": "OK", "screening": "CLEAR", "report": "DPMSR_REQUIRED", "action": "PROCEED",
                 "reasons": ["DPMSR_REQUIRED"], "unverified": ["dpmsrDeadlineDays"], "report_due_date": "2027-01-06"}';
  doc jsonb := '{"document_type": "passport", "full_name": "SELF TEST", "mrz_name": "TEST<<SELF", "nationality": "UTO",
                 "date_of_birth": "1991-03-14", "document_number": "SELFTEST7", "expiry_date": "2031-03-13", "mrz_valid": true}';
begin
  if has_function_privilege('anon', 'public.mark_report_submitted(uuid, uuid, uuid, jsonb, text)', 'execute')
     or has_function_privilege('authenticated', 'public.mark_report_submitted(uuid, uuid, uuid, jsonb, text)', 'execute') then
    raise exception 'Self-test: browser roles can submit reports';
  end if;

  begin
    insert into public.shops (name) values ('selftest') returning id into shop;
    insert into public.shops (name) values ('selftest 2') returning id into shop_2;
    insert into auth.users (id, email) values (ann, 'selftest-ann7@mihak.test'),
      (olga, 'selftest-olga7@mihak.test'), (eve, 'selftest-eve7@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values
      (ann, shop, 'Ann', 'staff'), (olga, shop, 'Olga', 'compliance_officer'), (eve, shop_2, 'Eve', 'compliance_officer');
    set local role service_role;

    case_1 := public.open_case(ann);
    perform public.record_payment(ann, case_1, 6000000, 'cash', now(), 'dashboard');
    doc_id := public.save_id_document(ann, case_1, doc, shop || '/' || case_1 || '/1.bin', 1, repeat('a', 64), 'selftest', 1);
    rule := rule || jsonb_build_object('payment_ids',
      (select jsonb_agg(p ->> 'id') from jsonb_array_elements(public.load_case_for_checks(ann, case_1) -> 'payments') p));
    dec_old := public.save_checks(ann, case_1, doc_id, 'dashboard', rule, scr, dec);
    dec_1 := public.save_checks(ann, case_1, doc_id, 'dashboard', rule, scr, dec);

    got := 'none';
    begin perform public.mark_report_submitted(olga, case_1, dec_1, a_draft, 'TEST-001'); exception when sqlstate 'MH014' then got := 'MH014'; end;
    if got <> 'MH014' then raise exception 'Self-test: a report was submitted while the sale was open'; end if;
    perform public.finish_case(ann, case_1);

    got := 'none';
    begin perform public.mark_report_submitted(ann, case_1, dec_1, a_draft, 'TEST-001'); exception when sqlstate 'MH009' then got := 'MH009'; end;
    if got <> 'MH009' then raise exception 'Self-test: a cashier submitted a report'; end if;
    got := 'none';
    begin perform public.mark_report_submitted(eve, case_1, dec_1, a_draft, 'TEST-001'); exception when sqlstate 'MH009' then got := 'MH009'; end;
    if got <> 'MH009' then raise exception 'Self-test: another shop submitted this report'; end if;
    got := 'none';
    begin perform public.mark_report_submitted(olga, case_1, dec_old, a_draft, 'TEST-001'); exception when sqlstate 'MH014' then got := 'MH014'; end;
    if got <> 'MH014' then raise exception 'Self-test: an outdated check was submitted'; end if;
    foreach got in array array['', '  ', 'ab', '<b>x</b>', repeat('9', 61)] loop
      begin
        perform public.mark_report_submitted(olga, case_1, dec_1, a_draft, got);
        raise exception using errcode = 'MH999', message = 'Self-test: a bad goAML reference was accepted: ' || got;
      exception when raise_exception then null; end;
    end loop;

    rep := public.mark_report_submitted(olga, case_1, dec_1, a_draft, ' TEST-001 ');
    if not exists (select 1 from public.reports r where r.id = rep and r.status = 'SUBMITTED' and r.draft = a_draft
                   and r.goaml_reference = 'TEST-001' and r.due_date = '2027-01-06' and r.submitted_by = olga) then
      raise exception 'Self-test: the submitted report was saved wrong';
    end if;
    got := 'none';
    begin perform public.mark_report_submitted(olga, case_1, dec_1, a_draft, 'TEST-002'); exception when sqlstate 'MH015' then got := 'MH015'; end;
    if got <> 'MH015' then raise exception 'Self-test: a report was submitted twice'; end if;
    got := 'none';
    begin update public.reports set goaml_reference = 'TEST-003' where id = rep; exception when others then got := 'refused'; end;
    if got <> 'refused' then raise exception 'Self-test: a submitted report was edited'; end if;

    -- A sale that needs no report.
    case_2 := public.open_case(ann);
    doc_id := public.save_id_document(ann, case_2, doc || '{"document_number": "SELFTEST8"}', shop || '/' || case_2 || '/1.bin', 1, repeat('b', 64), 'selftest', 1);
    dec_2 := public.save_checks(ann, case_2, doc_id, 'dashboard', rule || '{"report_required": false, "payment_ids": []}', scr,
      dec || '{"report": "NOT_REQUIRED", "reasons": [], "report_due_date": null}');
    perform public.finish_case(ann, case_2);
    got := 'none';
    begin perform public.mark_report_submitted(olga, case_2, dec_2, a_draft, 'TEST-004'); exception when sqlstate 'MH014' then got := 'MH014'; end;
    if got <> 'MH014' then raise exception 'Self-test: a report was submitted for a sale that needs none'; end if;

    if (select count(*) from public.audit_log a where a.shop_id = shop and a.event = 'report_marked_submitted'
        and a.data ->> 'goaml_reference' = 'TEST-001') <> 1 then
      raise exception 'Self-test: the submission is not in the audit log exactly once';
    end if;
    if exists (select 1 from public.audit_log a where a.shop_id = shop and a.data::text ~ 'SELF') then
      raise exception 'Self-test: personal details in the audit log';
    end if;

    raise exception using message = 'selftest_rollback';
  exception when others then
    if sqlerrm <> 'selftest_rollback' then
      raise;
    end if;
  end;

  raise notice '0007 OK: reports are submitted once, by an officer, after the sale';
end;
$$;

commit;

select '0007 OK: cash reports can be marked as submitted' as result;
