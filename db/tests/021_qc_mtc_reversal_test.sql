-- Tests for db/schema/021_qc_mtc_reversal.sql (Phase 3b2) — quality check per bar, hold and release, samples,
-- rejected bars and the return challan, heat number and MTC, GRN reversal, the reorder stock. Rules Q07–Q10, N06–N08, O08, P13.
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
INSERT INTO app_user (full_name) VALUES ('DEMO QC Owner'), ('DEMO QC Stores'), ('DEMO QC Sales'), ('DEMO QC Purchase');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO QC Owner' THEN 'owner' WHEN 'DEMO QC Stores' THEN 'stores_dispatch'
                                                      WHEN 'DEMO QC Purchase' THEN 'purchase' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO QC %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.g(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grn WHERE note = n $$;
CREATE FUNCTION pg_temp.r(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rack WHERE code = c $$;
CREATE FUNCTION pg_temp.pc(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.stock_piece WHERE number = n $$;
CREATE FUNCTION pg_temp.loc(n text) RETURNS text LANGUAGE sql AS $$ SELECT erp.piece_location(pg_temp.pc(n)) $$;
-- What the screen does: the person reviews the bar (its version), then marks it.
CREATE FUNCTION pg_temp.qc(n text, action text, reason text, who text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('stock_piece', pg_temp.pc(n), erp.review_version('stock_piece', pg_temp.pc(n)));
  PERFORM erp.qc_apply(pg_temp.pc(n), action, reason, pg_temp.uid(who), DATE '2026-11-17');
END $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO QC Owner'), now());
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level) SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO QC Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 45),
       ('DEMO QC Pune Steels', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AAECP5678F1Z'), 'AAECP5678F', '27', 30);
SELECT pg_temp.act('DEMO QC Stores');
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack 1', 'DEMO Warehouse A');

-- A GRN of four EN31 Ø50 bars, received without an order (approved by the Owner) and posted.
INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
VALUES (1, DATE '2026-11-17', pg_temp.v('DEMO QC Mumbai Alloys'), 'DEMO QC CH 1', DATE '2026-11-17', true, 'DEMO urgent', 'DEMO Q1', pg_temp.uid('DEMO QC Stores'));
INSERT INTO grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg, heat_no)
VALUES (pg_temp.g('DEMO Q1'), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 339.096, 339.096, 'H 4471');
CREATE FUNCTION pg_temp.bar(g text, len numeric, heat text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n text; lid bigint;
BEGIN
  SELECT id INTO lid FROM erp.grn_line WHERE grn_id = pg_temp.g(g);
  n := erp.issue_bar_number(DATE '2026-11-17', pg_temp.uid('DEMO QC Stores'), pg_temp.g(g), NULL);
  INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id, heat_no)
  VALUES (lid, (SELECT coalesce(max(seq), 0) + 1 FROM erp.grn_piece WHERE grn_line_id = lid), n, 1, len, pg_temp.r('W-A/R01/C1'), heat);
  RETURN n;
END $$;
SELECT pg_temp.bar('DEMO Q1', 5500), pg_temp.bar('DEMO Q1', 5500), pg_temp.bar('DEMO Q1', 5500), pg_temp.bar('DEMO Q1', 5500, 'H 9001');
CREATE FUNCTION pg_temp.post(g text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('grn', pg_temp.g(g), erp.review_version('grn', pg_temp.g(g)));
  PERFORM set_config('erp.grn_post', pg_temp.g(g)::text, true);
  UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO QC Stores'), posted_at = now(),
                 submitted_by = pg_temp.uid('DEMO QC Stores'), submitted_at = now()
    FROM erp.next_document_number('grn', 'grn', DATE '2026-11-17', pg_temp.uid('DEMO QC Stores')) n WHERE erp.grn.note = g;
  PERFORM erp.grn_write_stock(pg_temp.g(g), pg_temp.uid('DEMO QC Stores'), DATE '2026-11-17');
  PERFORM set_config('erp.grn_post', '', true);
END $$;
SELECT pg_temp.act('DEMO QC Owner');
SELECT require_reviewed('grn', pg_temp.g('DEMO Q1'), review_version('grn', pg_temp.g('DEMO Q1')));
UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO QC Owner'), no_po_approved_at = now(), no_po_approved_version = grn_content_version(id) WHERE note = 'DEMO Q1';
SELECT pg_temp.act('DEMO QC Stores');
SELECT pg_temp.ok('N01', 'Setup: GRN Q1 is posted with bars 261117001–004, all in Main stock', $q$SELECT pg_temp.post('DEMO Q1')$q$);

-- ---------- Q08: QC per bar, by its number, by Stores or an Owner ----------
SELECT pg_temp.act('DEMO QC Sales');
SELECT pg_temp.refused('Q08', 'Sales cannot mark the quality of a bar (qc.mark: Stores, Owners)', $q$SELECT pg_temp.qc('261117001', 'hold', 'DEMO crack', 'DEMO QC Sales')$q$, 'mark the quality of a bar');
SELECT pg_temp.act('DEMO QC Stores');
SELECT pg_temp.refused('Q08', 'A QC result is never written straight into the table (only by marking the bar)',
  $q$SELECT require_reviewed('stock_piece', pg_temp.pc('261117001'), review_version('stock_piece', pg_temp.pc('261117001')));
     INSERT INTO qc_mark (piece_id, action, from_location, to_location, reason, reviewed_version, marked_by) VALUES (pg_temp.pc('261117001'), 'hold', 'main', 'qc_hold', 'x', 'x', pg_temp.uid('DEMO QC Stores'))$q$, 'only by marking the bar');
SELECT pg_temp.refused('Q08', 'A mark without having reviewed the bar is refused',
  $q$SELECT qc_apply(pg_temp.pc('261117001'), 'hold', 'DEMO crack', pg_temp.uid('DEMO QC Stores'), DATE '2026-11-17')$q$, 'which version was reviewed');
SELECT pg_temp.refused('Q09', 'Hold needs a reason', $q$SELECT pg_temp.qc('261117001', 'hold', '', 'DEMO QC Stores')$q$, 'qc_mark_reason');
SELECT pg_temp.ok('Q08', 'Stores puts bar 261117002 on QC hold, by its own number', $q$SELECT pg_temp.qc('261117002', 'hold', 'DEMO surface crack near the end', 'DEMO QC Stores')$q$);
SELECT pg_temp.eq('Q08', 'Only bar 261117002 moved: 001 Main stock, 002 QC hold, 003 Main stock',
  pg_temp.loc('261117001') || ',' || pg_temp.loc('261117002') || ',' || pg_temp.loc('261117003'), 'main,qc_hold,main');
SELECT pg_temp.ok('Q08', 'Stores accepts bar 261117001 (no reason needed)', $q$SELECT pg_temp.qc('261117001', 'accept', NULL, 'DEMO QC Stores')$q$);
SELECT pg_temp.refused('Q09', 'A bar on hold is not simply "accepted": it is released with a reason', $q$SELECT pg_temp.qc('261117002', 'accept', NULL, 'DEMO QC Stores')$q$, 'release it with a reason');
SELECT pg_temp.refused('Q08', 'A QC result is never changed', $q$UPDATE qc_mark SET reason = 'x'$q$, 'permanent');
SELECT pg_temp.refused('Q08', 'A QC result is never deleted', $q$DELETE FROM qc_mark$q$, 'permanent');
SELECT pg_temp.refused('RP04', 'A QC movement is never changed', $q$UPDATE stock_movement SET pieces = 2 WHERE kind = 'qc'$q$, 'permanent');

-- ---------- Q09, N07: held bars, samples and rejected bars never go out ----------
SELECT pg_temp.ok('N07', 'Stores marks bar 261117004 a sample', $q$SELECT pg_temp.qc('261117004', 'sample', 'DEMO sample for the customer trial', 'DEMO QC Stores')$q$);
SELECT pg_temp.refused('Q09', 'A held bar cannot be sold', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117002'), 'sale', DATE '2026-11-17', -1, -84.774, 'qc_hold', pg_temp.r('W-A/R01/C1'))$q$, 'is on QC hold: it cannot be sold');
SELECT pg_temp.refused('Q09', 'A held bar cannot be cut', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117002'), 'cut', DATE '2026-11-17', -1, -84.774, 'qc_hold', pg_temp.r('W-A/R01/C1'))$q$, 'it cannot be cut');
SELECT pg_temp.refused('Q09', 'A held bar cannot be transferred', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117002'), 'transfer', DATE '2026-11-17', -1, -84.774, 'qc_hold', pg_temp.r('W-A/R01/C1'))$q$, 'it cannot be transferred');
SELECT pg_temp.refused('Q09', 'A held bar cannot be put on a challan', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117002'), 'challan', DATE '2026-11-17', -1, -84.774, 'qc_hold', pg_temp.r('W-A/R01/C1'))$q$, 'put on a challan');
SELECT pg_temp.refused('N07', 'A sample cannot be sold', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117004'), 'sale', DATE '2026-11-17', -1, -84.774, 'samples', pg_temp.r('W-A/R01/C1'))$q$, 'is a sample: it cannot be sold');
SELECT pg_temp.refused('Q09', 'A bar in Main stock still goes out only by its own document (sales come later)', $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id) VALUES (pg_temp.pc('261117001'), 'sale', DATE '2026-11-17', -1, -84.774, 'main', pg_temp.r('W-A/R01/C1'))$q$, 'only by the document');

-- ---------- Q09: release needs the right person and a reason; the Owners are alerted when Stores releases ----------
SELECT pg_temp.act('DEMO QC Purchase');
SELECT pg_temp.refused('Q09', 'Purchase cannot release a held bar (qc.release: Stores, Owners)', $q$SELECT pg_temp.qc('261117002', 'release', 'DEMO fine after grinding', 'DEMO QC Purchase')$q$, 'release a bar to Main stock');
SELECT pg_temp.act('DEMO QC Stores');
SELECT pg_temp.refused('Q09', 'A release without a reason is refused', $q$SELECT pg_temp.qc('261117002', 'release', ' ', 'DEMO QC Stores')$q$, 'qc_mark_reason');
SELECT pg_temp.refused('Q09', 'A release on an older version of the bar is refused',
  $q$SELECT require_reviewed('stock_piece', pg_temp.pc('261117002'), 'an older version')$q$, 'changed after you opened it');
SELECT pg_temp.ok('Q09', 'Stores releases bar 261117002 with a reason', $q$SELECT pg_temp.qc('261117002', 'release', 'DEMO crack ground out, within size', 'DEMO QC Stores')$q$);
SELECT pg_temp.eq('Q09', 'The Owners get an alert: bar number, product, reason, who',
  (SELECT message FROM owner_alert WHERE kind = 'qc_release' ORDER BY id DESC LIMIT 1),
  'Bar 261117002 (EN31 Round Ø50) was released from QC hold to Main stock by DEMO QC Stores. Reason: DEMO crack ground out, within size');
SELECT pg_temp.act('DEMO QC Owner');
SELECT pg_temp.ok('N07', 'An Owner moves the sample 261117004 to Main stock with a reason', $q$SELECT pg_temp.qc('261117004', 'release', 'DEMO trial over, back to stock', 'DEMO QC Owner')$q$);
SELECT pg_temp.eq('N07', 'No alert when an Owner does it himself', (SELECT count(*) FROM owner_alert WHERE kind = 'qc_release'), 1::bigint);
SELECT pg_temp.act('DEMO QC Stores');

-- ---------- Q10: rejected bars go back on a return challan ----------
SELECT pg_temp.ok('Q10', 'Stores rejects bar 261117003 (crack)', $q$SELECT pg_temp.qc('261117003', 'reject', 'DEMO crack through the section', 'DEMO QC Stores')$q$);
CREATE FUNCTION pg_temp.rc(vendor text, bars text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rid bigint;
BEGIN
  INSERT INTO erp.vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, settlement, created_by)
  SELECT 1, n.formatted, n.id, DATE '2026-11-17', pg_temp.v(vendor), 'MH01AB1234', 'replacement', pg_temp.uid('DEMO QC Stores')
    FROM erp.next_document_number('vendor_return', 'vendor_return', DATE '2026-11-17', pg_temp.uid('DEMO QC Stores')) n RETURNING id INTO rid;
  PERFORM erp.vendor_return_write(rid, (SELECT array_agg(pg_temp.pc(b)) FROM unnest(bars) b), pg_temp.uid('DEMO QC Stores'));
END $$;
SELECT pg_temp.refused('Q10', 'A bar in Main stock cannot go back to the vendor', $q$SELECT pg_temp.rc('DEMO QC Mumbai Alloys', ARRAY['261117001'])$q$, 'only rejected bars go back');
SELECT pg_temp.refused('Q10', 'A rejected bar goes back only to its own vendor', $q$SELECT pg_temp.rc('DEMO QC Pune Steels', ARRAY['261117003'])$q$, 'did not come from this vendor');
SELECT pg_temp.refused('Q10', 'An e-way bill number has 12 digits',
  $q$INSERT INTO vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, eway_bill_no, settlement, created_by) SELECT 1, 'X', id, DATE '2026-11-17', pg_temp.v('DEMO QC Mumbai Alloys'), 'MH01', '1234', 'replacement', pg_temp.uid('DEMO QC Stores') FROM document_number LIMIT 1$q$, 'vendor_return_eway_check');
SELECT pg_temp.ok('Q10', 'The rejected bar goes back on RC/26-27/0001', $q$SELECT pg_temp.rc('DEMO QC Mumbai Alloys', ARRAY['261117003'])$q$);
SELECT pg_temp.eq('Q10', 'RC/26-27/0001 took bar 261117003 out of stock', (SELECT number FROM vendor_return) || ' ' || coalesce(pg_temp.loc('261117003'), 'out of stock'), 'RC/26-27/0001 out of stock');
SELECT pg_temp.refused('Q10', 'A return challan never changes', $q$UPDATE vendor_return SET vehicle_no = 'X'$q$, 'permanent');
SELECT pg_temp.refused('Q10', 'A return challan is never deleted', $q$DELETE FROM vendor_return_line$q$, 'permanent');

-- ---------- Q07, O08: the MTC of a heat ----------
SELECT pg_temp.refused('Q07', 'An MTC that is not a PDF, JPG or PNG (by its content) is refused',
  $q$INSERT INTO mtc_document (company_id, heat_no, file_name, content_type, content, uploaded_by) VALUES (1, 'H 4471', 'mtc.pdf', 'application/pdf', '\x3c68746d6c3e'::bytea, pg_temp.uid('DEMO QC Stores'))$q$, 'mtc_document_content');
SELECT pg_temp.ok('Q07', 'Stores attaches the MTC of heat H4471 (a PDF)',
  $q$INSERT INTO mtc_document (company_id, heat_no, file_name, content_type, content, uploaded_by) VALUES (1, 'H4471', 'DEMO-mtc-H4471.pdf', 'application/pdf', '\x255044462d312e340a'::bytea, pg_temp.uid('DEMO QC Stores'))$q$);
SELECT pg_temp.refused('Q07', 'The MTC of heat H4471 is never linked to a bar of heat H 9001',
  $q$SELECT mtc_attach((SELECT id FROM mtc_document), ARRAY[pg_temp.pc('261117004')], pg_temp.uid('DEMO QC Stores'))$q$, 'is of heat H 9001, not H4471');
SELECT pg_temp.eq('Q07', 'Heat numbers compare without spaces or capitals ("H 4471" = "h4471")', heat_key('H 4471') = heat_key('h4471'), true);
SELECT pg_temp.ok('Q07', 'Linked to bars 001 and 002 of heat H 4471', $q$SELECT mtc_attach((SELECT id FROM mtc_document), ARRAY[pg_temp.pc('261117001'), pg_temp.pc('261117002')], pg_temp.uid('DEMO QC Stores'))$q$);
SELECT pg_temp.refused('Q07', 'An MTC link is never deleted', $q$DELETE FROM mtc_link$q$, 'never changed or deleted');
SELECT pg_temp.refused('O08', 'A bar''s "MTC pending" is cleared only by attaching its MTC', $q$UPDATE stock_piece SET mtc_pending = false WHERE number = '261117004'$q$, 'never changes');

-- ---------- N08: GRN reversal ----------
SELECT pg_temp.refused('N08', 'A posted GRN is never set Reversed by hand', $q$UPDATE grn SET status = 'reversed' WHERE note = 'DEMO Q1'$q$, 'only by its reversal');
SELECT pg_temp.ok('N08', 'Stores asks for GRN Q1 to be reversed, with the reason',
  $q$INSERT INTO grn_reversal (company_id, grn_id, reason, requested_by) VALUES (1, pg_temp.g('DEMO Q1'), 'DEMO wrong vendor chosen', pg_temp.uid('DEMO QC Stores'))$q$);
SELECT pg_temp.eq('N08', 'A bar returned to the vendor stops the reversal', grn_reversal_problems(pg_temp.g('DEMO Q1')),
  ARRAY['Bar 261117003 was returned to the vendor on RC/26-27/0001: the GRN cannot be reversed (N08).']);
SELECT pg_temp.refused('N08', 'Stores cannot reverse a GRN (Owner only)',
  $q$SELECT require_reviewed('grn_reversal', id, review_version('grn_reversal', id)) FROM grn_reversal;
     UPDATE grn_reversal SET status = 'refused', decided_by = pg_temp.uid('DEMO QC Stores'), decided_at = now(), decision_note = 'x'$q$, 'reverse a GRN');
SELECT pg_temp.act('DEMO QC Owner');
SELECT pg_temp.refused('N08', 'The Owner decides on the version seen', $q$UPDATE grn_reversal SET status = 'refused', decided_by = pg_temp.uid('DEMO QC Owner'), decided_at = now(), decision_note = 'x'$q$, 'which version was reviewed');
SELECT pg_temp.refused('N08', 'Reversing writes the movements only through the reversal (and refuses a returned bar)',
  $q$SELECT require_reviewed('grn_reversal', id, review_version('grn_reversal', id)) FROM grn_reversal;
     SELECT set_config('erp.grn_reverse', id::text, true) FROM grn_reversal;
     UPDATE grn_reversal r SET status = 'posted', number = n.formatted, document_number_id = n.id, reversal_date = DATE '2026-11-17', decided_by = pg_temp.uid('DEMO QC Owner'), decided_at = now(), approved_version = 'v'
       FROM next_document_number('grn_reversal', 'grn_reversal', DATE '2026-11-17', pg_temp.uid('DEMO QC Owner')) n;
     SELECT grn_reverse_write(id, pg_temp.uid('DEMO QC Owner')) FROM grn_reversal$q$, 'returned to the vendor');
SELECT pg_temp.ok('N08', 'The Owner refuses the request with a note',
  $q$SELECT require_reviewed('grn_reversal', id, review_version('grn_reversal', id)) FROM grn_reversal;
     UPDATE grn_reversal SET status = 'refused', decided_by = pg_temp.uid('DEMO QC Owner'), decided_at = now(), decision_note = 'DEMO a bar went back already'$q$);
SELECT pg_temp.refused('N08', 'A decided reversal never changes', $q$UPDATE grn_reversal SET status = 'requested', decided_by = NULL, decided_at = NULL$q$, 'decided once');
SELECT pg_temp.refused('N08', 'A reversal is never deleted', $q$DELETE FROM grn_reversal$q$, 'never deleted');

-- A second GRN of two bars, reversed: the bars leave stock, the GRN is Reversed and its challan is free again.
SELECT pg_temp.act('DEMO QC Stores');
INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
VALUES (1, DATE '2026-11-17', pg_temp.v('DEMO QC Pune Steels'), 'DEMO QC CH 9', DATE '2026-11-17', true, 'DEMO urgent', 'DEMO Q2', pg_temp.uid('DEMO QC Stores'));
INSERT INTO grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg)
VALUES (pg_temp.g('DEMO Q2'), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 169.548, 169.548);
SELECT pg_temp.bar('DEMO Q2', 5500), pg_temp.bar('DEMO Q2', 5500);
SELECT pg_temp.act('DEMO QC Owner');
SELECT require_reviewed('grn', pg_temp.g('DEMO Q2'), review_version('grn', pg_temp.g('DEMO Q2')));
UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO QC Owner'), no_po_approved_at = now(), no_po_approved_version = grn_content_version(id) WHERE note = 'DEMO Q2';
SELECT pg_temp.post('DEMO Q2');
SELECT pg_temp.qc('261117005', 'hold', 'DEMO check the size', 'DEMO QC Owner');
INSERT INTO grn_reversal (company_id, grn_id, reason, requested_by) VALUES (1, pg_temp.g('DEMO Q2'), 'DEMO entered against the wrong vendor', pg_temp.uid('DEMO QC Owner'));
SELECT pg_temp.ok('N08', 'The Owner reverses GRN Q2 (one bar on hold, one in Main stock): GRR/26-27/0001',
  $q$SELECT require_reviewed('grn_reversal', r.id, review_version('grn_reversal', r.id)) FROM grn_reversal r WHERE grn_id = pg_temp.g('DEMO Q2');
     SELECT set_config('erp.grn_reverse', r.id::text, true) FROM grn_reversal r WHERE grn_id = pg_temp.g('DEMO Q2');
     UPDATE grn_reversal r SET status = 'posted', number = n.formatted, document_number_id = n.id, reversal_date = DATE '2026-11-17', decided_by = pg_temp.uid('DEMO QC Owner'), decided_at = now(),
            approved_version = review_version('grn_reversal', r.id)
       FROM next_document_number('grn_reversal', 'grn_reversal', DATE '2026-11-17', pg_temp.uid('DEMO QC Owner')) n WHERE r.grn_id = pg_temp.g('DEMO Q2');
     SELECT grn_reverse_write(r.id, pg_temp.uid('DEMO QC Owner')) FROM grn_reversal r WHERE grn_id = pg_temp.g('DEMO Q2');
     SELECT set_config('erp.grn_reverse', '', true)$q$);
SELECT pg_temp.eq('N08', 'Both bars are out of stock; the GRN is Reversed and keeps its number; nothing was deleted',
  coalesce(pg_temp.loc('261117005'), 'out') || ',' || coalesce(pg_temp.loc('261117006'), 'out') || ' ' || (SELECT status || ' ' || number FROM grn WHERE note = 'DEMO Q2')
    || ' ' || (SELECT count(*) FROM stock_piece WHERE number IN ('261117005', '261117006')), 'out,out reversed GRN/26-27/0002 2');
SELECT pg_temp.refused('N08', 'A reversed GRN never changes', $q$UPDATE grn SET note = 'x' WHERE note = 'DEMO Q2'$q$, 'never changes');
SELECT pg_temp.act('DEMO QC Stores');
SELECT pg_temp.ok('N08', 'The same challan can be entered again on a new GRN',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
     VALUES (1, DATE '2026-11-17', pg_temp.v('DEMO QC Pune Steels'), 'DEMO QC CH 9', DATE '2026-11-17', true, 'DEMO urgent', 'DEMO Q3', pg_temp.uid('DEMO QC Stores'))$q$);

-- ---------- P13: the reorder proposal reads Main stock only, in the level's unit ----------
SELECT pg_temp.eq('P13', 'EN31 Ø50 (level 30000 mm): Main stock and QC hold — 001, 002, 004 = 3 × 5500 = 16500 mm (rejected and reversed bars do not count)',
  trim_scale(reorder_stock(pg_temp.p('EN31 Round Ø50')))::text, '16500');
SELECT pg_temp.eq('P13', 'Below the level by 13500 mm: 208.081 kg proposed in its buying unit (P10), the shortfall said in mm',
  (SELECT quantity::text || ' ' || unit || ' / ' || trim_scale(shortfall) || ' ' || shortfall_unit FROM reorder_proposal(pg_temp.p('EN31 Round Ø50'), reorder_stock(pg_temp.p('EN31 Round Ø50')))),
  '208.081 kg / 13500 mm');

-- Owner, 17 Nov 2026: held bars count for the reorder level; Rejected and Samples never do.
SELECT pg_temp.ok('P13', 'Setup: bar 261117001 goes on QC hold, bar 261117004 is made a sample again',
  $q$SELECT pg_temp.qc('261117001', 'hold', 'DEMO check', 'DEMO QC Stores'); SELECT pg_temp.qc('261117004', 'sample', 'DEMO trial', 'DEMO QC Stores')$q$);
SELECT pg_temp.eq('P13', 'Main + QC hold = 11000 mm (the sample does not count); of which held 5500 mm',
  trim_scale(reorder_stock(pg_temp.p('EN31 Round Ø50'))) || ' / held ' || trim_scale(reorder_held(pg_temp.p('EN31 Round Ø50'))), '11000 / held 5500');
SELECT pg_temp.act('DEMO QC Sales');
SELECT pg_temp.refused('Q10', 'Sales cannot make a return challan (vendor_return.create: Stores, Purchase, Owners — owner, 17 Nov 2026)',
  $q$INSERT INTO vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, settlement, created_by) SELECT 1, 'X', id, DATE '2026-11-17', pg_temp.v('DEMO QC Mumbai Alloys'), 'MH01', 'replacement', pg_temp.uid('DEMO QC Sales') FROM document_number LIMIT 1$q$, 'send rejected bars back');
SELECT pg_temp.refused('Q07', 'Sales cannot attach an MTC (mtc.attach)',
  $q$INSERT INTO mtc_document (company_id, heat_no, file_name, content_type, content, uploaded_by) VALUES (1, 'H1', 'm.pdf', 'application/pdf', '\x255044462d'::bytea, pg_temp.uid('DEMO QC Sales'))$q$, 'attach an MTC');
SELECT pg_temp.refused('N08', 'Sales cannot ask for a GRN reversal (grn.reversal.request)',
  $q$INSERT INTO grn_reversal (company_id, grn_id, reason, requested_by) VALUES (1, pg_temp.g('DEMO Q1'), 'DEMO', pg_temp.uid('DEMO QC Sales'))$q$, 'ask for a GRN to be reversed');
SELECT pg_temp.act('DEMO QC Stores');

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
