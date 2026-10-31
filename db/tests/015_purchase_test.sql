-- Tests for db/schema/015_purchase.sql (Phase 3a) — every test names the rule it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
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

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO PO Owner'), ('DEMO PO Purchase'), ('DEMO PO Stores'), ('DEMO PO Sales'), ('DEMO PO Viewer'), ('DEMO PO Head');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO PO Owner' THEN 'owner' WHEN 'DEMO PO Purchase' THEN 'purchase'
                                                      WHEN 'DEMO PO Stores' THEN 'stores_dispatch' WHEN 'DEMO PO Sales' THEN 'sales'
                                                      WHEN 'DEMO PO Head' THEN 'accounts_head' ELSE 'view_only' END
 WHERE u.full_name LIKE 'DEMO PO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.po(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_order WHERE note = n $$;
CREATE FUNCTION pg_temp.req(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_requisition WHERE note = n $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO PO Owner'), now()),
  ('7225', 'HSN', 'DEMO Flat-rolled alloy steel', 'verified', pg_temp.uid('DEMO PO Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO PO Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing steel'), ('D2', 'TOOL', 'DEMO Cold work');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'PLATE', 20, h.id, 'kg', 1000 FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7225';
INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'RING', 200, 100, 50, h.id, 'pcs', 10 FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7228';
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, is_active, status_reason)
SELECT g.id, 'ROUND', 80, h.id, false, 'DEMO no longer stocked' FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT pg_temp.p('EN31 Round Ø80'), 1, 6000;

INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO PO Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 45),
       ('DEMO PO Gujarat Mills', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('24AADCG5678F1Z'), 'AADCG5678F', '24', 30),
       ('DEMO PO Grinders', ARRAY[list_entry_id('vendor_type', 'Machining & Grinding')], pg_temp.gstin('27AADCH2222G1Z'), 'AADCH2222G', '27', 15);
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, purchase_hold, purchase_hold_reason)
VALUES ('DEMO PO Held Supplier', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCJ3333H1Z'), 'AADCJ3333H', '27', true, 'DEMO quality complaints');
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code)
VALUES ('DEMO PO Unregistered Trader', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code)
VALUES ('DEMO PO Nordic Steel', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '96', 'SE');

-- ---------- settings (O04, O14) ----------
SELECT pg_temp.eq('O04', 'The approval limit starts at the blueprint''s example, ₹5 lakh; over-receipt 5% for Purchase, no upper limit for the Owner (O14)',
  (SELECT po_approval_limit::text || '/' || over_receipt_staff_pct::text || '/' || coalesce(over_receipt_owner_pct::text, '—') FROM purchase_settings), '500000.00/5.00/—');
SELECT pg_temp.act('DEMO PO Purchase');
SELECT pg_temp.refused('O04', 'Purchase cannot change the approval limit (company.settings, Owners)', $q$UPDATE purchase_settings SET po_approval_limit = 900000$q$, 'permission to set the purchase limits');
SELECT pg_temp.act('DEMO PO Owner');
SELECT pg_temp.ok('O04', 'An Owner sets the approval limit to ₹1,00,000', $q$UPDATE purchase_settings SET po_approval_limit = 100000.00$q$);
SELECT pg_temp.refused('O14', 'The Owner-only limit is never below the Purchase limit', $q$UPDATE purchase_settings SET over_receipt_staff_pct = 5, over_receipt_owner_pct = 3$q$, 'purchase_settings_owner_above_staff');
SELECT pg_temp.ok('O14', 'An Owner sets the two over-receipt limits: Purchase up to 5%, the Owner up to 10%', $q$UPDATE purchase_settings SET over_receipt_owner_pct = 10$q$);

-- ---------- O06 next working day ----------
SELECT pg_temp.eq('O06', 'Next working day after a Monday is the Tuesday', next_working_day(DATE '2026-11-02'), DATE '2026-11-03');
SELECT pg_temp.eq('O06', 'Next working day after a Saturday is the Monday (Sunday moves to Monday)', next_working_day(DATE '2026-10-31'), DATE '2026-11-02');

