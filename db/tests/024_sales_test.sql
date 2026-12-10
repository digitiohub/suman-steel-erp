-- Tests for db/schema/024_sales.sql (Phase 4a) — quotations, sales orders, the credit check. Rules E04, E06, E12,
-- S02, S03, S12, S13, S15, H01, H03 checked in the database itself (the second line of defence).
-- Invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail)
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
            CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

-- A GSTIN with its correct check digit, from its first 14 characters (demo only).
CREATE FUNCTION pg_temp.gstin(p text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE cs constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; x int;
BEGIN
  FOR i IN 1..14 LOOP
    x := (strpos(cs, substr(p, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + (x / 36) + (x % 36);
  END LOOP;
  RETURN p || substr(cs, ((36 - (s % 36)) % 36) + 1, 1);
END $$;
-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO SO Owner'), ('DEMO SO Sales'), ('DEMO SO Viewer');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO SO Owner' THEN 'owner' WHEN 'DEMO SO Sales' THEN 'sales' ELSE 'view_only' END
 WHERE u.full_name LIKE 'DEMO SO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.o(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_order WHERE note = n $$;
SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('DEMO SO Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO SO Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('P20', 'TOOL', 'DEMO Mould steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO SO Dies', true, '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit) SELECT id, 1, 'Main', 'credit', 30, 10000 FROM customer;
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 1', 'Pune', '27', '411001' FROM customer_site;

-- ---------- quotation ----------
SELECT pg_temp.act('DEMO SO Viewer');
SELECT pg_temp.refused('H05', 'A view-only person cannot make a quotation', $q$INSERT INTO quotation (company_id, prospect_name, quote_date, valid_until, created_by) VALUES (1, 'DEMO X', today_ist(), today_ist() + 7, pg_temp.uid('DEMO SO Viewer'))$q$, 'do not have permission');
SELECT pg_temp.act('DEMO SO Sales');
SELECT pg_temp.ok('E02', 'A quotation may be for a typed new customer', $q$INSERT INTO quotation (company_id, prospect_name, quote_date, valid_until, note, created_by) VALUES (1, 'DEMO Prospect', today_ist(), today_ist() + 7, 'Q1', pg_temp.uid('DEMO SO Sales'));
  INSERT INTO quotation_line (quotation_id, line_no, product_id, unit, quantity, weight_kg, rate, rate_basis) SELECT q.id, 1, p.id, 'kg', 100, 100, 180, 'per_kg' FROM quotation q, product p$q$);
SELECT pg_temp.refused('E04', 'A quotation is not sent without its number', $q$UPDATE quotation SET status = 'sent' WHERE note = 'Q1'$q$, 'has its number');
SELECT pg_temp.refused('E12', 'A line with no known cost stops sending until an Owner approves', $q$UPDATE quotation SET status = 'sent', number = 'QT/T/1' WHERE note = 'Q1'$q$, 'an Owner approves');
SELECT pg_temp.refused('E12', 'Only an Owner approves a low margin', $q$UPDATE quotation SET margin_approved_by = erp.actor_id() WHERE note = 'Q1'$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO SO Owner');
SELECT pg_temp.ok('E12', 'The Owner approves; the quotation is sent', $q$UPDATE quotation SET margin_approved_by = erp.actor_id(), margin_approved_at = now() WHERE note = 'Q1'; UPDATE quotation SET status = 'sent', number = 'QT/T/1' WHERE note = 'Q1'$q$);
SELECT pg_temp.act('DEMO SO Sales');
SELECT pg_temp.refused('E06', 'The lines of a sent quotation do not change', $q$UPDATE quotation_line SET quantity = 5$q$, 'make a revision');
SELECT pg_temp.refused('E06', 'A sent quotation goes back to draft only as a new revision', $q$UPDATE quotation SET status = 'draft' WHERE note = 'Q1'$q$, 'new revision');
SELECT pg_temp.refused('E04', 'A quotation''s number never changes', $q$UPDATE quotation SET number = 'QT/T/2' WHERE note = 'Q1'$q$, 'never changes');
SELECT pg_temp.refused('E01', 'A quotation is never deleted', $q$DELETE FROM quotation WHERE note = 'Q1'$q$, 'never deleted');

-- ---------- sales order ----------
SELECT pg_temp.ok('S02', 'A draft order may be incomplete', $q$INSERT INTO sales_order (company_id, customer_site_id, order_date, note, created_by) SELECT 1, id, today_ist(), 'O1', pg_temp.uid('DEMO SO Sales') FROM customer_site;
  INSERT INTO sales_order_line (order_id, line_no, product_id, unit) SELECT pg_temp.o('O1'), 1, id, 'kg' FROM product$q$);
SELECT pg_temp.refused('S02', 'Confirming asks for the PO or the verbal order', $q$UPDATE sales_order SET status = 'confirmed', number = 'SO/T/1', confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O1'$q$, 'verbal order');
SELECT pg_temp.refused('S02', 'Confirming asks for the quantity and the rate of each line', $q$UPDATE sales_order SET verbal_by = 'DEMO Anil' WHERE note = 'O1'; UPDATE sales_order SET status = 'confirmed', number = 'SO/T/1', confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O1'$q$, 'give the quantity');
SELECT pg_temp.refused('S03', 'A rough size smaller than the finish size stops confirming', $q$UPDATE sales_order SET verbal_by = 'DEMO Anil' WHERE note = 'O1'; UPDATE sales_order_line SET quantity = 100, weight_kg = 100, rate = 180, rate_basis = 'per_kg', finish_size = '98x48', rough_size = '96x48';
  UPDATE sales_order SET status = 'confirmed', number = 'SO/T/1', confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O1'$q$, 'rough size must be bigger');
SELECT pg_temp.refused('H01', 'An order over the credit limit stops', $q$UPDATE sales_order SET verbal_by = 'DEMO Anil' WHERE note = 'O1'; UPDATE sales_order_line SET quantity = 100, weight_kg = 100, rate = 180, rate_basis = 'per_kg';
  UPDATE sales_order SET status = 'confirmed', number = 'SO/T/1', confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O1'$q$, 'credit limit');
SELECT pg_temp.ok('H01', 'Within the limit the order is confirmed', $q$UPDATE sales_order SET verbal_by = 'DEMO Anil' WHERE note = 'O1'; UPDATE sales_order_line SET quantity = 10, weight_kg = 10, rate = 180, rate_basis = 'per_kg';
  UPDATE sales_order SET status = 'confirmed', number = 'SO/T/1', confirmed_by = erp.actor_id(), confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O1'$q$);
SELECT pg_temp.refused('S12', 'A confirmed order is not edited directly', $q$UPDATE sales_order SET po_no = 'X' WHERE note = 'O1'$q$, 'through Amend');
SELECT pg_temp.refused('S12', 'Nor are its lines', $q$UPDATE sales_order_line SET quantity = 11$q$, 'through Amend');
SELECT pg_temp.refused('S13', 'A hold needs its reason', $q$UPDATE sales_order SET on_hold = true WHERE note = 'O1'$q$, 'sales_order_held');
SELECT pg_temp.refused('S13', 'Only an Owner cancels a confirmed order', $q$UPDATE sales_order SET status = 'cancelled', status_reason = 'DEMO' WHERE note = 'O1'$q$, 'Only an Owner');
SELECT pg_temp.refused('S14', 'Short close needs something dispatched', $q$UPDATE sales_order SET status = 'short_closed', status_reason = 'DEMO' WHERE note = 'O1'$q$, 'Nothing has been sent');
SELECT pg_temp.act('DEMO SO Owner');
SELECT pg_temp.ok('S13', 'The Owner cancels it with a reason', $q$UPDATE sales_order SET status = 'cancelled', status_reason = 'DEMO customer cancelled' WHERE note = 'O1'$q$);
SELECT pg_temp.refused('S15', 'A cancelled order is never reopened', $q$UPDATE sales_order SET status = 'confirmed' WHERE note = 'O1'$q$, 'not reopened');
SELECT pg_temp.refused('S12', 'An order is never deleted', $q$DELETE FROM sales_order WHERE note = 'O1'$q$, 'never deleted');

-- ---------- H03 ----------
SELECT pg_temp.act('');
UPDATE customer SET credit_hold = true, credit_hold_reason = 'DEMO cheque bounced', credit_hold_by = pg_temp.uid('DEMO SO Owner'), credit_hold_at = now();
SELECT pg_temp.act('DEMO SO Sales');
SELECT pg_temp.refused('H03', 'A customer on credit hold gets no order confirmed', $q$INSERT INTO sales_order (company_id, customer_site_id, order_date, note, verbal_by, created_by) SELECT 1, id, today_ist(), 'O2', 'DEMO Anil', pg_temp.uid('DEMO SO Sales') FROM customer_site;
  INSERT INTO sales_order_line (order_id, line_no, product_id, unit, quantity, weight_kg, rate, rate_basis) SELECT pg_temp.o('O2'), 1, id, 'kg', 1, 1, 180, 'per_kg' FROM product;
  UPDATE sales_order SET status = 'confirmed', number = 'SO/T/2', confirmed_at = now(), delivery_date = today_ist() + 3 WHERE note = 'O2'$q$, 'credit hold');

-- ---------- summary ----------
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
