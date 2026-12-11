-- Tests for db/schema/004_audit_numbering.sql — every test names the rule it proves.
-- Run with db/tests/run.sh. Demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q; SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
END $$;
CREATE FUNCTION pg_temp.fails(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q; SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'NO_ERROR' THEN
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'was accepted but should be refused');
    ELSE
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, true, SQLERRM);
    END IF;
  END;
END $$;
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;
SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures ----------
INSERT INTO app_user (full_name, email) VALUES ('Demo Owner', 'owner@example.test'), ('Demo Ravi', 'ravi@example.test');
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u, role r WHERE u.email = 'owner@example.test' AND r.key = 'owner';
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u, role r WHERE u.email = 'ravi@example.test' AND r.key = 'accounts';
-- Materials are changed by grade.manage holders since 014; this test only needs a logged change, so Accounts gets it here (rolled back).
INSERT INTO role_permission (role_id, permission_key) SELECT id, 'grade.manage' FROM role WHERE key = 'accounts';
SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE email = 'ravi@example.test'), false);
SELECT set_config('erp.ip', '203.0.113.9', false);
SELECT set_config('erp.user_agent', 'demo browser', false);

-- ---------- RP11 activity log ----------
INSERT INTO material (code, name, default_density) VALUES ('DEMO', 'Demo alloy', 7.85);
SELECT set_config('erp.reason', 'density corrected after weighing', false);
UPDATE material SET default_density = 7.80 WHERE code = 'DEMO';
SELECT set_config('erp.reason', '', false);

SELECT pg_temp.eq('RP11', 'The log records old and new values of each changed field only',
  (SELECT changes FROM activity_log WHERE table_name = 'material' AND action = 'update' ORDER BY id DESC LIMIT 1),
  '{"default_density": {"old": 7.850, "new": 7.800}}'::jsonb);
SELECT pg_temp.eq('RP11', 'The log records who, from which address and device, and the reason',
  (SELECT (u.full_name, host(l.ip), l.user_agent, l.reason)::text FROM activity_log l JOIN app_user u ON u.id = l.user_id
    WHERE l.table_name = 'material' AND l.action = 'update' ORDER BY l.id DESC LIMIT 1),
  '("Demo Ravi",203.0.113.9,"demo browser","density corrected after weighing")');
SELECT pg_temp.eq('RP11', 'An insert is logged with its new values and the record id',
  (SELECT (action, changes -> 'name' ->> 'new', record_id = 'DEMO')::text
     FROM activity_log WHERE table_name = 'material' AND action = 'insert' ORDER BY id DESC LIMIT 1),
  '(insert,"Demo alloy",t)');
CREATE TEMP TABLE t_cnt AS SELECT count(*) AS n FROM activity_log WHERE table_name = 'material';
UPDATE material SET default_density = 7.80 WHERE code = 'DEMO';   -- same value again
SELECT pg_temp.eq('RP11', 'An update that changes nothing is not logged',
  (SELECT count(*) FROM activity_log WHERE table_name = 'material') - (SELECT n FROM t_cnt), 0::bigint);
UPDATE app_user SET password_hash = 'x', full_name = 'Demo Ravi K' WHERE email = 'ravi@example.test';
SELECT pg_temp.eq('RP11', 'Password hashes and 2-step secrets never reach the activity log',
  (SELECT (changes ? 'password_hash', changes ? 'full_name')::text FROM activity_log WHERE table_name = 'app_user' AND action = 'update' ORDER BY id DESC LIMIT 1),
  '(f,t)');
SELECT pg_temp.eq('RP11', 'A record with a two-column key is identified by both (role_permission)',
  (SELECT count(*) FROM activity_log WHERE table_name = 'role_permission' AND record_id LIKE '%:tally.export') = 0, true);
