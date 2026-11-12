-- Tests for db/schema/020_grn_stock.sql (Phase 3b1) — racks, GRN, stock pieces and register, opening stock.
-- Every test names the rule (Purchase.md N01–N11, Q01, Q04–Q06, Q11; RP04). Run with db/tests/run.sh.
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

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO GRN Owner'), ('DEMO GRN Owner Two'), ('DEMO GRN Stores'), ('DEMO GRN Head'), ('DEMO GRN Sales');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO GRN Owner' THEN 'owner' WHEN 'DEMO GRN Owner Two' THEN 'owner'
                                                      WHEN 'DEMO GRN Stores' THEN 'stores_dispatch' WHEN 'DEMO GRN Head' THEN 'accounts_head' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO GRN %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.g(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grn WHERE note = n $$;
CREATE FUNCTION pg_temp.r(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rack WHERE code = c $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO GRN Owner'), now());
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id) SELECT g.id, 'RING', 200, 100, 50, h.id FROM grade g, hsn_code h;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO GRN Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 45);

-- ---------- Q11: racks ----------
SELECT pg_temp.act('DEMO GRN Sales');
SELECT pg_temp.refused('Q11', 'Sales cannot add a rack (stock.rack.manage)',
  $q$INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse A')$q$, 'keep the rack list');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.ok('Q11', 'Stores adds two racks and a QC bay',
  $q$INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack 1', 'DEMO Warehouse A'), (1, 'W-A/R01/C2', 'DEMO Rack 2', 'DEMO Warehouse A'), (1, 'W-B/QC', 'DEMO QC bay', 'DEMO Warehouse B')$q$);
SELECT pg_temp.refused('Q11', 'The same rack code twice is refused', $q$INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO again', 'DEMO')$q$, 'rack_code_uq');
SELECT pg_temp.refused('Q11', 'A rack code in small letters or with spaces is refused', $q$INSERT INTO rack (company_id, code, name, area) VALUES (1, 'w a', 'DEMO', 'DEMO')$q$, 'rack_code_format');
SELECT pg_temp.refused('Q11', 'A rack is never deleted', $q$DELETE FROM rack WHERE code = 'W-A/R01/C2'$q$, 'never deleted');
SELECT pg_temp.refused('Q11', 'A rack is deactivated only with a reason', $q$UPDATE rack SET is_active = false WHERE code = 'W-A/R01/C2'$q$, 'rack_reason');
SELECT pg_temp.refused('Q11', 'A rack''s code never changes', $q$UPDATE rack SET code = 'W-A/R09' WHERE code = 'W-A/R01/C2'$q$, 'code');

-- ---------- N01, N03: a GRN without an order, approved by an Owner ----------
SELECT pg_temp.act('DEMO GRN Sales');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('N01', 'A GRN starts as a draft without a number',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, status, created_by) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-12', 'posted', pg_temp.uid('DEMO GRN Stores'))$q$, 'starts as a draft');
SELECT pg_temp.refused('N03', 'Receiving without an order needs a reason',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, created_by) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-12', true, pg_temp.uid('DEMO GRN Stores'))$q$, 'grn_no_po_reason_given');
SELECT pg_temp.ok('N01', 'Stores records a draft GRN without an order: one line of three bars (5500, 5500, 5300 mm), 250 kg actual',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
       VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-12', true, 'DEMO urgent', 'DEMO G1', pg_temp.uid('DEMO GRN Stores'));
     INSERT INTO grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg)
       VALUES (pg_temp.g('DEMO G1'), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 250.000, 251.000);
     INSERT INTO grn_piece (grn_line_id, seq, pieces, length_mm, length_measured, rack_id)
       SELECT l.id, x.seq, 1, x.len, x.measured, pg_temp.r('W-A/R01/C1') FROM grn_line l, (VALUES (1, 5500, false), (2, 5500, false), (3, 5300, true)) AS x(seq, len, measured) WHERE l.grn_id = pg_temp.g('DEMO G1')$q$);
SELECT pg_temp.eq('Q04', 'The actual weight is split over the bars by length; the parts add up to exactly 250.000 kg',
  (SELECT string_agg(weight_kg::text, ' ' ORDER BY piece_id) || ' = ' || sum(weight_kg) FROM grn_piece_weights((SELECT id FROM grn_line WHERE grn_id = pg_temp.g('DEMO G1')))), '84.356 84.356 81.288 = 250.000');
SELECT pg_temp.eq('N03', 'Posting waits for the Owner''s approval to receive without an order',
  grn_problems(pg_temp.g('DEMO G1')), ARRAY['Receiving without a purchase order needs an Owner''s approval first (N03).']);
SELECT pg_temp.refused('N03', 'Stores cannot approve receiving without an order (purchase.order.approve)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO GRN Stores'), no_po_approved_at = now() WHERE note = 'DEMO G1'$q$, 'approve receiving without a purchase order');
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.refused('N03', 'The Owner''s approval must say which version he reviewed',
  $q$UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO GRN Owner'), no_po_approved_at = now() WHERE note = 'DEMO G1'$q$, 'which version was reviewed');
SELECT pg_temp.ok('N03', 'The Owner approves the version he reviewed',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO GRN Owner'), no_po_approved_at = now() WHERE note = 'DEMO G1'$q$);

-- ---------- N01, O09, Q01: posting writes the pieces and the register ----------
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('N01', 'A GRN is posted only by the posting step itself (never by setting its status)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     WITH n AS (SELECT * FROM next_document_number('grn', 'grn', DATE '2026-11-12', pg_temp.uid('DEMO GRN Stores')))
     UPDATE grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO GRN Stores'), posted_at = now() FROM n WHERE note = 'DEMO G1'$q$, '');
SELECT pg_temp.refused('Q01', 'A stock piece never appears without its posting',
  $q$INSERT INTO stock_piece (company_id, product_id, piece_no, number, pieces, weight_kg, source, grn_line_id, received_on)
     SELECT 1, product_id, 1, 'X/0001', 1, 1, 'grn', id, DATE '2026-11-12' FROM grn_line WHERE grn_id = pg_temp.g('DEMO G1')$q$, 'only from a posted GRN');
SELECT pg_temp.ok('N01', 'Posting: GRN/26-27/0001, its pieces and their movements, in one go',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     SELECT set_config('erp.grn_post', pg_temp.g('DEMO G1')::text, true);
     WITH n AS (SELECT * FROM next_document_number('grn', 'grn', DATE '2026-11-12', pg_temp.uid('DEMO GRN Stores')))
     UPDATE grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO GRN Stores'), posted_at = now(),
                    submitted_by = pg_temp.uid('DEMO GRN Stores'), submitted_at = now() FROM n WHERE note = 'DEMO G1';
     SELECT grn_write_stock(pg_temp.g('DEMO G1'), pg_temp.uid('DEMO GRN Stores'), DATE '2026-11-12');
     SELECT set_config('erp.grn_post', '', true)$q$);
SELECT pg_temp.eq('N01', 'The GRN has the number GRN/26-27/0001', (SELECT number FROM grn WHERE note = 'DEMO G1'), 'GRN/26-27/0001');
SELECT pg_temp.eq('Q01', 'Each bar has its own number: product code + running number',
  (SELECT string_agg(split_part(number, '/', 2), ',' ORDER BY piece_no) FROM stock_piece WHERE source = 'grn'), '0001,0002,0003');
SELECT pg_temp.eq('Q06', 'Lengths left at the mill length are Nominal; the one entered is Measured',
  (SELECT string_agg(length_status, ',' ORDER BY piece_no) FROM stock_piece WHERE source = 'grn'), 'nominal,nominal,measured');
SELECT pg_temp.eq('N09', 'Stock value at the rate on its basis: 250 kg × ₹95.50', (SELECT sum(value) FROM stock_piece WHERE source = 'grn'), 23875.00::numeric);
SELECT pg_temp.eq('RP04', 'The balance is the sum of the movements: 3 pieces, 250.000 kg in Main stock',
  (SELECT sum(pieces) || ' pcs ' || sum(weight_kg) || ' kg ' || string_agg(DISTINCT location, ',') FROM stock_balance), '3 pcs 250.000 kg main');
SELECT pg_temp.refused('N08', 'A posted GRN never changes', $q$UPDATE grn SET note = 'DEMO changed' WHERE note = 'DEMO G1'$q$, 'never changes');
SELECT pg_temp.refused('N08', 'A posted GRN''s line never changes', $q$UPDATE grn_line SET actual_weight_kg = 1 WHERE grn_id = pg_temp.g('DEMO G1')$q$, '');
SELECT pg_temp.refused('N08', 'A posted GRN is never deleted', $q$DELETE FROM grn WHERE note = 'DEMO G1'$q$, 'never deleted');
SELECT pg_temp.refused('RP04', 'A stock movement is never changed', $q$UPDATE stock_movement SET weight_kg = 1$q$, 'permanent');
SELECT pg_temp.refused('RP04', 'A stock movement is never deleted', $q$DELETE FROM stock_movement$q$, 'permanent');
SELECT pg_temp.refused('RP04', 'A movement is written only by the document that causes it',
  $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, grn_id) SELECT id, 'receipt', DATE '2026-11-12', 1, 1, 'main', pg_temp.r('W-A/R01/C1'), pg_temp.g('DEMO G1') FROM stock_piece LIMIT 1$q$, 'only by the document');
SELECT pg_temp.refused('Q01', 'A stock piece''s record never changes', $q$UPDATE stock_piece SET weight_kg = 1$q$, 'never changes');
SELECT pg_temp.refused('Q11', 'A rack holding stock can still be deactivated only with a reason — and is then refused for new pieces',
  $q$UPDATE rack SET is_active = false WHERE code = 'W-A/R01/C1'$q$, 'rack_reason');

-- ---------- N02: the same challan once per financial year ----------
SELECT pg_temp.refused('N02', 'The same vendor + challan (spaces and capitals ignored) is refused in the same financial year',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by, note) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'demo ch1', DATE '2026-11-10', pg_temp.uid('DEMO GRN Stores'), 'DEMO G2')$q$, 'grn_challan_fy_uq');
SELECT pg_temp.ok('N02', 'The same challan dated in an earlier financial year is allowed (the screen warns)',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by, note) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-03-20', pg_temp.uid('DEMO GRN Stores'), 'DEMO G2')$q$);
SELECT pg_temp.refused('N01', 'A challan dated after the GRN is refused',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 9', DATE '2026-11-13', pg_temp.uid('DEMO GRN Stores'))$q$, 'grn_challan_not_after');

-- ---------- Q05: a weight outside the tolerance ----------
SELECT pg_temp.ok('Q05', 'A GRN of one ring bundle: vendor 90 kg, weighed 95 kg (5.6% off, tolerance 2%)',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, created_by, note) VALUES (1, DATE '2026-11-12', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 3', DATE '2026-11-12', true, 'DEMO sample', pg_temp.uid('DEMO GRN Stores'), 'DEMO G3');
     INSERT INTO grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, bundle, actual_weight_kg, vendor_weight_kg)
       VALUES (pg_temp.g('DEMO G3'), 1, pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50'), 'pcs', 'per_piece', 1500, 'qc_hold', 'length', true, 95, 90);
     INSERT INTO grn_piece (grn_line_id, seq, pieces, rack_id) SELECT id, 1, 10, pg_temp.r('W-B/QC') FROM grn_line WHERE grn_id = pg_temp.g('DEMO G3');
     UPDATE grn SET status = 'waiting', submitted_by = pg_temp.uid('DEMO GRN Stores'), submitted_at = now(), weight_approval = 'pending' WHERE note = 'DEMO G3'$q$);
SELECT pg_temp.eq('Q05', 'The database sees the weight as outside the tolerance', (SELECT weight FROM grn_needs(pg_temp.g('DEMO G3'))), true);
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.refused('Q05', 'The weight is not approved without the weighbridge photo',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G3'), review_version('grn', pg_temp.g('DEMO G3')));
     UPDATE grn SET weight_approval = 'approved', weight_approved_by = pg_temp.uid('DEMO GRN Owner'), weight_approved_at = now() WHERE note = 'DEMO G3'$q$, 'weighbridge');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('Q05', 'A photo that is not really a PDF, JPG or PNG is refused (checked by its content)',
  $q$INSERT INTO grn_document (grn_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.g('DEMO G3'), 'wb.png', 'image/png', 'DEMO text'::bytea, pg_temp.uid('DEMO GRN Stores'))$q$, 'grn_document_content');
SELECT pg_temp.ok('Q05', 'Stores attaches the weighbridge photo',
  $q$INSERT INTO grn_document (grn_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.g('DEMO G3'), 'wb.png', 'image/png', '\x89504e470d0a1a0a00'::bytea, pg_temp.uid('DEMO GRN Stores'))$q$);
SELECT pg_temp.refused('Q05', 'A weighbridge photo is never deleted', $q$DELETE FROM grn_document$q$, 'never deleted');
SELECT pg_temp.refused('Q05', 'Stores (no purchase.weight.approve) cannot approve the weight',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G3'), review_version('grn', pg_temp.g('DEMO G3')));
     UPDATE grn SET weight_approval = 'approved', weight_approved_by = pg_temp.uid('DEMO GRN Stores'), weight_approved_at = now() WHERE note = 'DEMO G3'$q$, 'weight');
SELECT pg_temp.act('DEMO GRN Head');
SELECT pg_temp.ok('Q05', 'The Accounts head — a different person, with the permission and the photo — approves the weight',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G3'), review_version('grn', pg_temp.g('DEMO G3')));
     UPDATE grn SET weight_approval = 'approved', weight_approved_by = pg_temp.uid('DEMO GRN Head'), weight_approved_at = now() WHERE note = 'DEMO G3'$q$);

-- ---------- N11: opening stock ----------
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('N11', 'Stores does not enter opening stock (stock.adjust.enter)',
  $q$INSERT INTO opening_stock_batch (company_id, created_by, note) VALUES (1, pg_temp.uid('DEMO GRN Stores'), 'DEMO OB0')$q$, 'opening stock');
SELECT pg_temp.act('DEMO GRN Head');
SELECT pg_temp.ok('N11', 'The Accounts head enters a batch of two rows',
  $q$INSERT INTO opening_stock_batch (company_id, created_by, note) VALUES (1, pg_temp.uid('DEMO GRN Head'), 'DEMO OB1');
     INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, rate, rack_id, heat_no)
       SELECT id, 1, pg_temp.p('EN31 Round Ø50'), 1, 2500, 38.530, 92.50, pg_temp.r('W-A/R01/C2'), 'DEMO-H1' FROM opening_stock_batch WHERE note = 'DEMO OB1';
     INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, weight_kg, rate, rack_id)
       SELECT id, 2, pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50'), 4, 37, 92.50, pg_temp.r('W-A/R01/C2') FROM opening_stock_batch WHERE note = 'DEMO OB1'$q$);
