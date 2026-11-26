-- Tests for db/schema/022_purchase_bill.sql (Phase 3c) — purchase bill, charges, freight and landed cost, approvals,
-- corrections after posting, debit notes. Rules B01–B14, F01–F05, A01–A04, D01–D04.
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
INSERT INTO app_user (full_name) VALUES ('DEMO PB Owner'), ('DEMO PB Stores'), ('DEMO PB Maker'), ('DEMO PB Approver'), ('DEMO PB Sales');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO PB Owner' THEN 'owner' WHEN 'DEMO PB Stores' THEN 'stores_dispatch'
                                                      WHEN 'DEMO PB Maker' THEN 'purchase' WHEN 'DEMO PB Approver' THEN 'accounts_head' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO PB %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.g(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grn WHERE note = n $$;
CREATE FUNCTION pg_temp.gl(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grn_line WHERE grn_id = pg_temp.g(n) AND line_no = 1 $$;
CREATE FUNCTION pg_temp.r(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rack WHERE code = c $$;
CREATE FUNCTION pg_temp.pc(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.stock_piece WHERE number = n $$;
CREATE FUNCTION pg_temp.b(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_bill WHERE remarks = n $$;
CREATE FUNCTION pg_temp.dn(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_debit_note WHERE reason = n $$;
CREATE FUNCTION pg_temp.tb(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.transporter_bill WHERE bill_no = n AND status = 'posted' $$;
CREATE FUNCTION pg_temp.qc(n text, action text, reason text, who text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('stock_piece', pg_temp.pc(n), erp.review_version('stock_piece', pg_temp.pc(n)));
  PERFORM erp.qc_apply(pg_temp.pc(n), action, reason, pg_temp.uid(who), DATE '2026-11-17');
END $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO PB Owner'), now()),
  ('996511', 'SAC', 'DEMO Road transport of goods', 'verified', pg_temp.uid('DEMO PB Owner'), now()),
  ('996334', 'SAC', 'DEMO Catering', 'verified', pg_temp.uid('DEMO PB Owner'), now()),
  ('998719', 'SAC', 'DEMO Repair and maintenance', 'verified', pg_temp.uid('DEMO PB Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO PB Owner'), now() FROM hsn_code;
INSERT INTO charge (code, name, sac_id, applies_to, add_to_landed_cost, itc_blocked, confirmed_by, confirmed_at, ca_note, ca_date)
SELECT x.c, x.n, h.id, 'purchase', x.l, x.b, pg_temp.uid('DEMO PB Owner'), now(), 'DEMO CA', current_date
  FROM (VALUES ('FRT', 'DEMO Freight inward', '996511', true, false), ('FOOD', 'DEMO Food for the unloading crew', '996334', false, true),
               ('LOAD', 'DEMO Loading and unloading', '996511', false, false)) x(c, n, s, l, b)
  JOIN hsn_code h ON h.code = x.s;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level) SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h WHERE h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO PB Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 45),
       ('DEMO PB Delhi Steels', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('07AAECP5678F1Z'), 'AAECP5678F', '07', 30),
       ('DEMO PB Roadways', ARRAY[list_entry_id('vendor_type', 'Transporter')], pg_temp.gstin('27AAFCR9012G1Z'), 'AAFCR9012G', '27', 7);
INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective, status, finalized_by, finalized_at)
VALUES (pg_temp.v('DEMO PB Roadways'), 'Pune', 'Mumbai', 'per_kg', 2.00, daterange(DATE '2026-04-01', DATE '2027-04-01'), 'finalized', pg_temp.uid('DEMO PB Owner'), now());
SELECT pg_temp.act('DEMO PB Stores');
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack 1', 'DEMO Warehouse A');

CREATE FUNCTION pg_temp.mkgrn(p_note text, vendor text, ch text, bars int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE lid bigint; n text;
BEGIN
  INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
  VALUES (1, DATE '2026-11-17', pg_temp.v(vendor), ch, DATE '2026-11-17', true, 'DEMO urgent', p_note, pg_temp.uid('DEMO PB Stores'));
  INSERT INTO erp.grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg, heat_no)
  VALUES (pg_temp.g(p_note), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 84.774 * bars, 84.774 * bars, 'H 4471');
  SELECT id INTO lid FROM erp.grn_line WHERE grn_id = pg_temp.g(p_note);
  FOR i IN 1..bars LOOP
    n := erp.issue_bar_number(DATE '2026-11-17', pg_temp.uid('DEMO PB Stores'), pg_temp.g(p_note), NULL);
    INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id, heat_no) VALUES (lid, i, n, 1, 5500, pg_temp.r('W-A/R01/C1'), 'H 4471');
  END LOOP;
END $$;
CREATE FUNCTION pg_temp.postgrn(g text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('grn', pg_temp.g(g), erp.review_version('grn', pg_temp.g(g)));
  PERFORM set_config('erp.grn_post', pg_temp.g(g)::text, true);
  UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO PB Stores'), posted_at = now(),
                 submitted_by = pg_temp.uid('DEMO PB Stores'), submitted_at = now()
    FROM erp.next_document_number('grn', 'grn', DATE '2026-11-17', pg_temp.uid('DEMO PB Stores')) n WHERE erp.grn.note = g;
  PERFORM erp.grn_write_stock(pg_temp.g(g), pg_temp.uid('DEMO PB Stores'), DATE '2026-11-17');
  PERFORM set_config('erp.grn_post', '', true);
END $$;
-- Five GRNs received without an order: Q1 (4 bars), Q2, Q3 (2 bars each) from Mumbai; D1, D2 (2 bars) from Delhi.
SELECT pg_temp.mkgrn('DEMO Q1', 'DEMO PB Mumbai Alloys', 'PB-CH-1', 4), pg_temp.mkgrn('DEMO Q2', 'DEMO PB Mumbai Alloys', 'PB-CH-2', 2),
       pg_temp.mkgrn('DEMO Q3', 'DEMO PB Mumbai Alloys', 'PB-CH-3', 2), pg_temp.mkgrn('DEMO D1', 'DEMO PB Delhi Steels', 'PB-CH-4', 2),
       pg_temp.mkgrn('DEMO D2', 'DEMO PB Delhi Steels', 'PB-CH-5', 2);
SELECT pg_temp.act('DEMO PB Owner');
SELECT require_reviewed('grn', id, review_version('grn', id)) FROM grn WHERE note LIKE 'DEMO %';
UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO PB Owner'), no_po_approved_at = now(), no_po_approved_version = grn_content_version(id) WHERE note LIKE 'DEMO %';
SELECT pg_temp.act('DEMO PB Stores');
SELECT pg_temp.ok('N01', 'Setup: five GRNs posted, all bars in Main stock',
  $q$SELECT pg_temp.postgrn('DEMO Q1'), pg_temp.postgrn('DEMO Q2'), pg_temp.postgrn('DEMO Q3'), pg_temp.postgrn('DEMO D1'), pg_temp.postgrn('DEMO D2')$q$);

-- A draft bill for one GRN as the screen builds it: header, the GRN, its line.
CREATE FUNCTION pg_temp.bill(remark text, vendor text, inv text, g text, wt numeric, supply char(2) DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE bid bigint; gl erp.grn_line;
BEGIN
  INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
  SELECT 1, 'material', v.id, inv, DATE '2026-11-17', current_date, DATE '2026-12-31', coalesce(supply, v.state_code), remark, pg_temp.uid('DEMO PB Maker')
    FROM erp.vendor v WHERE v.id = pg_temp.v(vendor) RETURNING id INTO bid;
  PERFORM pg_temp.addgrn(remark, g, wt);
END $$;
CREATE FUNCTION pg_temp.addgrn(remark text, g text, wt numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE gl erp.grn_line;
BEGIN
  INSERT INTO erp.purchase_bill_grn (bill_id, grn_id) VALUES (pg_temp.b(remark), pg_temp.g(g));
  SELECT * INTO gl FROM erp.grn_line WHERE id = pg_temp.gl(g);
  INSERT INTO erp.purchase_bill_line (bill_id, line_no, grn_line_id, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate)
  SELECT pg_temp.b(remark), (SELECT coalesce(max(line_no), 0) + 1 FROM erp.purchase_bill_line WHERE bill_id = pg_temp.b(remark)),
         gl.id, 'DEMO EN31 Round Ø50', p.hsn_id, 'kg', coalesce(wt, 1), wt, 'per_kg', 95.50 FROM erp.product p WHERE p.id = gl.product_id;
END $$;
CREATE FUNCTION pg_temp.submit(remark text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.purchase_bill SET status = 'submitted', submitted_by = erp.actor_id(), submitted_at = now() WHERE remarks = remark
$$;

-- ---------- B01: material bills need a GRN; expense bills are separate ----------
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('B01', 'A material bill is made from a GRN of the same vendor', $q$SELECT pg_temp.bill('PB1', 'DEMO PB Mumbai Alloys', 'INV-001', 'DEMO Q1', 339.096)$q$);
SELECT pg_temp.refused('B01', 'A material bill without a GRN line is refused at submitting',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'material', pg_temp.v('DEMO PB Mumbai Alloys'), 'INV-NOGRN', DATE '2026-11-17', current_date, DATE '2026-12-31', '27', 'PB-NOGRN', pg_temp.uid('DEMO PB Maker'));
     INSERT INTO purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate) SELECT pg_temp.b('PB-NOGRN'), 1, 'DEMO repair', id, 'nos', 1, 'per_service', 1000 FROM hsn_code WHERE code = '998719';
     SELECT pg_temp.submit('PB-NOGRN')$q$, 'needs a GRN for every line');
SELECT pg_temp.ok('B01', 'An expense bill (a repair) is entered without a GRN, and goes through',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'REP-1', DATE '2026-11-17', current_date, DATE '2026-12-31', '27', 'PB-EXP', pg_temp.uid('DEMO PB Maker'));
     INSERT INTO purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate) SELECT pg_temp.b('PB-EXP'), 1, 'DEMO machine repair', id, 'nos', 1, 'per_service', 10000 FROM hsn_code WHERE code = '998719';
     SELECT pg_temp.submit('PB-EXP')$q$);
SELECT pg_temp.refused('B01', 'An expense bill takes no GRN',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'REP-2', DATE '2026-11-17', current_date, DATE '2026-12-31', '27', 'PB-EXP2', pg_temp.uid('DEMO PB Maker'));
     INSERT INTO purchase_bill_grn (bill_id, grn_id) VALUES (pg_temp.b('PB-EXP2'), pg_temp.g('DEMO Q2'))$q$, 'takes no GRN');

-- ---------- B02: whole GRNs, one bill at a time ----------
SELECT pg_temp.refused('B02', 'A GRN held by a draft bill cannot go on another bill (the message names the holder)',
  $q$SELECT pg_temp.bill('PB-DUP', 'DEMO PB Mumbai Alloys', 'INV-DUP', 'DEMO Q1', 339.096)$q$, 'is already on a draft bill (INV-001)');
SELECT pg_temp.refused('B02', 'A GRN of another vendor cannot go on the bill',
  $q$INSERT INTO purchase_bill_grn (bill_id, grn_id) VALUES (pg_temp.b('PB1'), pg_temp.g('DEMO D1'))$q$, 'not a posted GRN of this vendor');
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.refused('B02', 'Someone who is not an Owner cannot release the GRN held by another person''s draft',
  $q$UPDATE purchase_bill_grn SET active = false, released_by = pg_temp.uid('DEMO PB Approver'), released_at = now() WHERE bill_id = pg_temp.b('PB1')$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO PB Owner');
SELECT pg_temp.ok('B02', 'The Owner releases the GRN held by the draft', $q$UPDATE purchase_bill_grn SET active = false, released_by = pg_temp.uid('DEMO PB Owner'), released_at = now(), note = 'DEMO released' WHERE bill_id = pg_temp.b('PB1')$q$);
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('B12', 'The first draft is cancelled with a reason; the GRN is free for another bill',
  $q$SELECT pg_temp.bill('PB2', 'DEMO PB Mumbai Alloys', 'INV-002', 'DEMO Q1', 339.100);
     UPDATE purchase_bill SET status = 'cancelled', status_reason = 'DEMO released by the Owner, made again' WHERE remarks = 'PB1'$q$);
SELECT pg_temp.ok('B02', 'Changing the vendor of a draft clears the earlier vendor''s GRNs and lines',
  $q$SELECT pg_temp.bill('PB-VEN', 'DEMO PB Mumbai Alloys', 'INV-VEN', 'DEMO Q3', 169.548);
     UPDATE purchase_bill SET vendor_id = pg_temp.v('DEMO PB Delhi Steels'), supply_state = '07' WHERE remarks = 'PB-VEN'$q$);
SELECT pg_temp.eq('B02', 'No line and no held GRN is left on it',
  (SELECT count(*) FROM purchase_bill_line WHERE bill_id = pg_temp.b('PB-VEN')) + (SELECT count(*) FROM purchase_bill_grn WHERE bill_id = pg_temp.b('PB-VEN') AND active), 0::bigint);

-- ---------- B12: a draft is cancelled with a reason, never erased ----------
SELECT pg_temp.refused('B12', 'Cancelling a draft needs a reason', $q$UPDATE purchase_bill SET status = 'cancelled' WHERE remarks = 'PB-VEN'$q$, 'purchase_bill_cancel_reason');
SELECT pg_temp.ok('B12', 'A draft is cancelled with a reason', $q$UPDATE purchase_bill SET status = 'cancelled', status_reason = 'DEMO wrong vendor' WHERE remarks = 'PB-VEN'$q$);
SELECT pg_temp.refused('B12', 'A bill is never deleted', $q$DELETE FROM purchase_bill WHERE remarks = 'PB-VEN'$q$, 'never deleted');
SELECT pg_temp.refused('B12', 'A cancelled bill never changes', $q$UPDATE purchase_bill SET lr_no = 'X' WHERE remarks = 'PB-VEN'$q$, 'never changes');

-- ---------- B08: the same vendor invoice number, once in a financial year ----------
SELECT pg_temp.refused('B08', 'The same vendor invoice number again (spaces and capitals ignored) is refused, drafts included',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'inv-002', DATE '2026-11-17', current_date, DATE '2026-12-31', '27', 'PB-DUP2', pg_temp.uid('DEMO PB Maker'))$q$, 'purchase_bill_invoice_uq');
SELECT pg_temp.ok('B08', 'A cancelled bill frees its invoice number',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'INV-001', DATE '2026-11-17', current_date, DATE '2026-12-31', '27', 'PB-INV1', pg_temp.uid('DEMO PB Maker'))$q$);
SELECT pg_temp.ok('B08', 'The same number from another vendor is fine',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Delhi Steels'), 'INV-002', DATE '2026-11-17', current_date, DATE '2026-12-31', '07', 'PB-INV2', pg_temp.uid('DEMO PB Maker'))$q$);

-- ---------- B09, B10: dates ----------
SELECT pg_temp.refused('B09', 'An invoice date after the voucher date is refused',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'LATE-1', current_date + 1, current_date, current_date + 30, '27', 'PB-FUT', pg_temp.uid('DEMO PB Maker'))$q$, 'purchase_bill_invoice_not_after_voucher');
SELECT pg_temp.refused('B10', 'A due date is compulsory',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'DUE-1', DATE '2026-11-17', current_date, NULL, '27', 'PB-DUE', pg_temp.uid('DEMO PB Maker'))$q$, 'due_date');
SELECT pg_temp.refused('B10', 'A due date before the invoice date is refused',
  $q$INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
     VALUES (1, 'expense', pg_temp.v('DEMO PB Mumbai Alloys'), 'DUE-2', DATE '2026-11-17', current_date, DATE '2026-11-01', '27', 'PB-DUE2', pg_temp.uid('DEMO PB Maker'))$q$, 'purchase_bill_due_after_invoice');

-- ---------- B04: the vendor's billed kg ----------
SELECT pg_temp.refused('B04', 'A kg-priced line cannot be submitted without the vendor''s billed kg',
  $q$UPDATE purchase_bill_line SET weight_kg = NULL WHERE bill_id = pg_temp.b('PB2');
     SELECT pg_temp.submit('PB2')$q$, 'enter the vendor''s billed kg');
SELECT pg_temp.refused('B04', 'Using our kg instead needs a reason', $q$UPDATE purchase_bill_line SET weight_source = 'ours' WHERE bill_id = pg_temp.b('PB2')$q$, 'purchase_bill_line_weight_ours');
SELECT pg_temp.eq('B04', 'The amount is the vendor''s kg × rate: 339.100 × 95.50 = 32,384.05', (SELECT amount FROM purchase_bill_line_calc WHERE bill_id = pg_temp.b('PB2')), 32384.05::numeric);

-- ---------- B05: rate against the order ----------
SELECT pg_temp.refused('B05', 'The rate basis follows the order',
  $q$INSERT INTO purchase_bill_line (bill_id, line_no, grn_line_id, description, hsn_id, unit, quantity, rate_basis, rate) SELECT pg_temp.b('PB2'), 2, pg_temp.gl('DEMO Q1'), 'x', hsn_id, 'kg', 1, 'per_piece', 1 FROM product WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'rate basis follows the order');
SELECT pg_temp.eq('B05', 'The order rate is copied beside the bill rate', (SELECT order_rate FROM purchase_bill_line WHERE bill_id = pg_temp.b('PB2')), 95.50::numeric);
SELECT pg_temp.ok('B05', 'A higher bill rate is typed', $q$UPDATE purchase_bill_line SET rate = 98.00 WHERE bill_id = pg_temp.b('PB2')$q$);
UPDATE purchase_bill_line SET rate_approved_by = pg_temp.uid('DEMO PB Maker') WHERE bill_id = pg_temp.b('PB2');
SELECT pg_temp.eq('B05', 'An attempt to set the approver on a line is ignored', (SELECT rate_approved_by FROM purchase_bill_line WHERE bill_id = pg_temp.b('PB2')), NULL::bigint);
SELECT pg_temp.ok('B05', 'The bill with a higher rate is submitted', $q$SELECT pg_temp.submit('PB2')$q$);

-- ---------- A01, A02: Draft → Submitted → Posted, two people ----------
SELECT pg_temp.refused('A02', 'A submitted bill is not edited: it is returned for correction first', $q$UPDATE purchase_bill SET lr_no = 'LR1' WHERE remarks = 'PB2'$q$, 'return it for correction first');
SELECT pg_temp.refused('A02', 'A submitted bill''s lines do not change', $q$UPDATE purchase_bill_line SET rate = 95.50 WHERE bill_id = pg_temp.b('PB2')$q$, 'do not change');
SELECT pg_temp.refused('A01', 'The person who entered the bill cannot approve it', $q$SELECT bill_post(pg_temp.b('PB2'), true)$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO PB Sales');
SELECT pg_temp.refused('A01', 'Sales cannot approve a bill (purchase.bill.approve)', $q$SELECT bill_post(pg_temp.b('PB2'), true)$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.refused('B05', 'A bill above the order rate cannot be posted until the approver accepts the higher rate', $q$SELECT bill_post(pg_temp.b('PB2'), false)$q$, 'accept the higher rate');
SELECT pg_temp.refused('A02', 'Returning a bill needs a note', $q$UPDATE purchase_bill SET status = 'draft' WHERE remarks = 'PB2'$q$, 'Say what has to be corrected');
SELECT pg_temp.ok('A02', 'The approver returns it for correction, with a note', $q$UPDATE purchase_bill SET status = 'draft', return_note = 'DEMO rate is wrong' WHERE remarks = 'PB2'$q$);
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('A02', 'The maker corrects the rate and submits again', $q$UPDATE purchase_bill_line SET rate = 95.50 WHERE bill_id = pg_temp.b('PB2'); SELECT pg_temp.submit('PB2')$q$);

-- ---------- B07: round-off ----------
SELECT pg_temp.eq('B07', 'CGST + SGST 9% each on 32,384.05 = 2,914.56 + 2,914.56; round-off −₹0.17 down to ₹38,213',
  (SELECT (cgst, sgst, igst, round_off, grand_total)::text FROM bill_totals(pg_temp.b('PB2'))), '(2914.56,2914.56,0.00,-0.17,38213)'::text);

-- ---------- A03: posting ----------
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.ok('A03', 'The approver posts the bill: PV/26-27/0001', $q$SELECT bill_post(pg_temp.b('PB2'), false)$q$);
SELECT pg_temp.eq('A03', 'It has its number and is posted', (SELECT number || ' ' || status FROM purchase_bill WHERE remarks = 'PB2'), 'PV/26-27/0001 posted');
SELECT pg_temp.refused('A03', 'A posted bill is never cancelled or reopened', $q$UPDATE purchase_bill SET status = 'draft', return_note = 'x' WHERE remarks = 'PB2'$q$, 'never cancelled or reopened');
SELECT pg_temp.refused('A03', 'A posted bill''s amount cannot be touched', $q$UPDATE purchase_bill_line SET rate = 1 WHERE bill_id = pg_temp.b('PB2')$q$, 'do not change');
SELECT pg_temp.refused('A03', 'A posted bill''s due date cannot be touched', $q$UPDATE purchase_bill SET due_date = DATE '2027-01-01' WHERE remarks = 'PB2'$q$, 'changes only in its transporter');

-- ---------- B13: only posted bills count in payables ----------
SELECT pg_temp.eq('B13', 'Payables show the posted bill with its balance, and not the drafts',
  (SELECT string_agg(number || ' ' || balance, ',') FROM payable_bill WHERE vendor_id = pg_temp.v('DEMO PB Mumbai Alloys')), 'PV/26-27/0001 38213.00');

-- ---------- B11, F01: one bill, several GRNs; charges ticked "add to cost" ----------
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('B11', 'One bill covers two GRNs of the vendor (Q2 and Q3), each billed whole',
  $q$SELECT pg_temp.bill('PB3', 'DEMO PB Mumbai Alloys', 'INV-003', 'DEMO Q2', 169.548); SELECT pg_temp.addgrn('PB3', 'DEMO Q3', 169.548)$q$);
SELECT pg_temp.eq('B11', 'Two lines, one per GRN', (SELECT count(*) FROM purchase_bill_line WHERE bill_id = pg_temp.b('PB3')), 2::bigint);
SELECT pg_temp.ok('F01', 'A freight charge ticked "add to cost" and loading kept as an expense',
  $q$INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT pg_temp.b('PB3'), id, 1000.00, true FROM charge WHERE code = 'FRT';
     INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT pg_temp.b('PB3'), id, 500.00, false FROM charge WHERE code = 'LOAD'$q$);
SELECT pg_temp.refused('F02', 'A charge whose GST cannot be claimed back is never added to material cost',
  $q$INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT pg_temp.b('PB3'), id, 100, true FROM charge WHERE code = 'FOOD'$q$, 'never added to material cost');
SELECT pg_temp.refused('F02', 'Such a charge makes the whole bill an expense bill: a material bill cannot be submitted with it',
  $q$INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT pg_temp.b('PB3'), id, 100, false FROM charge WHERE code = 'FOOD';
     SELECT pg_temp.submit('PB3')$q$, 'whole bill an expense bill');
SELECT pg_temp.eq('F01', 'The 1,000 ticked is spread over the two lines by kg; the 500 not ticked is not',
  (SELECT string_agg(charges::text, ',' ORDER BY line_no) FROM bill_line_landed WHERE bill_id = pg_temp.b('PB3')), '500.00,500.00');
SELECT pg_temp.ok('F01', 'The bill goes through and is posted', $q$SELECT pg_temp.submit('PB3')$q$);
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.ok('A03', 'Posted: PV/26-27/0002', $q$SELECT bill_post(pg_temp.b('PB3'), false)$q$);

-- ---------- B06: GST, place of supply ----------
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('B06', 'A bill from the Delhi vendor with supply state 07', $q$SELECT pg_temp.bill('PB-D', 'DEMO PB Delhi Steels', 'D-001', 'DEMO D1', 169.548)$q$);
SELECT pg_temp.eq('B06', 'Across states: IGST only, 18% of 16,191.83', (SELECT (cgst, sgst, igst)::text FROM bill_totals(pg_temp.b('PB-D'))), '(0.00,0.00,2914.53)'::text);
SELECT pg_temp.ok('B06', 'A bill from the Delhi vendor with the wrong supply state (27) is saved as a draft', $q$SELECT pg_temp.bill('PB-DX', 'DEMO PB Delhi Steels', 'D-002', 'DEMO D2', 169.548, '27')$q$);
SELECT pg_temp.refused('B06', 'The supply state is checked against the first two digits of the vendor''s GSTIN', $q$SELECT pg_temp.submit('PB-DX')$q$, 'does not match the vendor''s GSTIN');
SELECT pg_temp.refused('B06', 'Only an Owner can override the GST', $q$UPDATE purchase_bill SET gst_override_by = pg_temp.uid('DEMO PB Maker'), gst_override_reason = 'DEMO the vendor invoices from its Mumbai depot' WHERE remarks = 'PB-DX'$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO PB Owner');
SELECT pg_temp.refused('B06', 'The override needs a reason of at least 8 characters', $q$UPDATE purchase_bill SET gst_override_by = pg_temp.uid('DEMO PB Owner'), gst_override_reason = 'short' WHERE remarks = 'PB-DX'$q$, 'purchase_bill_override_reason_check');
SELECT pg_temp.ok('B06', 'The Owner overrides with a reason', $q$UPDATE purchase_bill SET gst_override_by = pg_temp.uid('DEMO PB Owner'), gst_override_reason = 'DEMO the vendor invoices from its Mumbai depot' WHERE remarks = 'PB-DX'$q$);
SELECT pg_temp.ok('B06', 'A line''s GST rate can be overridden by the Owner', $q$UPDATE purchase_bill_line SET gst_rate_override = 12 WHERE bill_id = pg_temp.b('PB-DX')$q$);
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.refused('B06', 'Nobody else changes the GST rate of a line', $q$UPDATE purchase_bill_line SET gst_rate_override = 5 WHERE bill_id = pg_temp.b('PB-DX')$q$, 'Only an Owner');

-- ---------- F04, F05: transporter bill and late freight ----------
SELECT pg_temp.eq('F04', 'The freight estimate comes from the rate contract: 339.096 kg × ₹2.00 = 678.19',
  freight_estimate(pg_temp.v('DEMO PB Roadways'), 'Pune', 'Mumbai', DATE '2026-11-17', 339.096), 678.19::numeric);
SELECT pg_temp.eq('F04', 'No contract, no estimate', freight_estimate(pg_temp.v('DEMO PB Roadways'), 'Pune', 'Chennai', DATE '2026-11-17', 339.096), NULL::numeric);
SELECT pg_temp.ok('F05', 'The transporter''s bill ₹700 for LR 7788 is entered against GRNs Q2 and Q3 (within 10% of the estimate)',
  $q$INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, estimate, created_by)
       VALUES (1, pg_temp.v('DEMO PB Roadways'), 'TB-1', DATE '2026-11-24', 'LR 7788', 700.00, 678.19, pg_temp.uid('DEMO PB Maker'));
     INSERT INTO transporter_bill_grn (transporter_bill_id, grn_id, rejected_freight) VALUES (pg_temp.tb('TB-1'), pg_temp.g('DEMO Q2'), 'keep'), (pg_temp.tb('TB-1'), pg_temp.g('DEMO Q3'), 'recover')$q$);
SELECT pg_temp.eq('F05', 'No approval needed', (SELECT approval FROM transporter_bill WHERE bill_no = 'TB-1'), 'not_needed');
SELECT pg_temp.eq('F05', 'Its amount is added to the cost of the bars it carried: 350 on each line',
  (SELECT string_agg(freight::text, ',' ORDER BY line_no) FROM bill_line_landed WHERE bill_id = pg_temp.b('PB3')), '350.00,350.00');
SELECT pg_temp.eq('F05', 'It is payable to the transporter', (SELECT total FROM payable_transporter_bill WHERE bill_no = 'TB-1'), 700.00::numeric);
SELECT pg_temp.refused('F05', 'The same transporter bill number twice is refused',
  $q$INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, created_by) VALUES (1, pg_temp.v('DEMO PB Roadways'), 'tb-1', DATE '2026-11-24', 'LR 1', 10, pg_temp.uid('DEMO PB Maker'))$q$, 'transporter_bill_uq');
SELECT pg_temp.ok('F05', 'A bill ₹800 is more than 10% above the estimate: it waits for the Owner',
  $q$INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, estimate, created_by)
       VALUES (1, pg_temp.v('DEMO PB Roadways'), 'TB-2', DATE '2026-11-25', 'LR 9900', 800.00, 678.19, pg_temp.uid('DEMO PB Maker'));
     INSERT INTO transporter_bill_grn (transporter_bill_id, grn_id) VALUES (pg_temp.tb('TB-2'), pg_temp.g('DEMO D1'))$q$);
SELECT pg_temp.eq('F05', 'It is pending, not in any cost and not payable yet',
  (SELECT approval FROM transporter_bill WHERE bill_no = 'TB-2') || ' ' || (SELECT count(*) FROM payable_transporter_bill WHERE bill_no = 'TB-2') || ' ' || (SELECT cost FROM grn_freight(pg_temp.g('DEMO D1'))), 'pending 0 0.00');
SELECT pg_temp.refused('F05', 'Nobody but an Owner approves it', $q$UPDATE transporter_bill SET approval = 'approved', approved_by = pg_temp.uid('DEMO PB Maker'), approved_at = now() WHERE bill_no = 'TB-2'$q$, 'Only an Owner');
SELECT pg_temp.refused('F05', 'The bill is never edited', $q$UPDATE transporter_bill SET amount = 1 WHERE bill_no = 'TB-2'$q$, 'never changes');
SELECT pg_temp.act('DEMO PB Owner');
SELECT pg_temp.ok('F05', 'The Owner approves it', $q$UPDATE transporter_bill SET approval = 'approved', approved_by = pg_temp.uid('DEMO PB Owner'), approved_at = now() WHERE bill_no = 'TB-2'$q$);
SELECT pg_temp.eq('F05', 'Now it counts: 800 on GRN D1 and payable', (SELECT cost FROM grn_freight(pg_temp.g('DEMO D1'))) || ' ' || (SELECT count(*) FROM payable_transporter_bill WHERE bill_no = 'TB-2'), '800.00 1');
SELECT pg_temp.refused('F05', 'A transporter bill is never deleted', $q$DELETE FROM transporter_bill$q$, 'never deleted');

-- ---------- B03, F03: rejected bars, landed cost ----------
SELECT pg_temp.act('DEMO PB Stores');
SELECT pg_temp.ok('B03', 'Stores rejects one of the two bars of GRN Q3', $q$SELECT pg_temp.qc((SELECT min(number) FROM stock_piece WHERE grn_line_id = pg_temp.gl('DEMO Q3')), 'reject', 'DEMO crack', 'DEMO PB Stores')$q$);
SELECT pg_temp.eq('F03', 'Kg accepted into stock leaves the rejected bar out: 84.774 of 169.548', (SELECT accepted::text || '/' || gross::text FROM grn_line_kg(pg_temp.gl('DEMO Q3'))), '84.774/169.548');
SELECT pg_temp.eq('F03', 'Landed ₹/kg of Q3 = (16,191.83 material + 333.33 charges + 175.00 freight kept in cost) ÷ 84.774 kg accepted',
  (SELECT landed_total::text || ' ' || landed_per_kg::text FROM bill_line_landed WHERE bill_id = pg_temp.b('PB3') AND line_no = 2), '16700.16 197.00');
SELECT pg_temp.eq('F03', 'Landed ₹/kg of Q2 (nothing rejected) = (16,191.83 + 666.67 + 350.00) ÷ 169.548',
  (SELECT landed_total::text || ' ' || landed_per_kg::text FROM bill_line_landed WHERE bill_id = pg_temp.b('PB3') AND line_no = 1), '17208.50 101.50');
SELECT pg_temp.eq('B03', 'Option (a) chosen on TB-1 for Q3: the rejected bar''s share of the freight (175.00) is recoverable from the vendor and left out of cost',
  (SELECT cost::text || ' ' || recoverable::text FROM grn_freight(pg_temp.g('DEMO Q3'))), '175.00 175.00');
SELECT pg_temp.eq('B03', 'Q2 chose to keep the freight: all of it stays in cost', (SELECT cost::text || ' ' || recoverable::text FROM grn_freight(pg_temp.g('DEMO Q2'))), '350.00 0.00');
SELECT pg_temp.refused('B03', 'The choice is never changed afterwards', $q$UPDATE transporter_bill_grn SET rejected_freight = 'keep'$q$, 'never change');
SELECT pg_temp.act('DEMO PB Maker');

-- ---------- A04: corrections after posting ----------
SELECT pg_temp.ok('A04', 'The maker asks to correct the LR and the invoice number of the posted bill PB2',
  $q$INSERT INTO purchase_bill_amendment (bill_id, reason, new_invoice_no, new_lr_no, requested_by) VALUES (pg_temp.b('PB2'), 'DEMO typed wrongly', 'INV-002A', 'LR-77', pg_temp.uid('DEMO PB Maker'))$q$);
SELECT pg_temp.refused('A04', 'The person who asked cannot approve it', $q$UPDATE purchase_bill_amendment SET status = 'approved', decided_by = pg_temp.uid('DEMO PB Maker'), decided_at = now() WHERE bill_id = pg_temp.b('PB2')$q$, 'You do not have permission');
SELECT pg_temp.refused('A04', 'A posted bill cannot be changed directly, even in the short list', $q$UPDATE purchase_bill SET lr_no = 'LR-77' WHERE remarks = 'PB2'$q$, 'by an approved amendment');
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.ok('A04', 'A second person approves: the bill takes the new LR and invoice number',
  $q$UPDATE purchase_bill_amendment SET status = 'approved', decided_by = pg_temp.uid('DEMO PB Approver'), decided_at = now() WHERE bill_id = pg_temp.b('PB2')$q$);
SELECT pg_temp.eq('A04', 'The bill now reads INV-002A / LR-77', (SELECT vendor_invoice_no || ' ' || lr_no FROM purchase_bill WHERE number = 'PV/26-27/0001'), 'INV-002A LR-77');
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('A04', 'Another request: the invoice number of PB2 changed to that of PB3', $q$INSERT INTO purchase_bill_amendment (bill_id, reason, new_invoice_no, requested_by) VALUES (pg_temp.b('PB2'), 'DEMO confused', 'INV-003', pg_temp.uid('DEMO PB Maker'))$q$);
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.refused('A04', 'Changing the invoice number repeats the duplicate check',
  $q$UPDATE purchase_bill_amendment SET status = 'approved', decided_by = pg_temp.uid('DEMO PB Approver'), decided_at = now() WHERE bill_id = pg_temp.b('PB2') AND status = 'requested'$q$, 'purchase_bill_invoice_uq');
SELECT pg_temp.refused('A04', 'A refusal needs a note', $q$UPDATE purchase_bill_amendment SET status = 'refused', decided_by = pg_temp.uid('DEMO PB Approver'), decided_at = now() WHERE status = 'requested'$q$, 'Say why it is refused');
SELECT pg_temp.ok('A04', 'The approver refuses it with a note', $q$UPDATE purchase_bill_amendment SET status = 'refused', decided_by = pg_temp.uid('DEMO PB Approver'), decided_at = now(), decision_note = 'DEMO duplicate' WHERE status = 'requested'$q$);
SELECT pg_temp.refused('A04', 'A decided request never changes', $q$UPDATE purchase_bill_amendment SET reason = 'x'$q$, 'decided once');

-- ---------- D01–D04: debit notes ----------
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('D03', 'A debit note for a rate difference of ₹1.50/kg on bill PB2 (no material movement)',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, reason, created_by) VALUES (1, current_date, pg_temp.v('DEMO PB Mumbai Alloys'), 'rate_difference', pg_temp.b('PB2'), 'DEMO RD', pg_temp.uid('DEMO PB Maker'));
     INSERT INTO purchase_debit_note_line (note_id, line_no, line_kind, bill_line_id, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate, gst_rate)
     SELECT pg_temp.dn('DEMO RD'), 1, 'material', l.id, 'DEMO rate difference', l.hsn_id, 'kg', 339.1, 339.1, 'per_kg', 1.50, 18 FROM purchase_bill_line l WHERE l.bill_id = pg_temp.b('PB2')$q$);
SELECT pg_temp.eq('D01', 'GST is split from the bill: CGST 45.78 + SGST 45.78 on 508.65, total ₹600',
  (SELECT (taxable, cgst, sgst, igst, grand_total)::text FROM debit_note_totals(pg_temp.dn('DEMO RD'))), '(508.65,45.78,45.78,0.00,600)'::text);
SELECT pg_temp.refused('A01', 'The person who raised a debit note cannot post it', $q$SELECT debit_note_post(pg_temp.dn('DEMO RD'))$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.ok('D03', 'A second person posts it: DN/26-27/0001', $q$SELECT debit_note_post(pg_temp.dn('DEMO RD'))$q$);
SELECT pg_temp.eq('D04', 'The bill''s balance falls by the debit note: 38,213 − 600', bill_balance(pg_temp.b('PB2')), 37613::numeric);
SELECT pg_temp.eq('D04', 'Payables show the new balance', (SELECT balance FROM payable_bill WHERE number = 'PV/26-27/0001'), 37613::numeric);
SELECT pg_temp.refused('D01', 'A posted debit note never changes', $q$UPDATE purchase_debit_note SET reason = 'x'$q$, 'never changes');
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('D04', 'A debit note larger than the bill''s balance is drafted',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, reason, created_by) VALUES (1, current_date, pg_temp.v('DEMO PB Mumbai Alloys'), 'rate_difference', pg_temp.b('PB2'), 'DEMO TOO MUCH', pg_temp.uid('DEMO PB Maker'));
     INSERT INTO purchase_debit_note_line (note_id, line_no, line_kind, bill_line_id, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate, gst_rate)
     SELECT pg_temp.dn('DEMO TOO MUCH'), 1, 'material', l.id, 'x', l.hsn_id, 'kg', 339.1, 339.1, 'per_kg', 150, 18 FROM purchase_bill_line l WHERE l.bill_id = pg_temp.b('PB2')$q$);
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.refused('D04', 'It cannot be posted: the debit notes would be more than the bill', $q$SELECT debit_note_post(pg_temp.dn('DEMO TOO MUCH'))$q$, 'more than the bill');
SELECT pg_temp.refused('D01', 'A debit note is raised only from a posted bill of the same vendor',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, reason, created_by) VALUES (1, current_date, pg_temp.v('DEMO PB Delhi Steels'), 'short_weight', pg_temp.b('PB2'), 'DEMO WRONG VENDOR', pg_temp.uid('DEMO PB Approver'))$q$, 'same vendor');
SELECT pg_temp.refused('D01', 'A debit note needs a bill or a return challan',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, reason, created_by) VALUES (1, current_date, pg_temp.v('DEMO PB Mumbai Alloys'), 'short_weight', 'DEMO NOTHING', pg_temp.uid('DEMO PB Approver'))$q$, 'purchase_debit_note_source');