-- ---------- weights, amounts, GST: exact decimals (P08, O02, O05, G13) ----------
SELECT pg_temp.eq('P08', 'A kg line weighs its quantity, to 3 decimals', line_weight_kg(pg_temp.p('EN31 Round Ø50'), 'kg', 500.125, NULL), 500.125);
SELECT pg_temp.eq('P08', '10 bars of EN31 Ø50 × 5500 mm weigh 847.739 kg (π/4 × 50² × 5500 × 7.85 ÷ 1,000,000 × 10)', line_weight_kg(pg_temp.p('EN31 Round Ø50'), 'bar', 10, 5500), 847.739);
SELECT pg_temp.eq('P08', '4 rings OD 200 × ID 100 × H 50 weigh 36.992 kg', line_weight_kg(pg_temp.p('D2 Ring OD 200 × ID 100 × H 50'), 'pcs', 4, NULL), 36.992);
SELECT pg_temp.eq('P08', 'A plate by the piece has no weight until each piece''s size is typed', line_weight_kg(pg_temp.p('D2 Plate 20 thick'), 'pcs', 2, NULL), NULL::numeric);
SELECT pg_temp.eq('P08', '12.5 m of EN31 Ø50 weighs 192.668 kg', line_weight_kg(pg_temp.p('EN31 Round Ø50'), 'm', 12.5, NULL), 192.668);
SELECT pg_temp.eq('O02', 'Per kg: 847.739 kg × ₹95.50 = ₹80,959.07 (rounded to the paisa)', po_line_amount('per_kg', 'bar', 10, 847.739, 5500, 95.50), 80959.07);
SELECT pg_temp.eq('O02', 'Per piece: 4 × ₹1,250.25 = ₹5,001.00', po_line_amount('per_piece', 'pcs', 4, NULL, NULL, 1250.25), 5001.00);
SELECT pg_temp.eq('O02', 'Per bar: 10 bars × ₹8,000 = ₹80,000.00', po_line_amount('per_bar', 'bar', 10, NULL, 5500, 8000), 80000.00);
SELECT pg_temp.eq('O02', 'Per metre: 10 bars × 5.5 m × ₹150 = ₹8,250.00', po_line_amount('per_metre', 'bar', 10, NULL, 5500, 150), 8250.00);
SELECT pg_temp.eq('O02', 'Per lot: the rate is the amount', po_line_amount('per_lot', 'kg', 300, 300, NULL, 25000), 25000.00);
SELECT pg_temp.eq('O02', 'Per service: quantity × rate', po_line_amount('per_service', 'pcs', 3, NULL, NULL, 999.99), 2999.97);
SELECT pg_temp.eq('O02', 'Per piece does not fit a line in kg (no amount)', po_line_amount('per_piece', 'kg', 4, 4, NULL, 100), NULL::numeric);
SELECT pg_temp.eq('O05', 'Within Maharashtra: ₹80,956.11 at 18% is CGST ₹7,286.05 + SGST ₹7,286.05', (SELECT cgst::text || '+' || sgst::text || '+' || igst::text FROM gst_split(80956.11, 18, false)), '7286.05+7286.05+0.00');
SELECT pg_temp.eq('O05', 'Across states: ₹80,956.11 at 18% is IGST ₹14,572.10', (SELECT cgst::text || '+' || sgst::text || '+' || igst::text FROM gst_split(80956.11, 18, true)), '0.00+0.00+14572.10');

-- ---------- R01, R02, R07 requisitions ----------
SELECT pg_temp.act('DEMO PO Viewer');
SELECT pg_temp.refused('R01', 'View only cannot raise a requisition (purchase.requisition.create)', $q$INSERT INTO purchase_requisition (company_id, created_by, note) VALUES (1, pg_temp.uid('DEMO PO Viewer'), 'DEMO R viewer')$q$, 'permission to raise or change a purchase requisition');
SELECT pg_temp.act('DEMO PO Stores');
SELECT pg_temp.ok('R01', 'Stores raises a requisition: it saves as a draft without a number',
  $q$INSERT INTO purchase_requisition (company_id, created_by, note) VALUES (1, pg_temp.uid('DEMO PO Stores'), 'DEMO R1')$q$);