SELECT pg_temp.refused('N11', 'A rate of 0 is refused', $q$UPDATE opening_stock_line SET rate = 0 WHERE line_no = 1$q$, 'opening_stock_line_rate_check');
SELECT pg_temp.refused('N11', 'A ring has a fixed size: no length', $q$UPDATE opening_stock_line SET length_mm = 100 WHERE line_no = 2$q$, 'fixed size');
SELECT pg_temp.refused('N11', 'A bar needs its length', $q$UPDATE opening_stock_line SET length_mm = NULL WHERE line_no = 1$q$, 'length');
SELECT pg_temp.refused('N11', 'The Accounts head cannot approve opening stock (stock.opening.approve: Owners)',
  $q$SELECT require_reviewed('opening_stock', id, review_version('opening_stock', id)) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_approve', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.uid('DEMO GRN Head'), approved_at = now() WHERE note = 'DEMO OB1'$q$, 'opening');
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.refused('N11', 'The Owner''s approval must say which version he reviewed',
  $q$SELECT set_config('erp.opening_approve', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.uid('DEMO GRN Owner'), approved_at = now() WHERE note = 'DEMO OB1'$q$, 'which version was reviewed');
SELECT pg_temp.ok('N11', 'The Owner approves the batch he reviewed: each row becomes a numbered stock piece',
  $q$SELECT require_reviewed('opening_stock', id, review_version('opening_stock', id)) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_approve', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.uid('DEMO GRN Owner'), approved_at = now() WHERE note = 'DEMO OB1';
     SELECT opening_write_stock(id, pg_temp.uid('DEMO GRN Owner'), DATE '2026-11-12') FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_approve', '', true)$q$);
SELECT pg_temp.eq('N11', 'Two opening pieces, numbered after the received bars (0004) and the first ring (0001)',
  (SELECT string_agg(split_part(number, '/', 2) || ':' || coalesce(length_status, 'fixed size'), ',' ORDER BY id) FROM stock_piece WHERE source = 'opening'), '0004:measured,0001:fixed size');
SELECT pg_temp.eq('N11', 'Opening stock is valued at its rate per kg: 38.530 × 92.50 and 37 × 92.50',
  (SELECT string_agg(value::text, ',' ORDER BY id) FROM stock_piece WHERE source = 'opening'), '3564.03,3422.50');
SELECT pg_temp.refused('N11', 'An approved batch never changes', $q$UPDATE opening_stock_line SET heat_no = 'DEMO' WHERE line_no = 2$q$, 'draft');
SELECT pg_temp.eq('RP04', 'Balances still equal the movements: 3 + 2 rows', (SELECT count(*) FROM stock_balance), 5::bigint);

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
