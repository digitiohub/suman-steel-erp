-- Tests for db/schema/024_sales_enquiry.sql (Phase 4a1) — sales settings, M&G processes, customer selling terms,
-- prospects, enquiries, calls and follow-ups. Rules E01, E02, E05, E12, E15 and the CRM notes (CR).
-- Invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
END $$;
CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  RAISE EXCEPTION 'NO_ERROR';
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
          CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
END $$;
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

INSERT INTO app_user (full_name) VALUES ('DEMO SE Owner'), ('DEMO SE Sales'), ('DEMO SE Accounts'), ('DEMO SE Head'), ('DEMO SE Stores');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO SE Owner' THEN 'owner' WHEN 'DEMO SE Sales' THEN 'sales'
       WHEN 'DEMO SE Accounts' THEN 'accounts' WHEN 'DEMO SE Head' THEN 'accounts_head' ELSE 'stores_dispatch' END WHERE u.full_name LIKE 'DEMO SE %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.src(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT erp.list_entry_id('enquiry_source', n) $$;
CREATE FUNCTION pg_temp.e(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.enquiry WHERE items = n $$;
CREATE FUNCTION pg_temp.pr(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.prospect WHERE name = n $$;
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO SE Toolroom', true, '27');
CREATE FUNCTION pg_temp.c() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer WHERE legal_name = 'DEMO SE Toolroom' $$;

-- ---------- settings ----------
SELECT pg_temp.eq('E05', 'A quotation is valid for 7 days by default', (SELECT validity_days::int FROM sales_settings WHERE company_id = 1), 7);
SELECT pg_temp.eq('E12', 'The margin limit starts at 10 percent', (SELECT margin_limit_pct FROM sales_settings WHERE company_id = 1), 10.00::numeric);
SELECT pg_temp.act('DEMO SE Sales');
SELECT pg_temp.refused('E12', 'Sales cannot change the sales settings', 'UPDATE erp.sales_settings SET margin_limit_pct = 1', 'You do not have permission to change the sales settings');
SELECT pg_temp.refused('E15', 'Sales cannot add an M&G process', $q$INSERT INTO erp.mg_process (name, rate_basis) VALUES ('DEMO Milling', 'per_piece')$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO SE Head');
SELECT pg_temp.refused('E12', 'The Accounts head cannot change the sales settings', 'UPDATE erp.sales_settings SET validity_days = 30', 'You do not have permission');
SELECT pg_temp.act('DEMO SE Owner');
SELECT pg_temp.ok('E05', 'An Owner sets validity, allowance and terms', $q$UPDATE erp.sales_settings SET validity_days = 10, allow_width_mm = 4, allow_length_mm = 5, allow_thick_mm = 4, payment_terms = '30 days' WHERE company_id = 1$q$);
SELECT pg_temp.refused('E05', 'A validity of 0 days is refused', 'UPDATE erp.sales_settings SET validity_days = 0', 'sales_settings_validity_check');
SELECT pg_temp.ok('E15', 'A process is added before its face rule is known', $q$INSERT INTO erp.mg_process (name, rate_basis, sell_rate) VALUES ('DEMO Surface grinding', 'per_sq_inch', 1.25)$q$);
SELECT pg_temp.eq('E15', 'Until it is chosen, the face rule stays empty', (SELECT face_rule FROM mg_process WHERE name = 'DEMO Surface grinding'), NULL::text);
SELECT pg_temp.refused('E15', 'The same process name twice is refused', $q$INSERT INTO erp.mg_process (name, rate_basis) VALUES ('demo surface GRINDING', 'per_kg')$q$, 'mg_process_name_uq');
SELECT pg_temp.refused('E15', 'A process is deactivated, never deleted', 'DELETE FROM erp.mg_process', 'never deleted');
SELECT pg_temp.refused('E15', 'Deactivating a process needs a reason', 'UPDATE erp.mg_process SET is_active = false', 'mg_process_reason');

-- ---------- customer terms ----------
SELECT pg_temp.act('DEMO SE Stores');
SELECT pg_temp.refused('E11', 'Stores cannot set a customer''s selling terms', 'INSERT INTO erp.customer_sales_terms (customer_id, allow_width_mm) VALUES (pg_temp.c(), 6)', 'You do not have permission');
SELECT pg_temp.act('DEMO SE Owner');
SELECT pg_temp.ok('E11', 'A customer has its own allowance; an empty box means the company''s', 'INSERT INTO erp.customer_sales_terms (customer_id, allow_width_mm) VALUES (pg_temp.c(), 6)');
SELECT pg_temp.ok('E15', 'A customer has its own M&G rate', $q$INSERT INTO erp.customer_mg_rate (customer_id, process_id, rate) SELECT pg_temp.c(), id, 1.10 FROM erp.mg_process WHERE name = 'DEMO Surface grinding'$q$);
SELECT pg_temp.refused('E15', 'One rate per customer and process', $q$INSERT INTO erp.customer_mg_rate (customer_id, process_id, rate) SELECT pg_temp.c(), id, 1.20 FROM erp.mg_process WHERE name = 'DEMO Surface grinding'$q$, 'customer_mg_rate_uq');

-- ---------- prospects and enquiries ----------
SELECT pg_temp.act('DEMO SE Stores');
SELECT pg_temp.refused('E02', 'Stores cannot record a prospect', $q$INSERT INTO erp.prospect (name, created_by) VALUES ('DEMO X', pg_temp.uid('DEMO SE Stores'))$q$, 'You do not have permission');
SELECT pg_temp.refused('CR', 'Stores cannot record an enquiry', $q$INSERT INTO erp.enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c(), pg_temp.src('Phone'), pg_temp.uid('DEMO SE Stores'), 'DEMO S', pg_temp.uid('DEMO SE Stores'))$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO SE Sales');
SELECT pg_temp.ok('E02', 'A prospect needs only a name', $q$INSERT INTO erp.prospect (name, created_by) VALUES ('DEMO New Moulds', pg_temp.uid('DEMO SE Sales'))$q$);
SELECT pg_temp.ok('E02', 'An enquiry from a prospect', $q$INSERT INTO erp.enquiry (company_id, prospect_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.pr('DEMO New Moulds'), pg_temp.src('Google Ads'), pg_temp.uid('DEMO SE Sales'), 'DEMO E1', pg_temp.uid('DEMO SE Sales'))$q$);
SELECT pg_temp.ok('CR', 'An enquiry from a customer', $q$INSERT INTO erp.enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c(), pg_temp.src('WhatsApp'), pg_temp.uid('DEMO SE Sales'), 'DEMO E2', pg_temp.uid('DEMO SE Sales'))$q$);
SELECT pg_temp.refused('CR', 'The source is required', $q$INSERT INTO erp.enquiry (company_id, customer_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c(), pg_temp.uid('DEMO SE Sales'), 'DEMO E3', pg_temp.uid('DEMO SE Sales'))$q$, 'source_id');
SELECT pg_temp.refused('CR', 'A lost reason is not a source', $q$INSERT INTO erp.enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c(), erp.list_entry_id('lost_reason', 'Price'), pg_temp.uid('DEMO SE Sales'), 'DEMO E3', pg_temp.uid('DEMO SE Sales'))$q$, 'enquiry source');
SELECT pg_temp.refused('CR', 'A customer and a prospect together are refused', $q$INSERT INTO erp.enquiry (company_id, customer_id, prospect_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c(), pg_temp.pr('DEMO New Moulds'), pg_temp.src('Phone'), pg_temp.uid('DEMO SE Sales'), 'DEMO E3', pg_temp.uid('DEMO SE Sales'))$q$, 'enquiry_one_party');
SELECT pg_temp.refused('CR', 'Lost needs a reason', $q$UPDATE erp.enquiry SET status = 'lost', closed_at = now() WHERE id = pg_temp.e('DEMO E1')$q$, 'enquiry_lost_reason');
SELECT pg_temp.ok('CR', 'Lost with its reason and the competitor''s rate', $q$UPDATE erp.enquiry SET status = 'lost', closed_at = now(), lost_reason_id = erp.list_entry_id('lost_reason', 'Price'), competitor_rate = 142.50 WHERE id = pg_temp.e('DEMO E1')$q$);
SELECT pg_temp.refused('CR', 'A lost enquiry never changes', $q$UPDATE erp.enquiry SET items = 'DEMO changed' WHERE id = pg_temp.e('DEMO E1')$q$, 'never changes');
SELECT pg_temp.refused('CR', 'An enquiry is never deleted', $q$DELETE FROM erp.enquiry WHERE id = pg_temp.e('DEMO E2')$q$, 'delete');
SELECT pg_temp.ok('E02', 'A prospect is linked to its customer', $q$UPDATE erp.prospect SET customer_id = pg_temp.c() WHERE name = 'DEMO New Moulds'$q$);
SELECT pg_temp.refused('E02', 'The link is not changed afterwards', $q$UPDATE erp.prospect SET customer_id = NULL WHERE name = 'DEMO New Moulds'$q$, 'already linked');

-- ---------- files ----------
SELECT pg_temp.ok('CR', 'A PDF is attached', $q$INSERT INTO erp.enquiry_document (enquiry_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.e('DEMO E2'), 'demo.pdf', 'application/pdf', '\x255044462d', pg_temp.uid('DEMO SE Sales'))$q$);
SELECT pg_temp.refused('CR', 'A file that is not what it says is refused', $q$INSERT INTO erp.enquiry_document (enquiry_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.e('DEMO E2'), 'demo.pdf', 'application/pdf', '\x4d5a9000', pg_temp.uid('DEMO SE Sales'))$q$, 'enquiry_document_content');
SELECT pg_temp.refused('CR', 'A file is never removed', 'DELETE FROM erp.enquiry_document', 'never changed or removed');

-- ---------- calls and follow-ups ----------
SELECT pg_temp.eq('CR', 'Two working days after Friday 13 Nov 2026 skip the Sunday', add_working_days(DATE '2026-11-13', 2), DATE '2026-11-16');
SELECT pg_temp.ok('CR', 'A call is logged with its next follow-up', $q$INSERT INTO erp.crm_activity (customer_id, enquiry_id, kind, note, follow_up_on, follow_up_by, created_by) VALUES (pg_temp.c(), pg_temp.e('DEMO E2'), 'call', 'DEMO wants P20', DATE '2026-11-10', pg_temp.uid('DEMO SE Sales'), pg_temp.uid('DEMO SE Sales'))$q$);
SELECT pg_temp.refused('CR', 'A call on another customer''s enquiry is refused', $q$INSERT INTO erp.crm_activity (prospect_id, enquiry_id, kind, note, created_by) VALUES (pg_temp.pr('DEMO New Moulds'), pg_temp.e('DEMO E2'), 'call', 'DEMO', pg_temp.uid('DEMO SE Sales'))$q$, 'another customer');
SELECT pg_temp.refused('CR', 'A logged call is never edited', $q$UPDATE erp.crm_activity SET note = 'DEMO changed'$q$, 'never changes');
SELECT pg_temp.eq('CR', 'One day overdue raises no alert', raise_overdue_follow_ups(DATE '2026-11-11'), 0);
SELECT pg_temp.eq('CR', 'Two days overdue alerts the Owners', raise_overdue_follow_ups(DATE '2026-11-12'), 1);
SELECT pg_temp.eq('CR', 'The alert is raised once only', raise_overdue_follow_ups(DATE '2026-11-20'), 0);
SELECT pg_temp.eq('CR', 'The alert names the salesperson and the customer', (SELECT message FROM owner_alert WHERE kind = 'follow_up_overdue'), 'DEMO SE Sales has not followed up with DEMO SE Toolroom: it was due on 10 Nov 2026.');
SELECT pg_temp.ok('CR', 'The follow-up is closed', $q$UPDATE erp.crm_activity SET follow_up_done_at = now(), follow_up_done_by = pg_temp.uid('DEMO SE Sales')$q$);
SELECT pg_temp.refused('CR', 'A closed follow-up is not reopened', 'UPDATE erp.crm_activity SET follow_up_done_at = NULL, follow_up_done_by = NULL', 'already closed');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '024 sales enquiry tests failed'; END IF; END $$;
ROLLBACK;
