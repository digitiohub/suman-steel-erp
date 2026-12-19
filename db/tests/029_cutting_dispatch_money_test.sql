-- Tests for db/schema/029–032 (Phases 5a, 4b, 4c, 6) — cutting, challan, invoice, credit note, receipts, vendor
-- payments and their Tally vouchers, checked in the database itself (the second line of defence). Rules CT03, CT07,
-- CT09, CT10, L12, L14, L18, I01, I20, K03, M (UTR), M09, X05, W02, W03, TL02. Invented demo data; everything is rolled back.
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
INSERT INTO app_user (full_name) VALUES ('DEMO DM Owner'), ('DEMO DM Sales'), ('DEMO DM Stores'), ('DEMO DM Head'), ('DEMO DM Purchase');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO DM Owner' THEN 'owner' WHEN 'DEMO DM Sales' THEN 'sales' WHEN 'DEMO DM Stores' THEN 'stores_dispatch'
                                                      WHEN 'DEMO DM Head' THEN 'accounts_head' ELSE 'purchase' END
 WHERE u.full_name LIKE 'DEMO DM %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('DEMO DM Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO DM Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Die steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
CREATE FUNCTION pg_temp.prod(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT p.id FROM erp.product p JOIN erp.grade gr ON gr.id = p.grade_id WHERE gr.code = g $$;
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse');
WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO DM Dies', true, '27') RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, no_limit, no_limit_approved_by) SELECT id, 1, 'Main', 'credit', 30, true, pg_temp.uid('DEMO DM Owner') FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 1', 'Pune', '27', '411001' FROM s;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO DM Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
-- Two opening bars of 1000 mm: EN31 (valued at ₹95.50/kg) and D2.
INSERT INTO opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO DM', pg_temp.uid('DEMO DM Stores'));
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id)
SELECT b.id, x.n, pg_temp.prod(x.g), 1, 1000, 15.413, 'main', (SELECT id FROM rack) FROM opening_stock_batch b, (VALUES (1, 'EN31'), (2, 'D2')) x(n, g);
SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch), false);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now();
SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch;
SELECT set_config('erp.opening_approve', '', false);
CREATE FUNCTION pg_temp.bar(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT sp.id FROM erp.stock_piece sp WHERE sp.product_id = pg_temp.prod(g) AND sp.source = 'opening' $$;
-- A confirmed order: 2 pieces of EN31 × 300 mm.
INSERT INTO sales_order (company_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, order_date, verbal_by, internal_note, freight_terms, inter_state, created_by)
SELECT 1, s.customer_id, s.id, a.id, a.id, pg_temp.uid('DEMO DM Sales'), today_ist(), 'DEMO', 'DM1', 'to_pay', false, pg_temp.uid('DEMO DM Sales') FROM customer_site s JOIN address a ON a.customer_site_id = s.id;
INSERT INTO sales_order_line (order_id, line_no, grade_id, shape_code, product_id, dims, unit, quantity, weight_kg, rate, rate_basis)
SELECT o.id, 1, (SELECT id FROM grade WHERE code = 'EN31'), 'ROUND', pg_temp.prod('EN31'), '{"dia": "50", "length": "300"}', 'pcs', 2, 9.248, 180, 'per_kg' FROM sales_order o;
UPDATE sales_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = pg_temp.uid('DEMO DM Sales'), delivery_date = today_ist() + 3
  FROM next_document_number('sales_order', 'sales_order', today_ist(), pg_temp.uid('DEMO DM Sales')) n;
CREATE FUNCTION pg_temp.line() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_order_line $$;

-- ---------- cutting (029) ----------
SELECT pg_temp.act('DEMO DM Stores');
SELECT pg_temp.refused('CT03', 'A bar of another grade is never cut for the line', $q$INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, pieces, kerf_mm, planned_by)
  VALUES (1, pg_temp.line(), pg_temp.bar('D2'), (SELECT id FROM machine), 300, 2, 0, erp.actor_id())$q$, 'not the ordered grade');
SELECT pg_temp.refused('CT05', 'A bar too short for the pieces and the blade is refused', $q$INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, pieces, kerf_mm, planned_by)
  VALUES (1, pg_temp.line(), pg_temp.bar('EN31'), (SELECT id FROM machine), 600, 2, 0, erp.actor_id())$q$, 'too short');
SELECT pg_temp.ok('CT01', 'The cut is planned on the right bar', $q$INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, pieces, kerf_mm, note, planned_by)
  VALUES (1, pg_temp.line(), pg_temp.bar('EN31'), (SELECT id FROM machine), 300, 2, 0, 'J1', erp.actor_id())$q$);
SELECT pg_temp.refused('CT03', 'A bar already planned is not planned again', $q$INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, pieces, kerf_mm, planned_by)
  VALUES (1, pg_temp.line(), pg_temp.bar('EN31'), (SELECT id FROM machine), 300, 1, 0, erp.actor_id())$q$, 'not free');