SELECT pg_temp.refused('R01', 'A requisition cannot start as submitted', $q$INSERT INTO purchase_requisition (company_id, created_by, note, status) VALUES (1, pg_temp.uid('DEMO PO Stores'), 'DEMO R bad', 'submitted')$q$, 'starts as a draft');
SELECT pg_temp.refused('R02', 'A requisition with no lines cannot be submitted',
  $q$UPDATE purchase_requisition SET status = 'submitted', number = 'PR/26-27/9999', document_number_id = (SELECT min(id) FROM document_number), requisition_date = DATE '2026-10-31', submitted_at = now() WHERE note = 'DEMO R1'$q$, 'at least one line');
SELECT pg_temp.refused('P12', 'A deactivated product cannot go on a requisition',
  $q$INSERT INTO purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by) VALUES (pg_temp.req('DEMO R1'), 1, pg_temp.p('EN31 Round Ø80'), 500, 'kg', DATE '2026-11-10')$q$, 'deactivated');
SELECT pg_temp.refused('R02', 'A line is for stock now: sales orders come in Phase 4',
  $q$INSERT INTO purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by, purpose, sales_order_id) VALUES (pg_temp.req('DEMO R1'), 1, pg_temp.p('EN31 Round Ø50'), 500, 'kg', DATE '2026-11-10', 'sales_order', 1)$q$, 'Sales orders come in Phase 4');
SELECT pg_temp.refused('R02', 'Pieces are whole numbers', $q$INSERT INTO purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by) VALUES (pg_temp.req('DEMO R1'), 1, pg_temp.p('D2 Ring OD 200 × ID 100 × H 50'), 2.5, 'pcs', DATE '2026-11-10')$q$, 'purchase_requisition_line_whole');
SELECT pg_temp.ok('R02', 'Two lines with product, quantity in kg (3 decimals), required-by date and purpose stock',
  $q$INSERT INTO purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by) VALUES
     (pg_temp.req('DEMO R1'), 1, pg_temp.p('EN31 Round Ø50'), 1000.500, 'kg', DATE '2026-11-10'),
     (pg_temp.req('DEMO R1'), 2, pg_temp.p('D2 Ring OD 200 × ID 100 × H 50'), 10, 'pcs', DATE '2026-11-20')$q$);
SELECT pg_temp.ok('R07', 'Submitting takes PR/26-27/0001 from the numbering service (no approval: owner, 12 Oct 2026)',
  $q$WITH n AS (SELECT * FROM next_document_number('purchase_requisition', 'purchase_requisition', DATE '2026-10-31', pg_temp.uid('DEMO PO Stores')))
     UPDATE purchase_requisition SET status = 'submitted', number = n.formatted, document_number_id = n.id, requisition_date = DATE '2026-10-31',
            submitted_by = pg_temp.uid('DEMO PO Stores'), submitted_at = now() FROM n WHERE note = 'DEMO R1'$q$);
SELECT pg_temp.eq('R07', 'The first requisition of 2026-27 is PR/26-27/0001', (SELECT number FROM purchase_requisition WHERE note = 'DEMO R1'), 'PR/26-27/0001');
SELECT pg_temp.refused('R07', 'A requisition''s number never changes', $q$UPDATE purchase_requisition SET number = 'PR/26-27/0042' WHERE note = 'DEMO R1'$q$, 'never change');
SELECT pg_temp.refused('R01', 'A submitted requisition''s lines cannot be changed', $q$UPDATE purchase_requisition_line SET quantity = 2000 WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1$q$, 'Only a draft requisition');
SELECT pg_temp.refused('R01', 'A requisition is never deleted', $q$DELETE FROM purchase_requisition WHERE note = 'DEMO R1'$q$, 'never deleted');
SELECT pg_temp.eq('R05', 'A new requisition is Submitted, nothing ordered', requisition_progress(pg_temp.req('DEMO R1')), 'submitted');