-- D02: the rejected bar of Q3 goes back on a return challan; its debit note carries the freight recovered
SELECT pg_temp.act('DEMO PB Stores');
CREATE FUNCTION pg_temp.rc(bars text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rid bigint;
BEGIN
  INSERT INTO erp.vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, settlement, created_by)
  SELECT 1, n.formatted, n.id, DATE '2026-11-25', pg_temp.v('DEMO PB Mumbai Alloys'), 'MH01AB1234', 'debit_note', pg_temp.uid('DEMO PB Stores')
    FROM erp.next_document_number('vendor_return', 'vendor_return', DATE '2026-11-25', pg_temp.uid('DEMO PB Stores')) n RETURNING id INTO rid;
  PERFORM erp.vendor_return_write(rid, (SELECT array_agg(pg_temp.pc(b)) FROM unnest(bars) b), pg_temp.uid('DEMO PB Stores'));
END $$;
SELECT pg_temp.ok('D02', 'The rejected bar goes back on a return challan whose settlement is a debit note',
  $q$SELECT pg_temp.rc(ARRAY[(SELECT min(number) FROM stock_piece WHERE grn_line_id = pg_temp.gl('DEMO Q3'))])$q$);
SELECT pg_temp.eq('D01', 'The return challan waits for its debit note', (SELECT count(*) FROM debit_note_pending), 1::bigint);
SELECT pg_temp.act('DEMO PB Maker');
SELECT pg_temp.ok('D02', 'Debit note: returned 84.774 kg × 95.50 + freight recovered 175.00, plus GST',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, vendor_return_id, reason, created_by)
       SELECT 1, current_date, pg_temp.v('DEMO PB Mumbai Alloys'), 'return', pg_temp.b('PB3'), id, 'DEMO RET', pg_temp.uid('DEMO PB Maker') FROM vendor_return;
     INSERT INTO purchase_debit_note_line (note_id, line_no, line_kind, bill_line_id, description, hsn_id, unit, quantity, weight_kg, rate_basis, rate, gst_rate)
       SELECT pg_temp.dn('DEMO RET'), 1, 'material', l.id, 'DEMO returned bar', l.hsn_id, 'kg', 84.774, 84.774, 'per_kg', 95.50, 18 FROM purchase_bill_line l WHERE l.bill_id = pg_temp.b('PB3') AND l.line_no = 2;
     INSERT INTO purchase_debit_note_line (note_id, line_no, line_kind, description, hsn_id, unit, quantity, rate_basis, rate, gst_rate)
       SELECT pg_temp.dn('DEMO RET'), 2, 'charge', 'DEMO freight on the returned bar', id, 'nos', 1, 'per_service', 175.00, 18 FROM hsn_code WHERE code = '996511'$q$);