SELECT pg_temp.refused('CT07', 'A cut is released only with its operator', $q$UPDATE cutting_job SET status = 'released' WHERE note = 'J1'$q$, 'Choose the operator');
SELECT pg_temp.ok('CT07', 'With the operator it is released', $q$UPDATE cutting_job SET status = 'released', operator_id = erp.actor_id() WHERE note = 'J1'$q$);
SELECT pg_temp.refused('CT09', 'A cut is finished only by weighing', $q$UPDATE cutting_job SET status = 'weighed', weighed_at = now(), cut_kg = 9 WHERE note = 'J1'$q$, 'only by weighing');
SELECT pg_temp.refused('CT09', 'Every piece is weighed', $q$SELECT cutting_weigh((SELECT id FROM cutting_job), ARRAY[4.6]::numeric[], NULL, NULL, erp.actor_id())$q$, 'Weigh every piece');
SELECT pg_temp.refused('CT10', 'Stock never moves without the document that causes it', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id) SELECT pg_temp.bar('EN31'), 'cut', current_date, -1, -15.413, 'main', (SELECT id FROM rack), (SELECT id FROM cutting_job)$q$, 'written only by the document');
SELECT pg_temp.ok('CT10', 'Weighing takes the bar out and brings the pieces and the remnant in', $q$SELECT cutting_weigh((SELECT id FROM cutting_job), ARRAY[4.62, 4.63]::numeric[], 394, 6.07, erp.actor_id())$q$);
SELECT pg_temp.eq('CT10', 'The bar has left Main stock', (SELECT piece_location(pg_temp.bar('EN31'))), NULL::text);
SELECT pg_temp.eq('RM01', 'The remnant is numbered from its bar with a letter', (SELECT number FROM stock_piece WHERE source = 'remnant') = (SELECT number FROM stock_piece WHERE id = pg_temp.bar('EN31')) || '-A', true);
SELECT pg_temp.eq('CT10', 'The saw loss is what the bar weighed less what came back', (SELECT loss_kg FROM cutting_job), 0.093::numeric);

-- ---------- challan and invoice (030) ----------
SELECT pg_temp.act('DEMO DM Sales');
SELECT pg_temp.ok('L12', 'A draft challan carries the two cut pieces', $q$INSERT INTO delivery_challan (company_id, customer_site_id, challan_date, vehicle_no, created_by) SELECT 1, id, today_ist(), 'DM1', erp.actor_id() FROM customer_site;
  INSERT INTO delivery_challan_line (challan_id, line_no, order_line_id, piece_id, pieces, weight_kg, length_mm)
  SELECT (SELECT id FROM delivery_challan), row_number() OVER (ORDER BY sp.id), pg_temp.line(), sp.id, 1, sp.weight_kg, sp.length_mm FROM stock_piece sp WHERE sp.source = 'cut'$q$);
SELECT pg_temp.refused('L14', 'A challan is posted only by Post', $q$UPDATE delivery_challan SET status = 'ready', number = '9', posted_at = now()$q$, 'only by Post');
SELECT pg_temp.refused('I01', 'An invoice is never made by hand', $q$INSERT INTO sales_invoice (company_id, challan_id, number, invoice_date, customer_site_id, inter_state, created_by) SELECT 1, id, 'X', today_ist(), customer_site_id, false, erp.actor_id() FROM delivery_challan$q$, 'by posting its challan');
SELECT pg_temp.ok('L05', 'Posting takes the number, the stock and makes the invoice with the same number', $q$SELECT challan_post((SELECT id FROM delivery_challan), erp.actor_id())$q$);
SELECT pg_temp.eq('I05', 'The invoice carries the challan''s number', (SELECT i.number = c.number FROM sales_invoice i JOIN delivery_challan c ON c.id = i.challan_id), true);
SELECT pg_temp.refused('L18', 'The pieces of a posted challan do not change', $q$DELETE FROM delivery_challan_line$q$, 'do not change');
SELECT pg_temp.refused('L18', 'A challan is never deleted', $q$DELETE FROM delivery_challan$q$, 'never deleted');
SELECT pg_temp.ok('I20', 'Sales submits the invoice', $q$UPDATE sales_invoice SET status = 'submitted', submitted_by = erp.actor_id()$q$);
SELECT pg_temp.refused('I20', 'The maker cannot approve it', $q$UPDATE sales_invoice SET status = 'posted'$q$, 'permission');
SELECT pg_temp.act('DEMO DM Head');
SELECT pg_temp.ok('I20', 'The Accounts head posts it', $q$UPDATE sales_invoice SET status = 'posted'$q$);
SELECT pg_temp.eq('L17', 'Its challan shows Invoiced', (SELECT status FROM delivery_challan), 'invoiced');
SELECT pg_temp.eq('TL02', 'Posting queued one Sales voucher', (SELECT count(*) FROM tally_voucher WHERE voucher_type = 'Sales'), 1::bigint);
SELECT pg_temp.refused('TL02', 'A voucher is never queued by hand', $q$INSERT INTO tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount) VALUES (1, 'receipt', 9, 'Receipt', 'X', today_ist(), 'X', 1)$q$, 'queued only by posting');
SELECT pg_temp.refused('I22', 'A posted invoice is cancelled only with a reason', $q$UPDATE sales_invoice SET status = 'cancelled'$q$, 'reason');
SELECT pg_temp.act('DEMO DM Sales');
SELECT pg_temp.refused('K03', 'A credit note above the invoice balance is refused at posting', $q$INSERT INTO sales_credit_note (company_id, invoice_id, kind, note_date, reason, created_by) SELECT 1, id, 'rate_difference', today_ist(), 'DEMO', erp.actor_id() FROM sales_invoice;
  INSERT INTO sales_credit_note_line (note_id, invoice_line_id, quantity, rate) SELECT (SELECT id FROM sales_credit_note), id, 100, 1000 FROM sales_invoice_line LIMIT 1;
  SELECT pg_temp.act('DEMO DM Head'); UPDATE sales_credit_note SET status = 'posted', number = 'CN/T/1'$q$, 'more than the invoice still owes');