INSERT INTO role_permission (role_id, permission_key) SELECT id, 'tally.export' FROM role WHERE key = 'cutting_operator';
SELECT pg_temp.eq('RP11', 'role_permission rows are logged as role:permission',
  (SELECT record_id FROM activity_log WHERE table_name = 'role_permission' ORDER BY id DESC LIMIT 1),
  (SELECT id::text || ':tally.export' FROM role WHERE key = 'cutting_operator'));
SELECT pg_temp.fails('RP11', 'The activity log cannot be changed', $q$UPDATE activity_log SET reason = 'x'$q$);
SELECT pg_temp.fails('RP11', 'The activity log cannot be deleted', $q$DELETE FROM activity_log$q$);
SELECT pg_temp.fails('RP11', 'The activity log cannot be truncated', $q$TRUNCATE activity_log$q$);
SELECT pg_temp.eq('RP11', 'The application role cannot change or delete the activity log',
  has_table_privilege('erp_app', 'erp.activity_log', 'UPDATE') OR has_table_privilege('erp_app', 'erp.activity_log', 'DELETE'), false);
SELECT pg_temp.eq('RP11', 'Every master table and the user/role/setting tables are audited',
  (SELECT count(*) FROM pg_trigger WHERE tgname LIKE '%\_audit' AND NOT tgisinternal AND tgrelid NOT IN ('erp.import_batch'::regclass, 'erp.list_entry'::regclass, 'erp.vendor_vehicle'::regclass, 'erp.vendor_bank_document'::regclass)), 112::bigint);   -- 34, 7 from 015 (purchase settings, requisitions, orders, lines, sends, revisions), 1 from 017 (holidays); 11 from 020 (racks, GRNs, their lines, bars and photos, opening stock batches, rows, item rates and row rates, stock pieces, bar numbers); 6 from 021 (QC marks, return challans and their lines, MTC files and links, GRN reversals); 9 from 022 (bills, held GRNs, lines, charges, transporter bills and their GRNs, amendments, debit notes and their lines); 3 from 023 (Tally connection, connector keys, voucher queue); 9 from 024 (sales settings, dispatch rule, machining processes, quotations, their lines and revisions, sales orders, their lines and amendments); 2 from 025 (machines, cutting jobs); 7 from 026 (challans and lines, invoices, lines and charges, credit notes and lines); 5 from 027 (money settings, receipts, allocations, payments, their bills); 5 from 029 (stock settings, counts and their lines, adjustments, rack moves); 2 from 030 (complaints, returned pieces); 3 from 031 (job-work orders, challans and their lines); 2 from 032 (scrap families, scrap movements); 5 from 034 (write-offs, promises, post-dated cheques, interest claims, reminders); 1 from 036 (job-work bill matches)

-- ---------- Financial years ----------
SELECT pg_temp.eq('FY', 'Years run 1 April – 31 March: 31 Mar 2027 is 26-27, 1 Apr 2027 is 27-28',
  financial_year_label('2027-03-31') || ' ' || financial_year_label('2027-04-01'), '26-27 27-28');
SELECT pg_temp.fails('FY', 'A year not starting on 1 April is refused',
  $q$INSERT INTO financial_year (label, starts_on, ends_on) VALUES ('99-00', '2099-01-01', '2099-12-31')$q$);
SELECT pg_temp.fails('FY', 'Only an Owner closes a year (Accounts is refused)',
  $q$UPDATE financial_year SET status = 'closed', closed_by = (SELECT id FROM app_user WHERE email = 'ravi@example.test') WHERE label = financial_year_label(current_date)$q$);
SELECT pg_temp.ok('FY', 'An Owner closes a year',
  $q$UPDATE financial_year SET status = 'closed', closed_by = (SELECT id FROM app_user WHERE email = 'owner@example.test') WHERE label = financial_year_label(current_date)$q$);
SELECT pg_temp.fails('FY', 'No document can be posted in a closed year',
  $q$SELECT next_document_number('quotation', 'quotation', current_date)$q$);
