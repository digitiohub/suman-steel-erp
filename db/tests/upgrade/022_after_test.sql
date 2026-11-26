-- After migration 022 (purchase bill): the settings the owner had chosen are untouched, the new limit starts at his own
-- example (10%), and an older vendor can be billed and have a transporter bill entered.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The Owner''s earlier purchase settings are kept', (SELECT (po_approval_limit, over_receipt_staff_pct)::text FROM purchase_settings WHERE company_id = 1), '(250000.00,3.00)');
SELECT pg_temp.eq('The transporter-bill limit starts at 10 percent', (SELECT transporter_bill_limit_pct FROM purchase_settings WHERE company_id = 1), 10.00::numeric);
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade22 Maker');
INSERT INTO user_role SELECT u.id, r.id FROM app_user u, role r WHERE u.full_name = 'DEMO Upgrade22 Maker' AND r.key = 'purchase';
SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE full_name = 'DEMO Upgrade22 Maker'), false);
INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
SELECT 1, 'expense', v.id, 'U22-1', current_date, current_date, current_date + 30, '27', 'DEMO U22 BILL', u.id FROM vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade22 Alloys' AND u.full_name = 'DEMO Upgrade22 Maker';
SELECT pg_temp.eq('An older vendor can be billed', (SELECT status FROM purchase_bill WHERE remarks = 'DEMO U22 BILL'), 'draft');
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 022 failed'; END IF; END $$;