-- ---------- receipts and payments (031) ----------
SELECT pg_temp.act('DEMO DM Head');
SELECT pg_temp.ok('M01', 'A receipt by NEFT', $q$INSERT INTO receipt (company_id, number, customer_id, receipt_date, amount, mode, utr, created_by) SELECT 1, 'RCT/T/1', id, today_ist(), 100, 'neft', 'DMUTR0001', erp.actor_id() FROM customer$q$);
SELECT pg_temp.refused('M', 'The same UTR is never entered twice', $q$INSERT INTO receipt (company_id, number, customer_id, receipt_date, amount, mode, utr, created_by) SELECT 1, 'RCT/T/2', id, today_ist(), 100, 'neft', 'dmutr0001', erp.actor_id() FROM customer$q$, 'receipt_utr_uq');
SELECT pg_temp.refused('X05', 'Cash of ₹2 lakh or more from one customer in a day is refused', $q$INSERT INTO receipt (company_id, number, customer_id, receipt_date, amount, mode, created_by) SELECT 1, 'RCT/T/3', id, today_ist(), 200000, 'cash', erp.actor_id() FROM customer$q$, 'Cash of');
SELECT pg_temp.refused('M09', 'More than the receipt has free is never applied', $q$INSERT INTO receipt_allocation (receipt_id, invoice_id, amount) SELECT (SELECT id FROM receipt), id, 500 FROM sales_invoice$q$, 'still free');
SELECT pg_temp.ok('M09', 'The receipt is applied within what it has', $q$INSERT INTO receipt_allocation (receipt_id, invoice_id, amount) SELECT (SELECT id FROM receipt), id, 100 FROM sales_invoice$q$);
SELECT pg_temp.refused('M', 'A receipt''s amount never changes', $q$UPDATE receipt SET amount = 90$q$, 'never change');
SELECT pg_temp.refused('M09', 'An allocation is never deleted', $q$DELETE FROM receipt_allocation$q$, 'never deleted');
SELECT pg_temp.act('DEMO DM Purchase');
SELECT pg_temp.ok('W03', 'A payment starts as a draft', $q$INSERT INTO vendor_payment (company_id, vendor_id, payment_date, amount, mode, is_advance, note, created_by) SELECT 1, id, today_ist(), 5000, 'cash', true, 'P1', erp.actor_id() FROM vendor$q$);
SELECT pg_temp.refused('W03', 'Only an Owner approves a payment', $q$UPDATE vendor_payment SET status = 'approved', number = 'VP/T/1'$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO DM Owner');
SELECT pg_temp.ok('W03', 'The Owner approves it', $q$UPDATE vendor_payment SET status = 'approved', number = 'VP/T/1'$q$);
SELECT pg_temp.refused('W03', 'An approved payment does not change', $q$UPDATE vendor_payment SET amount = 4000$q$, 'does not change');
SELECT pg_temp.ok('TL02', 'Marking it paid queues its Payment voucher', $q$UPDATE vendor_payment SET status = 'paid'$q$);
SELECT pg_temp.eq('TL02', 'One Payment voucher', (SELECT count(*) FROM tally_voucher WHERE voucher_type = 'Payment'), 1::bigint);
INSERT INTO vendor_payment (company_id, vendor_id, payment_date, amount, mode, is_advance, note, created_by) SELECT 1, id, today_ist(), 10, 'cash', true, 'P2', erp.actor_id() FROM vendor;
SELECT pg_temp.refused('W02', 'The person who entered a payment cannot approve it', $q$UPDATE vendor_payment SET status = 'approved', number = 'VP/T/2' WHERE note = 'P2'$q$, 'cannot approve it');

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