-- ---------- O03, V05, V06, V09 vendors on a purchase order ----------
SELECT pg_temp.act('DEMO PO Sales');
SELECT pg_temp.refused('O03', 'Sales cannot make a purchase order (purchase.order.create)',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO PO Mumbai Alloys'), DATE '2026-10-31', DATE '2026-11-02', 45, 'paid', pg_temp.uid('DEMO PO Sales'), false, 'DEMO sales')$q$, 'permission to make a purchase order');
SELECT pg_temp.act('DEMO PO Purchase');
SELECT pg_temp.refused('V09', 'A vendor on purchase hold is refused on a new order',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state) VALUES (1, pg_temp.v('DEMO PO Held Supplier'), DATE '2026-10-31', DATE '2026-11-02', 0, 'paid', pg_temp.uid('DEMO PO Purchase'), false)$q$, 'on purchase hold');
SELECT pg_temp.refused('V05', 'A Machining & Grinding vendor is not a material-purchase type',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state) VALUES (1, pg_temp.v('DEMO PO Grinders'), DATE '2026-10-31', DATE '2026-11-02', 0, 'paid', pg_temp.uid('DEMO PO Purchase'), false)$q$, 'material purchase');
SELECT pg_temp.refused('O03', 'An unregistered vendor has no GSTIN to check [PENDING Q-3a-3]',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state) VALUES (1, pg_temp.v('DEMO PO Unregistered Trader'), DATE '2026-10-31', DATE '2026-11-02', 0, 'paid', pg_temp.uid('DEMO PO Purchase'), false)$q$, 'no valid GSTIN');
SELECT pg_temp.refused('O03', 'An overseas vendor waits for the owner''s answers on imports [PENDING Q-3a-3]',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state) VALUES (1, pg_temp.v('DEMO PO Nordic Steel'), DATE '2026-10-31', DATE '2026-11-02', 0, 'paid', pg_temp.uid('DEMO PO Purchase'), false)$q$, 'overseas');
SELECT pg_temp.ok('O05', 'Purchase makes a draft order to the Mumbai vendor',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO PO Mumbai Alloys'), DATE '2026-10-31', DATE '2026-11-12', 45, 'paid', pg_temp.uid('DEMO PO Purchase'), true, 'DEMO PO1')$q$);
SELECT pg_temp.eq('O05', 'Mumbai vendor, our state 27: CGST + SGST (the guard decides, whatever was sent)', (SELECT inter_state FROM purchase_order WHERE note = 'DEMO PO1'), false);
SELECT pg_temp.ok('O05', 'A draft order to the Gujarat vendor',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO PO Gujarat Mills'), DATE '2026-10-31', DATE '2026-11-02', 30, 'to_pay', pg_temp.uid('DEMO PO Purchase'), false, 'DEMO PO2')$q$);
SELECT pg_temp.eq('O05', 'Gujarat vendor (24) against ours (27): IGST', (SELECT inter_state FROM purchase_order WHERE note = 'DEMO PO2'), true);

-- lines: from the requisition (R05) and direct
SELECT pg_temp.refused('R05', 'A line from a requisition keeps its product and unit',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, hsn_id) VALUES (pg_temp.po('DEMO PO1'), 1, pg_temp.p('EN31 Round Ø50'),
     (SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1), 600, 'bar', (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')))$q$, 'keeps its product and unit');
SELECT pg_temp.refused('R05', 'A requisition line is never ordered beyond its quantity (1000.5 kg asked, 1200 kg ordered)',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, hsn_id) VALUES (pg_temp.po('DEMO PO1'), 1, pg_temp.p('EN31 Round Ø50'),
     (SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1), 1200, 'kg', (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')))$q$, 'would come to 1200 kg');
SELECT pg_temp.ok('R05', 'Order 600 kg of the requisition''s 1000.5 kg on the first order (split across orders)',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, weight_kg, hsn_id) VALUES (pg_temp.po('DEMO PO1'), 1, pg_temp.p('EN31 Round Ø50'),
     (SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1), 600, 'kg', 600, (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')))$q$);
SELECT pg_temp.ok('R05', 'The other 400.5 kg on the second order',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id) VALUES (pg_temp.po('DEMO PO2'), 1, pg_temp.p('EN31 Round Ø50'),
     (SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1), 400.5, 'kg', 400.5, 98.00, 'per_kg', (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')))$q$);
SELECT pg_temp.eq('R06', 'While both orders are drafts, the requisition line shows 1000.5 kg being ordered and nothing ordered',
  (SELECT ordered::text || '/' || being_ordered::text FROM requisition_line_progress((SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1))), '0.000/1000.500');
SELECT pg_temp.refused('G05', 'A line''s HSN is its product''s HSN',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, hsn_id) VALUES (pg_temp.po('DEMO PO1'), 9, pg_temp.p('EN31 Round Ø50'), 1, 'kg', (SELECT id FROM hsn_code WHERE code = '7225'))$q$, 'its product''s HSN');
SELECT pg_temp.ok('O02', 'A direct line: 2 plates of D2 20 thick, per kg, weight not entered yet',
  $q$INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, rate, rate_basis, hsn_id) VALUES (pg_temp.po('DEMO PO1'), 2, pg_temp.p('D2 Plate 20 thick'), 2, 'pcs', 140.00, 'per_kg', (SELECT hsn_id FROM product WHERE id = pg_temp.p('D2 Plate 20 thick')))$q$);

-- ---------- O03 Confirm: one set of checks ----------
SELECT pg_temp.eq('O03', 'The checks list every missing piece: no rate, no basis, a kg line without weight, no GST rate line yet',
  array_to_string(po_confirm_problems(pg_temp.po('DEMO PO1')), ' | '),
  'Line 1 (EN31 Round Ø50): enter the rate. | Line 1 (EN31 Round Ø50): choose the rate basis. | Line 1 (EN31 Round Ø50): its GST rate is not the one in force on 31 Oct 2026 — open the order again. | Line 2 (D2 Plate 20 thick): a kg line needs its weight in kg. | Line 2 (D2 Plate 20 thick): its GST rate is not the one in force on 31 Oct 2026 — open the order again. | The delivery date is later than a requisition’s required-by date: give the reason (O06).');
UPDATE purchase_order_line SET rate = coalesce(rate, 95.50), rate_basis = 'per_kg', hsn_rate_id = gst_rate_line_on(hsn_id, DATE '2026-10-31'), gst_rate = 18 WHERE po_id = pg_temp.po('DEMO PO1');
UPDATE purchase_order_line SET hsn_rate_id = gst_rate_line_on(hsn_id, DATE '2026-10-31'), gst_rate = 18 WHERE po_id = pg_temp.po('DEMO PO2');
SELECT pg_temp.refused('O03', 'Confirm refused when a kg line has no weight (the guard asks the same checks)',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-10-31', pg_temp.uid('DEMO PO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO PO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO PO1'$q$, 'a kg line needs its weight in kg');
SELECT pg_temp.eq('O09', 'The refused confirmation used no number (gap-free)', (SELECT count(*) FROM document_number WHERE series_key = 'purchase_order'), 0::bigint);
UPDATE purchase_order_line SET weight_kg = 628.000, weight_typed = true WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 2;
SELECT pg_temp.eq('O06', 'Delivery after the requisition''s required-by date asks for a reason',
  array_to_string(po_confirm_problems(pg_temp.po('DEMO PO1')), ' | '), 'The delivery date is later than a requisition’s required-by date: give the reason (O06).');
UPDATE purchase_order SET delivery_late_reason = 'DEMO mill rolling on 11 Nov' WHERE note = 'DEMO PO1';
SELECT pg_temp.eq('O05', 'Totals within Maharashtra: 600 kg × ₹95.50 + 628 kg × ₹140 = ₹1,45,220.00; CGST and SGST ₹13,069.80 each; total ₹1,71,359.60 rounds to ₹1,71,360 (round-off ₹0.40, G13)',
  (SELECT taxable::text || '/' || cgst::text || '/' || sgst::text || '/' || igst::text || '/' || round_off::text || '/' || grand_total::text FROM po_totals(pg_temp.po('DEMO PO1'))),
  '145220.00/13069.80/13069.80/0.00/0.40/171360');
SELECT pg_temp.refused('O03', 'Confirm without saying which version was reviewed is refused (013)',
  $q$WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-10-31', pg_temp.uid('DEMO PO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'pending', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO PO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO PO1'$q$, 'which version was reviewed');
SELECT pg_temp.refused('O04', 'Above the ₹1,00,000 limit the order must wait for approval',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-10-31', pg_temp.uid('DEMO PO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO PO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO PO1'$q$, 'needs an Owner''s approval');
SELECT pg_temp.ok('O09', 'Confirmed with approval pending: number PO/26-27/0001',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-10-31', pg_temp.uid('DEMO PO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'pending', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO PO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO PO1'$q$);
SELECT pg_temp.eq('O09', 'The first order of 2026-27 is PO/26-27/0001', (SELECT number FROM purchase_order WHERE note = 'DEMO PO1'), 'PO/26-27/0001');
SELECT pg_temp.eq('R06', 'Confirmed: 600 kg counts as ordered; 400.5 kg still being ordered on the draft',
  (SELECT ordered::text || '/' || being_ordered::text || '/' || balance::text FROM requisition_line_progress((SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1))), '600.000/400.500/400.500');
SELECT pg_temp.eq('R05', 'The requisition is partly ordered', requisition_progress(pg_temp.req('DEMO R1')), 'partly_ordered');

-- ---------- O04 approval, O10 send ----------
SELECT pg_temp.refused('O04', 'An order waiting for approval cannot be sent', $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.po('DEMO PO1'), 0, 'email', now(), pg_temp.uid('DEMO PO Purchase'))$q$, 'waits for an Owner''s approval');
SELECT pg_temp.refused('O04', 'Nor marked Sent', $q$UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = pg_temp.uid('DEMO PO Purchase'), sent_via = 'hand' WHERE note = 'DEMO PO1'$q$, 'waits for an Owner''s approval');
SELECT pg_temp.refused('O04', 'Purchase cannot approve (purchase.order.approve, Owners)',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
     UPDATE purchase_order SET approval = 'approved', approved_by = pg_temp.uid('DEMO PO Purchase'), approved_at = now() WHERE note = 'DEMO PO1'$q$, 'permission to approve a purchase order');
SELECT pg_temp.act('DEMO PO Owner');
SELECT pg_temp.refused('O04', 'An Owner''s approval of a version that changed since it was opened is refused (013)',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), 'an older version')$q$, 'changed after you opened it');
SELECT pg_temp.ok('O04', 'An Owner approves exactly the version seen',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
     UPDATE purchase_order SET approval = 'approved', approved_by = pg_temp.uid('DEMO PO Owner'), approved_at = now() WHERE note = 'DEMO PO1'$q$);
SELECT pg_temp.act('DEMO PO Purchase');
SELECT pg_temp.ok('O10', 'Approved: Purchase marks it sent by email, recording who, how and when',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.po('DEMO PO1'), 0, 'email', now(), pg_temp.uid('DEMO PO Purchase'));
     UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = pg_temp.uid('DEMO PO Purchase'), sent_via = 'email' WHERE note = 'DEMO PO1'$q$);
SELECT pg_temp.refused('O10', 'A send record is never changed', $q$UPDATE purchase_order_send SET via = 'hand'$q$, 'never changed or deleted');

-- ---------- O09 receipts only by a GRN; O11 cancel; O13 revision ----------
SELECT pg_temp.refused('O09', 'Partially received cannot be set by hand', $q$UPDATE purchase_order SET status = 'partially_received' WHERE note = 'DEMO PO1'$q$, 'only by a GRN');
SELECT pg_temp.refused('O09', 'Received quantities cannot be typed', $q$UPDATE purchase_order_line SET received_qty = 10 WHERE po_id = pg_temp.po('DEMO PO1')$q$, 'only by a GRN');
SELECT pg_temp.refused('O13', 'A confirmed order''s lines change only by a revision', $q$UPDATE purchase_order_line SET rate = 90 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1$q$, 'only by a revision');
SELECT pg_temp.refused('O13', 'The vendor never changes after confirm', $q$UPDATE purchase_order SET vendor_id = pg_temp.v('DEMO PO Gujarat Mills') WHERE note = 'DEMO PO1'$q$, 'vendor cannot be changed');
SELECT pg_temp.refused('O13', 'A higher rate on an order above the limit needs the Owner''s approval again',
  $q$SELECT set_config('erp.po_revision', pg_temp.po('DEMO PO1')::text, true);
     INSERT INTO purchase_order_revision (po_id, revision, snapshot, reason, created_by) VALUES (pg_temp.po('DEMO PO1'), 0, po_snapshot(pg_temp.po('DEMO PO1')), 'DEMO mill price up', pg_temp.uid('DEMO PO Purchase'));
     UPDATE purchase_order_line SET rate = 98.00 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1;
     UPDATE purchase_order SET revision = 1, revision_reason = 'DEMO mill price up', status = 'confirmed' WHERE note = 'DEMO PO1';
     SELECT set_config('erp.po_revision', '', true)$q$, 'needs the Owner''s approval again');
SELECT pg_temp.ok('O13', 'Revision 1 with a reason keeps Rev 0 and waits for approval again',
  $q$SELECT set_config('erp.po_revision', pg_temp.po('DEMO PO1')::text, true);
     INSERT INTO purchase_order_revision (po_id, revision, snapshot, reason, created_by) VALUES (pg_temp.po('DEMO PO1'), 0, po_snapshot(pg_temp.po('DEMO PO1')), 'DEMO mill price up', pg_temp.uid('DEMO PO Purchase'));
     UPDATE purchase_order_line SET rate = 98.00 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1;
     UPDATE purchase_order SET revision = 1, revision_reason = 'DEMO mill price up', status = 'confirmed', approval = 'pending', approved_by = NULL, approved_at = NULL WHERE note = 'DEMO PO1';
     SELECT set_config('erp.po_revision', '', true)$q$);
SELECT pg_temp.eq('O13', 'Rev 0 is kept with its rate ₹95.50 and its reason', (SELECT (snapshot->'lines'->0->>'rate') || ' / ' || reason FROM purchase_order_revision WHERE po_id = pg_temp.po('DEMO PO1') AND revision = 0), '95.50 / DEMO mill price up');
SELECT pg_temp.refused('O13', 'A kept revision is never changed', $q$UPDATE purchase_order_revision SET reason = 'x'$q$, 'never changed or deleted');
SELECT pg_temp.refused('O11', 'A cancel needs a reason', $q$UPDATE purchase_order SET status = 'cancelled' WHERE note = 'DEMO PO2'$q$, 'purchase_order_reason');
SELECT pg_temp.ok('O11', 'A draft order is cancelled with a reason; its requisition quantity is free again',
  $q$UPDATE purchase_order SET status = 'cancelled', status_reason = 'DEMO price too high' WHERE note = 'DEMO PO2'$q$);
SELECT pg_temp.eq('R06', 'After the cancel nothing is being ordered', (SELECT being_ordered::text FROM requisition_line_progress((SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1))), '0.000');
SELECT pg_temp.refused('O11', 'A cancelled order never changes', $q$UPDATE purchase_order SET payment_days = 10 WHERE note = 'DEMO PO2'$q$, 'never changes');
SELECT pg_temp.refused('O11', 'An order is never deleted', $q$DELETE FROM purchase_order WHERE note = 'DEMO PO2'$q$, 'never deleted');

-- A GRN (step 3b) receives 300 kg of line 1: simulated as the GRN will do it.
SELECT pg_temp.act('DEMO PO Owner');
SELECT set_config('erp.reviewed', '', true);
SELECT require_reviewed('purchase_order', pg_temp.po('DEMO PO1'), review_version('purchase_order', pg_temp.po('DEMO PO1')));
UPDATE purchase_order SET approval = 'approved', approved_by = pg_temp.uid('DEMO PO Owner'), approved_at = now() WHERE note = 'DEMO PO1';
SELECT pg_temp.act('DEMO PO Purchase');
SELECT set_config('erp.grn_posting', 'on', true);
UPDATE purchase_order_line SET received_qty = 300 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1;
UPDATE purchase_order SET status = 'partially_received' WHERE note = 'DEMO PO1';
SELECT set_config('erp.grn_posting', '', true);
SELECT pg_temp.refused('O11', 'An order with goods received cannot be cancelled', $q$UPDATE purchase_order SET status = 'cancelled', status_reason = 'x' WHERE note = 'DEMO PO1'$q$, 'cannot be cancelled');
SELECT pg_temp.refused('O13', 'A revision cannot cut a line below what was received',
  $q$SELECT set_config('erp.po_revision', pg_temp.po('DEMO PO1')::text, true);
     UPDATE purchase_order_line SET quantity = 200 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1$q$, 'less than what has already been received');
SELECT set_config('erp.po_revision', '', true);

-- ---------- O12 short-close ----------
SELECT pg_temp.refused('O12', 'The balance goes back only when the order is short-closed', $q$UPDATE purchase_order_line SET returned_qty = 300 WHERE po_id = pg_temp.po('DEMO PO1') AND line_no = 1$q$, 'only when the order is short-closed');
SELECT pg_temp.ok('O12', 'Short-close from Partially received with a reason, the unreceived 300 kg back to the requisition',
  $q$SELECT set_config('erp.po_short_close', pg_temp.po('DEMO PO1')::text, true);
     UPDATE purchase_order_line SET returned_qty = quantity - least(received_qty, quantity) WHERE po_id = pg_temp.po('DEMO PO1') AND requisition_line_id IS NOT NULL;
     UPDATE purchase_order SET status = 'short_closed', status_reason = 'DEMO mill stopped rolling Ø50', short_close_choice = 'return' WHERE note = 'DEMO PO1';
     SELECT set_config('erp.po_short_close', '', true)$q$);
SELECT pg_temp.eq('O12', 'Short-close returns the balance to the requisition: ordered 300, received 300, balance 700.5 kg',
  (SELECT ordered::text || '/' || received::text || '/' || balance::text FROM requisition_line_progress((SELECT id FROM purchase_requisition_line WHERE requisition_id = pg_temp.req('DEMO R1') AND line_no = 1))), '300.000/300.000/700.500');
SELECT pg_temp.refused('O12', 'A short-closed order never changes', $q$UPDATE purchase_order SET note = 'x' WHERE note = 'DEMO PO1'$q$, 'never changes');

-- ---------- R06 close the requisition's balance ----------
SELECT pg_temp.act('DEMO PO Stores');
SELECT pg_temp.ok('R06', 'The requisition is closed with a reason; its balance is closed',
  $q$UPDATE purchase_requisition_line l SET closed_qty = l.quantity - (SELECT p.ordered + p.being_ordered FROM requisition_line_progress(l.id) p) WHERE requisition_id = pg_temp.req('DEMO R1');
     UPDATE purchase_requisition SET status = 'closed', status_reason = 'DEMO enough stock now', closed_by = pg_temp.uid('DEMO PO Stores'), closed_at = now() WHERE note = 'DEMO R1'$q$);
SELECT pg_temp.eq('R06', 'Nothing left to order', (SELECT sum(p.balance)::text FROM purchase_requisition_line l, requisition_line_progress(l.id) p WHERE l.requisition_id = pg_temp.req('DEMO R1')), '0.000');
SELECT pg_temp.refused('R06', 'A closed requisition never reopens', $q$UPDATE purchase_requisition SET status = 'submitted' WHERE note = 'DEMO R1'$q$, 'cannot become');

-- ---------- P13 reorder proposal (stock stub) ----------
SELECT pg_temp.eq('P13', 'EN31 Ø50 (level 30000 mm, bought in kg) with 12000 mm in stock: propose 18000 mm = 277.442 kg',
  (SELECT quantity::text || ' ' || unit || ' for ' || trim_scale(shortfall)::text || ' ' || shortfall_unit FROM reorder_proposal(pg_temp.p('EN31 Round Ø50'), 12000)), '277.442 kg for 18000 mm');
SELECT pg_temp.eq('P13', 'At or above the level: no proposal', (SELECT quantity FROM reorder_proposal(pg_temp.p('EN31 Round Ø50'), 30000)), NULL::numeric);
SELECT pg_temp.eq('P13', 'Rings (level in pieces, 10) with 4 in stock: 6 rings = 55.488 kg', (SELECT quantity::text || ' ' || unit FROM reorder_proposal(pg_temp.p('D2 Ring OD 200 × ID 100 × H 50'), 4)), '55.488 kg');
SELECT pg_temp.eq('P13', 'Plates (level in kg, 1000) with 250.5 kg in stock: 749.500 kg', (SELECT quantity::text || ' ' || unit FROM reorder_proposal(pg_temp.p('D2 Plate 20 thick'), 250.5)), '749.500 kg');
SELECT pg_temp.eq('P13', 'A deactivated product proposes nothing', (SELECT quantity FROM reorder_proposal(pg_temp.p('EN31 Round Ø80'), 0)), NULL::numeric);

-- ---------- roles ----------
SELECT pg_temp.eq('Roles', 'purchase.order.approve is held by the Owner role only', (SELECT string_agg(r.key, ',') FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'purchase.order.approve'), 'owner');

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
