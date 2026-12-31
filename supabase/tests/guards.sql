-- guards.sql: proves the rules from 0002 actually hold, on throwaway data.
-- Run in the SQL Editor whenever you like. Everything it creates (two test
-- shops, three fake users, cases, payments...) is rolled back at the end;
-- only the result table is shown. Every row should say passed = true.

drop table if exists pg_temp.guard_results;
create temp table guard_results (n int, test text, passed boolean, detail text);

do $$
declare
  names text[] := '{}';
  passes boolean[] := '{}';
  details text[] := '{}';

  shop_a uuid; shop_b uuid;
  cashier_a uuid := gen_random_uuid();
  officer_a uuid := gen_random_uuid();
  officer_b uuid := gen_random_uuid();
  cust_a uuid; cust_b uuid;
  case_a uuid; case_2 uuid;
  pay uuid; dec uuid; rep uuid;
begin
  begin
    -- Setup -----------------------------------------------------------------
    insert into public.shops (name) values ('guard test A') returning id into shop_a;
    insert into public.shops (name) values ('guard test B') returning id into shop_b;
    insert into auth.users (id, email) values
      (cashier_a, 'guard-cashier-a@mihak.test'),
      (officer_a, 'guard-officer-a@mihak.test'),
      (officer_b, 'guard-officer-b@mihak.test');
    insert into public.staff (id, shop_id, display_name, role) values
      (cashier_a, shop_a, 'Guard cashier A', 'staff'),
      (officer_a, shop_a, 'Guard officer A', 'compliance_officer'),
      (officer_b, shop_b, 'Guard officer B', 'compliance_officer');
    insert into public.customers (shop_id, nationality, document_number)
      values (shop_a, 'UTO', 'GUARDA1') returning id into cust_a;
    insert into public.customers (shop_id, nationality, document_number)
      values (shop_b, 'UTO', 'GUARDB1') returning id into cust_b;
    insert into public.cases (shop_id, opened_by) values (shop_a, cashier_a) returning id into case_a;
    insert into public.payments (case_id, amount_fils, method, paid_at, recorded_by, source)
      values (case_a, 3000000, 'cash', now(), cashier_a, 'dashboard') returning id into pay;

    -- Payments ----------------------------------------------------------------
    begin
      update public.payments set amount_fils = 1500000 where id = pay;
      names := array_append(names, 'payment cannot be edited'); passes := array_append(passes, false); details := array_append(details, 'edit was allowed');
    exception when raise_exception then
      names := array_append(names, 'payment cannot be edited'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      update public.payments set voided_at = now(), voided_by = cashier_a, void_reason = 'Misheard amount' where id = pay;
      names := array_append(names, 'payment can be voided with a reason'); passes := array_append(passes, true); details := array_append(details, 'ok');
    exception when others then
      names := array_append(names, 'payment can be voided with a reason'); passes := array_append(passes, false); details := array_append(details, sqlerrm);
    end;

    begin
      update public.payments set void_reason = 'Changed my mind' where id = pay;
      names := array_append(names, 'a voided payment cannot be changed'); passes := array_append(passes, false); details := array_append(details, 'change was allowed');
    exception when raise_exception then
      names := array_append(names, 'a voided payment cannot be changed'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      delete from public.payments where id = pay;
      names := array_append(names, 'payment cannot be deleted'); passes := array_append(passes, false); details := array_append(details, 'delete was allowed');
    exception when raise_exception then
      names := array_append(names, 'payment cannot be deleted'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    -- Cases -------------------------------------------------------------------
    begin
      insert into public.cases (shop_id, opened_by) values (shop_a, cashier_a);
      names := array_append(names, 'only one open case per staff member'); passes := array_append(passes, false); details := array_append(details, 'second open case allowed');
    exception when unique_violation then
      names := array_append(names, 'only one open case per staff member'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      insert into public.cases (shop_id, opened_by) values (shop_a, officer_b);
      names := array_append(names, 'case opener must be from the same shop'); passes := array_append(passes, false); details := array_append(details, 'cross-shop opener allowed');
    exception when foreign_key_violation then
      names := array_append(names, 'case opener must be from the same shop'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      update public.cases set customer_id = cust_b where id = case_a;
      names := array_append(names, 'case customer must be from the same shop'); passes := array_append(passes, false); details := array_append(details, 'cross-shop customer allowed');
    exception when foreign_key_violation then
      names := array_append(names, 'case customer must be from the same shop'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    update public.cases set customer_id = cust_a where id = case_a;
    begin
      insert into public.customers (shop_id, nationality, document_number)
        values (shop_a, 'UTO', 'GUARDA2') returning id into cust_b;
      update public.cases set customer_id = cust_b where id = case_a;
      names := array_append(names, 'case customer cannot change once set'); passes := array_append(passes, false); details := array_append(details, 'change allowed');
    exception when raise_exception then
      names := array_append(names, 'case customer cannot change once set'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    -- Decisions and reviews ---------------------------------------------------
    insert into public.decisions (case_id, cdd, screening, report, action, reasons, unverified, rule_result)
      values (case_a, 'ID_UNREADABLE', 'NOT_SCREENED', 'NOT_REQUIRED', 'NEED_DOCUMENT',
              '{CDD_ID_UNREADABLE,SCREENING_NOT_SCREENED}', '{}', '{}')
      returning id into dec;

    begin
      update public.decisions set action = 'PROCEED' where id = dec;
      names := array_append(names, 'decision cannot be changed'); passes := array_append(passes, false); details := array_append(details, 'change allowed');
    exception when raise_exception then
      names := array_append(names, 'decision cannot be changed'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason)
        values (case_a, dec, cashier_a, 'CLEARED', 'Cashier trying to clear a case');
      names := array_append(names, 'cashier cannot review'); passes := array_append(passes, false); details := array_append(details, 'cashier review allowed');
    exception when raise_exception then
      names := array_append(names, 'cashier cannot review'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason)
        values (case_a, dec, officer_b, 'CLEARED', 'Officer from another shop');
      names := array_append(names, 'officer of another shop cannot review'); passes := array_append(passes, false); details := array_append(details, 'cross-shop review allowed');
    exception when raise_exception then
      names := array_append(names, 'officer of another shop cannot review'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason)
        values (case_a, dec, officer_a, 'ESCALATED', 'Document unreadable twice, escalating');
      names := array_append(names, 'officer of the shop can review'); passes := array_append(passes, true); details := array_append(details, 'ok');
    exception when others then
      names := array_append(names, 'officer of the shop can review'); passes := array_append(passes, false); details := array_append(details, sqlerrm);
    end;

    begin
      insert into public.reviews (case_id, decision_id, reviewer_id, disposition, reason)
        values (case_a, dec, officer_a, 'CLEARED', 'short');
      names := array_append(names, 'review needs a real reason'); passes := array_append(passes, false); details := array_append(details, 'short reason allowed');
    exception when check_violation then
      names := array_append(names, 'review needs a real reason'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    -- Reports -----------------------------------------------------------------
    insert into public.reports (case_id, draft, due_date)
      values (case_a, '{"v": 1}', current_date + 14) returning id into rep;

    begin
      update public.reports set draft = '{"v": 2}' where id = rep;
      names := array_append(names, 'draft report can be refreshed'); passes := array_append(passes, true); details := array_append(details, 'ok');
    exception when others then
      names := array_append(names, 'draft report can be refreshed'); passes := array_append(passes, false); details := array_append(details, sqlerrm);
    end;

    begin
      update public.reports set due_date = current_date + 30 where id = rep;
      names := array_append(names, 'report due date cannot be moved'); passes := array_append(passes, false); details := array_append(details, 'due date moved');
    exception when raise_exception then
      names := array_append(names, 'report due date cannot be moved'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    update public.reports
      set status = 'SUBMITTED', submitted_at = now(), submitted_by = officer_a, goaml_reference = 'GOAML-TEST-1'
      where id = rep;
    begin
      update public.reports set draft = '{"v": 3}' where id = rep;
      names := array_append(names, 'submitted report is frozen'); passes := array_append(passes, false); details := array_append(details, 'change allowed');
    exception when raise_exception then
      names := array_append(names, 'submitted report is frozen'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    -- Closing -----------------------------------------------------------------
    update public.cases set status = 'closed', closed_at = now() where id = case_a;
    begin
      update public.cases set status = 'open', closed_at = null where id = case_a;
      names := array_append(names, 'closed case stays closed'); passes := array_append(passes, false); details := array_append(details, 'reopen allowed');
    exception when raise_exception then
      names := array_append(names, 'closed case stays closed'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    begin
      truncate public.payments;
      names := array_append(names, 'tables cannot be truncated'); passes := array_append(passes, false); details := array_append(details, 'truncate allowed');
    exception when raise_exception then
      names := array_append(names, 'tables cannot be truncated'); passes := array_append(passes, true); details := array_append(details, sqlerrm);
    end;

    -- Undo everything above; the results live in variables, which survive.
    raise exception using message = 'guards_rollback';
  exception when others then
    if sqlerrm <> 'guards_rollback' then
      names := array_append(names, 'setup'); passes := array_append(passes, false); details := array_append(details, sqlerrm);
    end if;
  end;

  for i in 1 .. coalesce(array_length(names, 1), 0) loop
    insert into guard_results values (i, names[i], passes[i], details[i]);
  end loop;
end;
$$;

select n, test, passed, detail from guard_results order by n;