SELECT pg_temp.fails('FY', 'Reopening a closed year without a reason is refused',
  $q$UPDATE financial_year SET status = 'open', reopened_by = (SELECT id FROM app_user WHERE email = 'owner@example.test') WHERE label = financial_year_label(current_date)$q$);
SELECT pg_temp.fails('FY', 'Only an Owner reopens a year (Accounts is refused)',
  $q$UPDATE financial_year SET status = 'open', reopened_by = (SELECT id FROM app_user WHERE email = 'ravi@example.test'), reopen_reason = 'late vendor bill' WHERE label = financial_year_label(current_date)$q$);
SELECT pg_temp.ok('FY', 'An Owner reopens a year with a reason',
  $q$UPDATE financial_year SET status = 'open', reopened_by = (SELECT id FROM app_user WHERE email = 'owner@example.test'), reopen_reason = 'late vendor bill' WHERE label = financial_year_label(current_date)$q$);
SELECT pg_temp.eq('FY', 'Reopening a year raises an alert to all Owners naming the year, the person and the reason',
  (SELECT message FROM owner_alert WHERE kind = 'financial_year_reopened' ORDER BY id DESC LIMIT 1),
  'Financial year ' || financial_year_label(current_date) || ' was reopened by Demo Owner. Reason: late vendor bill');
SELECT pg_temp.eq('FY', 'The reopening is in the activity log with the reason field',
  (SELECT changes ? 'reopen_reason' AND changes ? 'status' FROM activity_log WHERE table_name = 'financial_year' AND action = 'update' ORDER BY id DESC LIMIT 1), true);

-- ---------- L05 / I05 ----------
SELECT pg_temp.ok('L05', 'The Owner enters the last number used at go-live (1240)', $q$SELECT set_series_start('challan_invoice', 1240)$q$);
SELECT pg_temp.fails('L05', 'The go-live starting number is then locked', $q$SELECT set_series_start('challan_invoice', 1300)$q$);
SELECT pg_temp.fails('L05', 'Nor can it be changed directly', $q$UPDATE number_series SET start_number = 5 WHERE key = 'challan_invoice'$q$);
SELECT pg_temp.eq('L05', 'The next challan is 1241',
  (SELECT formatted FROM next_document_number('challan_invoice', 'delivery_challan', '2027-03-31')), '1241');
SELECT pg_temp.eq('I05', 'Its invoice takes the same number, as a draft',
  (SELECT (formatted, status)::text FROM claim_shared_number('challan_invoice', 'sales_invoice', 1241, '2027-03-31')), '(1241,draft)');
SELECT pg_temp.eq('L05', 'The number continues across 31 March → 1 April (1242)',
  (SELECT formatted FROM next_document_number('challan_invoice', 'delivery_challan', '2027-04-01')), '1242');
SELECT pg_temp.fails('I05', 'The same invoice number twice is refused',
  $q$SELECT claim_shared_number('challan_invoice', 'sales_invoice', 1241, '2027-03-31')$q$);

-- ---------- Numbering ----------
SELECT pg_temp.eq('Numbering', 'Padding never cuts a number: 12345 in a 4-digit series stays 12345',
  format_document_number((SELECT s FROM number_series s WHERE key = 'quotation'), '26-27', 12345), 'QT/26-27/12345');
SELECT pg_temp.eq('Numbering', 'A year-wise series looks like QT/26-27/0001',
  (SELECT formatted FROM next_document_number('quotation', 'quotation', '2026-10-12')), 'QT/26-27/0001');
SELECT pg_temp.eq('Numbering', 'A year-wise series restarts on 1 April',
  (SELECT formatted FROM next_document_number('quotation', 'quotation', '2027-03-31')) || ' ' ||
  (SELECT formatted FROM next_document_number('quotation', 'quotation', '2027-04-01')), 'QT/26-27/0002 QT/27-28/0001');
