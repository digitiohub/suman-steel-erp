-- Tests for db/schema/028_sales_order.sql (Phase 4b) — orders (S02-S15), credit (H01, H05) and kept bars (N10). Invented demo data only; everything is rolled back.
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
  VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0, CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
END $$;
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;


INSERT INTO app_user (full_name) VALUES ('DEMO SO Owner'), ('DEMO SO Sales'), ('DEMO SO Stores'), ('DEMO SO Head');
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO SO Owner' THEN 'owner' WHEN 'DEMO SO Sales' THEN 'sales' WHEN 'DEMO SO Head' THEN 'accounts_head' ELSE 'stores_dispatch' END WHERE u.full_name LIKE 'DEMO SO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = 'DEMO SO ' || n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Cold work');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'SO/R1', 'DEMO Rack', 'DEMO A');
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO SO Tools', true, '27'), ('DEMO SO Other', true, '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit) SELECT id, 1, legal_name || ' Plant', 'credit', 30, 1000 FROM customer WHERE legal_name LIKE 'DEMO SO%';
INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode) SELECT id, k, 'DEMO Plot 1', 'Mumbai', '27', '400001' FROM customer_site, unnest(ARRAY['billing', 'delivery']) k;
CREATE FUNCTION pg_temp.site(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer_site WHERE plant_name = n || ' Plant' $$;
CREATE FUNCTION pg_temp.neworder(n text, cust text DEFAULT 'DEMO SO Tools') RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO erp.sales_order (company_id, source, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, po_no, po_date, freight_terms, internal_note, created_by)
  SELECT 1, 'direct', s.customer_id, s.id, (SELECT id FROM erp.address WHERE customer_site_id = s.id AND kind = 'billing'), (SELECT id FROM erp.address WHERE customer_site_id = s.id AND kind = 'delivery'),
         pg_temp.uid('Sales'), 'DEMO-PO-1', erp.today_ist(), 'paid', n, erp.actor_id() FROM erp.customer_site s WHERE s.id = pg_temp.site(cust) RETURNING id $$;
CREATE FUNCTION pg_temp.o(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_order WHERE internal_note = n $$;
CREATE FUNCTION pg_temp.line(n text, qty numeric DEFAULT 10, r numeric DEFAULT 100) RETURNS void LANGUAGE sql AS $$
  INSERT INTO erp.sales_order_line (order_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis)
  VALUES (pg_temp.o(n), 1, (SELECT id FROM erp.grade WHERE code = 'EN31'), 'ROUND', '{"dia": 50, "length": 1000}', 'pcs', qty, r, 'per_kg') $$;
CREATE FUNCTION pg_temp.confirm(n text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.sales_order o SET status = 'confirmed', number = d.formatted, document_number_id = d.id, confirmed_at = now(), confirmed_by = erp.actor_id()
    FROM erp.next_document_number('sales_order', 'sales_order', erp.today_ist(), erp.actor_id()) d WHERE o.id = pg_temp.o(n) $$;
-- Two bars in stock: one EN31, one D2.
DO $$
DECLARE b bigint;
BEGIN
  INSERT INTO erp.opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO SO', pg_temp.uid('Stores')) RETURNING id INTO b;
  INSERT INTO erp.opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id, old_marking)
  SELECT b, row_number() OVER (ORDER BY g.code), p.id, 1, 3000, 46.240, 'main', (SELECT id FROM erp.rack WHERE code = 'SO/R1'), 'SO-' || g.code FROM erp.product p JOIN erp.grade g ON g.id = p.grade_id;
  PERFORM set_config('erp.opening_approve', b::text, true);
  UPDATE erp.opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE id = b;
  PERFORM erp.opening_write_stock(b, pg_temp.uid('Stores'), current_date);
  PERFORM set_config('erp.opening_approve', '', true);
END $$;
CREATE FUNCTION pg_temp.bar(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.stock_piece WHERE old_marking = 'SO-' || g $$;
CREATE FUNCTION pg_temp.ln(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_order_line WHERE order_id = pg_temp.o(n) $$;

-- ---------- making and confirming (S02, S04, H01, H05) ----------
SELECT pg_temp.act('Sales');
SELECT pg_temp.ok('S02', 'Sales makes a draft order', $q$SELECT pg_temp.neworder('A'); SELECT pg_temp.line('A')$q$);
SELECT pg_temp.act('Stores');
SELECT pg_temp.refused('S02', 'Stores cannot make an order', $q$SELECT pg_temp.neworder('X')$q$, 'permission');
SELECT pg_temp.act('Sales');
SELECT pg_temp.refused('S02', 'An order starts as a draft, never confirmed at once', $q$INSERT INTO erp.sales_order (company_id, source, customer_id, site_id, salesperson_id, status, created_by) SELECT 1, 'direct', customer_id, id, pg_temp.uid('Sales'), 'confirmed', pg_temp.uid('Sales') FROM erp.customer_site WHERE id = pg_temp.site('DEMO SO Tools')$q$, 'draft');
SELECT pg_temp.refused('C12', 'The address of another plant is refused', $q$UPDATE erp.sales_order SET ship_address_id = (SELECT id FROM erp.address WHERE customer_site_id = pg_temp.site('DEMO SO Other') LIMIT 1) WHERE id = pg_temp.o('A')$q$, 'another plant');
SELECT pg_temp.refused('H01', 'Above the credit limit the order is not confirmed', $q$SELECT pg_temp.confirm('A')$q$, 'credit');
SELECT pg_temp.act('Head');
SELECT pg_temp.ok('H01', 'The Accounts head allows it', $q$UPDATE erp.sales_order SET credit_approved_by = pg_temp.uid('Head'), credit_approved_upto = 999999, credit_reason = 'DEMO good payer' WHERE id = pg_temp.o('A')$q$);
SELECT pg_temp.act('Sales');
SELECT pg_temp.ok('S04', 'Confirming gives the number', $q$SELECT pg_temp.confirm('A')$q$);
SELECT pg_temp.eq('S04', 'The number is SO/ and the year', (SELECT number ~ '^SO/[0-9]{2}-[0-9]{2}/[0-9]{4}$' FROM sales_order WHERE id = pg_temp.o('A')), true);
-- ---------- after confirming (S12, S13, S14, S15) ----------
SELECT pg_temp.refused('S12', 'A confirmed order''s line changes only by an amendment', $q$UPDATE erp.sales_order_line SET quantity = 12 WHERE id = pg_temp.ln('A')$q$, 'amendment');
SELECT pg_temp.refused('S12', 'Nor its customer PO', $q$UPDATE erp.sales_order SET po_no = 'OTHER' WHERE id = pg_temp.o('A')$q$, 'amendment');
SELECT pg_temp.refused('S04', 'The number never changes', $q$UPDATE erp.sales_order SET number = 'SO/1' WHERE id = pg_temp.o('A')$q$, 'number');
SELECT pg_temp.refused('S13', 'Sales cannot cancel a confirmed order', $q$UPDATE erp.sales_order SET status = 'cancelled', status_reason = 'DEMO' WHERE id = pg_temp.o('A')$q$, 'Owner');
SELECT pg_temp.refused('S14', 'Nothing has gone out: it is not short-closed', $q$UPDATE erp.sales_order SET status = 'closed', status_reason = 'DEMO' WHERE id = pg_temp.o('A')$q$, 'Nothing has gone out');
-- ---------- bars kept for an order (N10) ----------
SELECT pg_temp.refused('N10', 'A bar of another grade is not kept for the line', $q$INSERT INTO erp.stock_reservation (piece_id, order_line_id, kept_by) VALUES (pg_temp.bar('D2'), pg_temp.ln('A'), pg_temp.uid('Sales'))$q$, 'another grade');
SELECT pg_temp.ok('N10', 'A bar of the grade is kept', $q$INSERT INTO erp.stock_reservation (piece_id, order_line_id, kept_by) VALUES (pg_temp.bar('EN31'), pg_temp.ln('A'), pg_temp.uid('Sales'))$q$);
SELECT pg_temp.refused('N10', 'Nobody else keeps the same bar', $q$INSERT INTO erp.stock_reservation (piece_id, order_line_id, kept_by) VALUES (pg_temp.bar('EN31'), pg_temp.ln('A'), pg_temp.uid('Sales'))$q$, 'stock_reservation_piece_uq');
SELECT pg_temp.refused('N10', 'A kept bar is never just removed', $q$DELETE FROM erp.stock_reservation$q$, 'released');
SELECT pg_temp.ok('N10', 'It is released with a reason', $q$UPDATE erp.stock_reservation SET released_at = now(), released_by = pg_temp.uid('Sales'), release_reason = 'DEMO not needed'$q$);
SELECT pg_temp.act('Owner');
SELECT pg_temp.ok('S13', 'An Owner cancels it with a reason', $q$UPDATE erp.sales_order SET status = 'cancelled', status_reason = 'DEMO customer stopped' WHERE id = pg_temp.o('A')$q$);
SELECT pg_temp.refused('S15', 'A cancelled order is not reopened', $q$UPDATE erp.sales_order SET status = 'confirmed' WHERE id = pg_temp.o('A')$q$, 'not reopened');
SELECT pg_temp.refused('S13', 'An order is never deleted', $q$DELETE FROM erp.sales_order WHERE id = pg_temp.o('A')$q$, 'delete');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '028 tests failed'; END IF; END $$;
ROLLBACK;