SELECT pg_temp.eq('D02', 'Taxable 8,095.92 + 175.00, GST 18% = 1,488.67, total ₹9,760 rounded', (SELECT (taxable, grand_total)::text FROM debit_note_totals(pg_temp.dn('DEMO RET'))), '(8270.92,9760)'::text);
SELECT pg_temp.refused('D02', 'More kg than the return challan carried cannot be debited',
  $q$UPDATE purchase_debit_note_line SET weight_kg = 100, quantity = 100 WHERE note_id = pg_temp.dn('DEMO RET') AND line_no = 1;
     SELECT set_config('erp.user_id', pg_temp.uid('DEMO PB Approver')::text, false); SELECT debit_note_post(pg_temp.dn('DEMO RET'))$q$, 'More kg are debited');
SELECT pg_temp.act('DEMO PB Approver');
SELECT pg_temp.ok('D01', 'A second person posts it', $q$SELECT debit_note_post(pg_temp.dn('DEMO RET'))$q$);
SELECT pg_temp.eq('D01', 'The return challan is no longer waiting', (SELECT count(*) FROM debit_note_pending), 0::bigint);
SELECT pg_temp.eq('D04', 'PB3''s balance falls by the debit note', bill_balance(pg_temp.b('PB3')) < (SELECT grand_total FROM bill_totals(pg_temp.b('PB3'))), true);
SELECT pg_temp.refused('D01', 'A debit note is never deleted', $q$DELETE FROM purchase_debit_note$q$, 'never deleted');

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