SELECT pg_temp.ok('Numbering', 'A cancelled document keeps its number',
  $q$UPDATE document_number SET status = 'cancelled' WHERE formatted = 'QT/26-27/0002'$q$);
SELECT pg_temp.eq('Numbering', 'A cancelled number is not given out again',
  (SELECT formatted FROM next_document_number('quotation', 'quotation', '2027-03-31')), 'QT/26-27/0003');
SELECT pg_temp.fails('Numbering', 'A number can never be changed', $q$UPDATE document_number SET number = 99 WHERE formatted = 'QT/26-27/0003'$q$);
SELECT pg_temp.fails('Numbering', 'A number can never be deleted', $q$DELETE FROM document_number WHERE formatted = 'QT/26-27/0003'$q$);
SELECT pg_temp.fails('Numbering', 'A series is only for the document types that share it',
  $q$SELECT next_document_number('quotation', 'sales_order', current_date)$q$);
SELECT pg_temp.fails('Numbering', 'An invoice number over 16 characters is refused when the series is set up',
  $q$INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types)
     VALUES ('long_invoice', 'Long', 'INVOICE/{fy}/', true, 6, 16, ARRAY['sales_invoice'])$q$);
SELECT pg_temp.fails('Numbering', 'A yearly series without {fy} in its prefix is refused',
  $q$INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types)
     VALUES ('bad_yearly', 'Bad', 'X/', true, 4, 16, ARRAY['x'])$q$);
SELECT pg_temp.fails('Numbering', 'A prefix with characters GST does not allow is refused',
  $q$INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types)
     VALUES ('bad_chars', 'Bad', 'Q.T#{fy}/', true, 4, 16, ARRAY['x'])$q$);
SELECT pg_temp.eq('Numbering', 'Eighteen series are seeded (DPO from 017; RC and GRR from 021)', (SELECT count(*) FROM number_series), 18::bigint);
SELECT pg_temp.eq('JW02', 'A job-work order is numbered JWO/<year>/0001 and restarts every April',
  (SELECT formatted FROM next_document_number('job_work_order', 'job_work_order', '2026-10-12')), 'JWO/26-27/0001');
SELECT pg_temp.eq('B09', 'A purchase bill gets our own voucher number PV/<year>/0001',
  (SELECT formatted FROM next_document_number('purchase_bill', 'purchase_bill', '2026-10-12')), 'PV/26-27/0001');
SELECT pg_temp.eq('Numbering', 'Series changes go to the activity log',
  (SELECT count(*) > 0 FROM activity_log WHERE table_name = 'number_series' AND record_id = 'challan_invoice' AND action = 'update'), true);

-- ---------- Session limits ----------
SELECT pg_temp.fails('Session limits', 'Idle minutes below 15 are refused', $q$UPDATE app_setting SET value = '10' WHERE key = 'session_idle_minutes'$q$);
SELECT pg_temp.fails('Session limits', 'Idle minutes above 240 are refused', $q$UPDATE app_setting SET value = '241' WHERE key = 'session_idle_minutes'$q$);
SELECT pg_temp.ok('Session limits', 'Idle 15 to 240 minutes saves', $q$UPDATE app_setting SET value = '240' WHERE key = 'session_idle_minutes'$q$);
SELECT pg_temp.fails('Session limits', 'Absolute hours below 4 are refused', $q$UPDATE app_setting SET value = '3' WHERE key = 'session_absolute_hours'$q$);
SELECT pg_temp.fails('Session limits', 'Absolute hours above 24 are refused', $q$UPDATE app_setting SET value = '25' WHERE key = 'session_absolute_hours'$q$);
SELECT pg_temp.ok('Session limits', 'Absolute 4 to 24 hours saves', $q$UPDATE app_setting SET value = '4' WHERE key = 'session_absolute_hours'$q$);

-- ---------- report ----------
\pset footer off
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, left(coalesce(detail, ''), 110) AS detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;
ROLLBACK;
