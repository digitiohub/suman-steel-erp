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

-- ---------- P01 / Q01 (owner, 13 Nov 2026): bar numbers YYMMDD + a daily serial, never cut, never given twice ----------
SELECT pg_temp.eq('P01', 'The 1st bar of 13 Nov 2026 is 261113001', bar_number_text(DATE '2026-11-13', 1), '261113001');
SELECT pg_temp.eq('P01', 'The serial grows to 4 digits after 999, never cut: 999 → 261113999, 1000 → 2611131000', bar_number_text(DATE '2026-11-13', 999) || ' ' || bar_number_text(DATE '2026-11-13', 1000), '261113999 2611131000');
SELECT pg_temp.refused('P01', 'A bar number is never made by hand (only from the day''s counter)',
  $q$INSERT INTO bar_number (number, day, serial, opening_batch_id) VALUES ('261113001', DATE '2026-11-13', 1, NULL)$q$, '');

-- ---------- N01, N03: an open GRN; bars numbered as they are added ----------
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('N01', 'A GRN starts as a draft without a number',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, status, created_by) VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-13', 'posted', pg_temp.uid('DEMO GRN Stores'))$q$, 'starts as a draft');
SELECT pg_temp.refused('N03', 'Receiving without an order needs a reason',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, created_by) VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-13', true, pg_temp.uid('DEMO GRN Stores'))$q$, 'grn_no_po_reason_given');
SELECT pg_temp.ok('N01', 'Stores opens two GRNs at once (two vendors'' trucks), each with one line',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, without_po, no_po_reason, note, created_by)
       VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-11-13', true, 'DEMO urgent', 'DEMO G1', pg_temp.uid('DEMO GRN Stores')),
              (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 2', DATE '2026-11-13', true, 'DEMO urgent', 'DEMO G2', pg_temp.uid('DEMO GRN Stores'));
     INSERT INTO grn_line (grn_id, line_no, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg)
       VALUES (pg_temp.g('DEMO G1'), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 250.000, 251.000),
              (pg_temp.g('DEMO G2'), 1, pg_temp.p('EN31 Round Ø50'), 'kg', 'per_kg', 95.50, 'main', 'length', 84.770, 84.770)$q$);
CREATE FUNCTION pg_temp.bar(g text, len numeric, section jsonb DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n text; lid bigint;
BEGIN
  SELECT id INTO lid FROM erp.grn_line WHERE grn_id = pg_temp.g(g);
  n := erp.issue_bar_number(DATE '2026-11-13', pg_temp.uid('DEMO GRN Stores'), pg_temp.g(g), NULL);
  INSERT INTO erp.grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, section, rack_id)
  VALUES (lid, (SELECT coalesce(max(seq), 0) + 1 FROM erp.grn_piece WHERE grn_line_id = lid), n, 1, len, section, pg_temp.r('W-A/R01/C1'));
  RETURN n;
END $$;
SELECT pg_temp.eq('Q01', 'Bars measured in any order on two open GRNs share one counter: G1, G2, G1, G1 → 001, 002, 003, 004',
  pg_temp.bar('DEMO G1', 5500) || ' ' || pg_temp.bar('DEMO G2', 5500) || ' ' || pg_temp.bar('DEMO G1', 5500) || ' ' || pg_temp.bar('DEMO G1', 5300),
  '261113001 261113002 261113003 261113004');
SELECT pg_temp.refused('P01', 'A bar number belongs to the GRN it was given on: another GRN cannot use it',
  $q$INSERT INTO grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id) SELECT id, 9, '261113001', 1, 5500, pg_temp.r('W-A/R01/C1') FROM grn_line WHERE grn_id = pg_temp.g('DEMO G2')$q$, 'not given on this GRN');
SELECT pg_temp.refused('P01', 'A bar keeps its number', $q$UPDATE grn_piece SET bar_number = '261113002' WHERE bar_number = '261113003'$q$, 'keeps its number');
SELECT pg_temp.ok('P01', 'A bar removed from the draft keeps its number as void, with the reason',
  $q$SELECT set_config('erp.reason', 'DEMO measured twice', true); DELETE FROM grn_piece WHERE bar_number = '261113003'; SELECT set_config('erp.reason', '', true)$q$);
SELECT pg_temp.eq('P01', 'Bar 261113003 is void (gaps are allowed) and is never given again',
  (SELECT status || ': ' || void_reason FROM bar_number WHERE number = '261113003') || ' / next ' || pg_temp.bar('DEMO G1', 5300), 'void: DEMO measured twice / next 261113005');
SELECT pg_temp.refused('P01', 'A void number is never brought back', $q$UPDATE bar_number SET status = 'open', void_reason = NULL, voided_at = NULL WHERE number = '261113003'$q$, 'stays void');
SELECT pg_temp.refused('P01', 'The day''s counter never goes back', $q$UPDATE bar_number_day SET last_serial = 1 WHERE day = DATE '2026-11-13'$q$, 'never goes back');
SELECT pg_temp.refused('P01', 'A bar number is never deleted', $q$DELETE FROM bar_number WHERE number = '261113003'$q$, 'never deleted');
SELECT pg_temp.ok('Q01', 'Stores removes bar 005 again (G1 keeps 001, 004 and a new 006 of 5300 mm)',
  $q$DELETE FROM grn_piece WHERE bar_number = '261113005'; SELECT pg_temp.bar('DEMO G1', 5300)$q$);

-- ---------- Q03 (owner, 13 Nov 2026): the calculated weight from the ACTUAL sizes ----------
SELECT pg_temp.eq('Q03', 'A bar of Ø50 × 1000 mm weighs 15.413 kg; the same bar measured Ø51 weighs 16.036 kg (the product stays Ø50)',
  piece_calc_weight_kg(pg_temp.p('EN31 Round Ø50'), 1, 1000, NULL) || ' / ' || piece_calc_weight_kg(pg_temp.p('EN31 Round Ø50'), 1, 1000, NULL, '{"dia": "51"}'), '15.413 / 16.036');
SELECT pg_temp.refused('Q03', 'A round bar has no width as its actual size',
  $q$UPDATE grn_piece SET section = '{"width": "51"}' WHERE bar_number = '261113001'$q$, 'has no width');
SELECT pg_temp.ok('Q03', 'Bar 001 measured at Ø51 is kept as its actual size', $q$UPDATE grn_piece SET section = '{"dia": "51"}' WHERE bar_number = '261113001'$q$);
SELECT pg_temp.eq('Q04', 'The weighed 250 kg is split over the bars in proportion to their calculated weight (Ø51 bar heavier) and adds up exactly',
  (SELECT string_agg(weight_kg::text, ' ' ORDER BY piece_id) || ' = ' || sum(weight_kg) FROM grn_piece_weights((SELECT id FROM grn_line WHERE grn_id = pg_temp.g('DEMO G1')))), '87.645 81.178 81.177 = 250.000');

-- ---------- N03: receiving without an order needs an Owner's approval ----------
SELECT pg_temp.eq('N03', 'Posting waits for the Owner''s approval to receive without an order',
  grn_problems(pg_temp.g('DEMO G1')), ARRAY['Receiving without a purchase order needs an Owner''s approval first (N03).']);
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.ok('N03', 'The Owner approves the version he reviewed (both GRNs)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     SELECT require_reviewed('grn', pg_temp.g('DEMO G2'), review_version('grn', pg_temp.g('DEMO G2')));
     UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO GRN Owner'), no_po_approved_at = now(), no_po_approved_version = grn_content_version(id) WHERE note IN ('DEMO G1', 'DEMO G2')$q$);
SELECT pg_temp.refused('N03', 'An approval is given only on the GRN as it is (its content version)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET no_po_approved_at = now(), no_po_approved_version = 'an older version' WHERE note = 'DEMO G1'$q$, 'as it is now');

-- ---------- Q05 (owner, 13 Nov 2026): three weights, two checks, levels ----------
SELECT pg_temp.eq('Q05', 'G1: weighed 250 vs the vendor''s 251 (−0.40%) and vs the calculated 251.581 (−0.63%): within both tolerances',
  (SELECT vendor_diff_pct || ' ' || calc || ' ' || calc_diff_pct || ' ' || level FROM grn_weight_check(pg_temp.g('DEMO G1'))), '-0.40 251.581 -0.63 ok');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.ok('Q05', 'Weighed 270 kg instead', $q$UPDATE grn_line SET actual_weight_kg = 270.000 WHERE grn_id = pg_temp.g('DEMO G1')$q$);
SELECT pg_temp.eq('Q05', '+7.57% vs the vendor, +7.32% vs calculated: above the 5% upper limit — an Owner approves (level "limit")',
  (SELECT vendor_diff_pct || ' ' || calc_diff_pct || ' ' || level FROM grn_weight_check(pg_temp.g('DEMO G1'))) || ' / ' || (SELECT weight FROM grn_needs(pg_temp.g('DEMO G1'))), '7.57 7.32 limit / limit');
SELECT pg_temp.ok('Q05', 'Stores weighs again: 251 kg, the challan says 245 kg', $q$UPDATE grn_line SET actual_weight_kg = 251.000, vendor_weight_kg = 245.000 WHERE grn_id = pg_temp.g('DEMO G1')$q$);
SELECT pg_temp.eq('Q05', 'Now: +2.45% vs the vendor (above 2%), within the 5% limit → level "difference"',
  (SELECT vendor_diff_pct || ' ' || level FROM grn_weight_check(pg_temp.g('DEMO G1'))), '2.45 difference');
SELECT pg_temp.refused('Q05', 'A difference is not covered without the weighbridge photo',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET weight_approval = 'approved', weight_level = 'difference', weight_approved_by = pg_temp.uid('DEMO GRN Stores'), weight_approved_at = now(), weight_note = 'DEMO wet bars', weight_approved_version = grn_content_version(id) WHERE note = 'DEMO G1'$q$, 'weighbridge photo');
SELECT pg_temp.ok('Q05', 'Stores attaches the photo', $q$INSERT INTO grn_document (grn_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.g('DEMO G1'), 'wb.png', 'image/png', '\x89504e470d0a1a0a00'::bytea, pg_temp.uid('DEMO GRN Stores'))$q$);
SELECT pg_temp.refused('Q05', 'A difference is never covered without a reason',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET weight_approval = 'approved', weight_level = 'difference', weight_approved_by = pg_temp.uid('DEMO GRN Stores'), weight_approved_at = now(), weight_approved_version = grn_content_version(id) WHERE note = 'DEMO G1'$q$, 'grn_weight_reason');
SELECT pg_temp.refused('Q05', 'Stores cannot approve above the upper limit (grn.weight.review: Owners)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET weight_approval = 'approved', weight_level = 'limit', weight_approved_by = pg_temp.uid('DEMO GRN Stores'), weight_approved_at = now(), weight_note = 'DEMO', weight_approved_version = grn_content_version(id) WHERE note = 'DEMO G1'$q$, 'weight');
SELECT pg_temp.ok('Q05', 'Stores covers the difference with a reason and the photo (grn.weight.post_with_difference)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET weight_approval = 'approved', weight_level = 'difference', weight_approved_by = pg_temp.uid('DEMO GRN Stores'), weight_approved_at = now(), weight_note = 'DEMO wet bars', weight_approved_version = grn_content_version(id) WHERE note = 'DEMO G1'$q$);

-- ---------- Codex P1 (15 Nov 2026): the Owner's no-order approval covers exactly what was reviewed ----------
CREATE FUNCTION pg_temp.post_now(g text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('grn', pg_temp.g(g), erp.review_version('grn', pg_temp.g(g)));
  PERFORM set_config('erp.grn_post', pg_temp.g(g)::text, true);
  UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO GRN Stores'), posted_at = now(),
                 submitted_by = pg_temp.uid('DEMO GRN Stores'), submitted_at = now()
    FROM erp.next_document_number('grn', 'grn', DATE '2026-11-13', pg_temp.uid('DEMO GRN Stores')) n WHERE erp.grn.note = g;
END $$;
SELECT pg_temp.eq('N03', 'The weights were changed after the Owner approved receiving without an order: posting waits for his approval again',
  grn_problems(pg_temp.g('DEMO G1')), ARRAY['The GRN was changed after the Owner approved receiving without an order: the Owner approves it again (N03).']);
SELECT pg_temp.refused('N03', 'The database refuses to post on the stale approval', $q$SELECT pg_temp.post_now('DEMO G1')$q$, 'changed after the Owner approved');
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.ok('N03', 'The Owner approves the GRN as it is now',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn SET no_po_approved_by = pg_temp.uid('DEMO GRN Owner'), no_po_approved_at = now(), no_po_approved_version = grn_content_version(id) WHERE note = 'DEMO G1'$q$);
SELECT pg_temp.act('DEMO GRN Stores');

-- ---------- N01, O09, Q01: posting writes the pieces with their bar numbers ----------
SELECT pg_temp.refused('Q01', 'A stock piece never appears without its posting',
  $q$INSERT INTO stock_piece (company_id, product_id, number, pieces, weight_kg, source, grn_line_id, received_on)
     SELECT 1, product_id, '261113001', 1, 1, 'grn', id, DATE '2026-11-13' FROM grn_line WHERE grn_id = pg_temp.g('DEMO G1')$q$, 'only from a posted GRN');
CREATE FUNCTION pg_temp.post(g text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('grn', pg_temp.g(g), erp.review_version('grn', pg_temp.g(g)));
  PERFORM set_config('erp.grn_post', pg_temp.g(g)::text, true);
  UPDATE erp.grn SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = pg_temp.uid('DEMO GRN Stores'), posted_at = now(),
                 submitted_by = pg_temp.uid('DEMO GRN Stores'), submitted_at = now()
    FROM erp.next_document_number('grn', 'grn', DATE '2026-11-13', pg_temp.uid('DEMO GRN Stores')) n WHERE erp.grn.note = g;
  PERFORM erp.grn_write_stock(pg_temp.g(g), pg_temp.uid('DEMO GRN Stores'), DATE '2026-11-13');
  PERFORM set_config('erp.grn_post', '', true);
END $$;
SELECT pg_temp.ok('N01', 'Posting G1: GRN/26-27/0001, its pieces numbered by their bar numbers, their movements', $q$SELECT pg_temp.post('DEMO G1')$q$);
SELECT pg_temp.eq('Q01', 'The stock pieces carry the bar numbers given at the bay; the void ones are not in stock',
  (SELECT string_agg(number, ',' ORDER BY number) FROM stock_piece WHERE source = 'grn'), '261113001,261113004,261113006');
SELECT pg_temp.eq('P01', 'Their numbers are now "stock"; 003 and 005 stay void',
  (SELECT string_agg(number || ':' || status, ',' ORDER BY number) FROM bar_number WHERE grn_id = pg_temp.g('DEMO G1')), '261113001:stock,261113003:void,261113004:stock,261113005:void,261113006:stock');
SELECT pg_temp.eq('Q03', 'The Ø51 bar keeps its actual size on the stock piece', (SELECT section->>'dia' FROM stock_piece WHERE number = '261113001'), '51');
SELECT pg_temp.eq('Q05', 'The line posted with a difference waits for the Owner''s review', (SELECT weight_review FROM grn_line WHERE grn_id = pg_temp.g('DEMO G1')), 'pending');
SELECT pg_temp.refused('Q05', 'Stores cannot mark the difference (grn.weight.review: Owners)',
  $q$UPDATE grn_line SET weight_review = 'accepted', weight_reviewed_by = pg_temp.uid('DEMO GRN Stores'), weight_reviewed_at = now() WHERE grn_id = pg_temp.g('DEMO G1')$q$, 'weight difference');
SELECT pg_temp.act('DEMO GRN Owner');
SELECT pg_temp.refused('Q05', 'A claim needs a note (for the purchase bill, D03)',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn_line SET weight_review = 'claim', weight_reviewed_by = pg_temp.uid('DEMO GRN Owner'), weight_reviewed_at = now() WHERE grn_id = pg_temp.g('DEMO G1')$q$, 'grn_line_claim_note');
SELECT pg_temp.refused('Q05', 'The Owner''s review says which version of the GRN was reviewed',
  $q$UPDATE grn_line SET weight_review = 'claim', weight_review_note = 'DEMO claim 6 kg short', weight_reviewed_by = pg_temp.uid('DEMO GRN Owner'), weight_reviewed_at = now() WHERE grn_id = pg_temp.g('DEMO G1')$q$, 'which version was reviewed');
SELECT pg_temp.ok('Q05', 'The Owner marks it Claim from vendor, with a note',
  $q$SELECT require_reviewed('grn', pg_temp.g('DEMO G1'), review_version('grn', pg_temp.g('DEMO G1')));
     UPDATE grn_line SET weight_review = 'claim', weight_review_note = 'DEMO claim 6 kg short', weight_reviewed_by = pg_temp.uid('DEMO GRN Owner'), weight_reviewed_at = now() WHERE grn_id = pg_temp.g('DEMO G1')$q$);
SELECT pg_temp.refused('Q05', 'The review is given once', $q$UPDATE grn_line SET weight_review = 'accepted', weight_review_note = NULL WHERE grn_id = pg_temp.g('DEMO G1')$q$, '');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.eq('N09', 'Stock value at the rate on its basis: 251 kg × ₹95.50', (SELECT sum(value) FROM stock_piece WHERE source = 'grn'), 23970.50::numeric);
SELECT pg_temp.eq('RP04', 'The balance is the sum of the movements: 3 pieces, 251.000 kg in Main stock',
  (SELECT sum(pieces) || ' pcs ' || sum(weight_kg) || ' kg ' || string_agg(DISTINCT location, ',') FROM stock_balance), '3 pcs 251.000 kg main');
SELECT pg_temp.refused('N08', 'A posted GRN never changes', $q$UPDATE grn SET note = 'DEMO changed' WHERE note = 'DEMO G1'$q$, 'never changes');
SELECT pg_temp.refused('N08', 'A posted GRN''s bars never change', $q$UPDATE grn_piece SET length_mm = 1 WHERE bar_number = '261113001'$q$, 'only while it is a draft');
SELECT pg_temp.refused('N08', 'A posted GRN is never deleted', $q$DELETE FROM grn WHERE note = 'DEMO G1'$q$, 'never deleted');
SELECT pg_temp.refused('RP04', 'A stock movement is never changed', $q$UPDATE stock_movement SET weight_kg = 1$q$, 'permanent');
SELECT pg_temp.refused('RP04', 'A stock movement is never deleted', $q$DELETE FROM stock_movement$q$, 'permanent');
SELECT pg_temp.refused('RP04', 'A movement is written only by the document that causes it',
  $q$INSERT INTO stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, grn_id) SELECT id, 'receipt', DATE '2026-11-13', 1, 1, 'main', pg_temp.r('W-A/R01/C1'), pg_temp.g('DEMO G1') FROM stock_piece LIMIT 1$q$, 'only by the document');
SELECT pg_temp.refused('Q01', 'A stock piece''s record never changes', $q$UPDATE stock_piece SET weight_kg = 1$q$, 'never changes');
SELECT pg_temp.refused('Q11', 'A rack is deactivated only with a reason', $q$UPDATE rack SET is_active = false WHERE code = 'W-A/R01/C1'$q$, 'rack_reason');

-- ---------- P01: a cancelled draft voids its numbers ----------
SELECT pg_temp.ok('P01', 'G2 is cancelled with a reason', $q$UPDATE grn SET status = 'cancelled', status_reason = 'DEMO truck went back' WHERE note = 'DEMO G2'$q$);
SELECT pg_temp.eq('P01', 'Its bar 002 is void with the reason', (SELECT status || ': ' || void_reason FROM bar_number WHERE number = '261113002'), 'void: GRN cancelled: DEMO truck went back');

-- ---------- N02: the same challan once per financial year ----------
SELECT pg_temp.refused('N02', 'The same vendor + challan (spaces and capitals ignored) is refused in the same financial year',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by, note) VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'demo ch1', DATE '2026-11-10', pg_temp.uid('DEMO GRN Stores'), 'DEMO G3')$q$, 'grn_challan_fy_uq');
SELECT pg_temp.ok('N02', 'The same challan dated in an earlier financial year is allowed (the screen warns)',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by, note) VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 1', DATE '2026-03-20', pg_temp.uid('DEMO GRN Stores'), 'DEMO G3')$q$);
SELECT pg_temp.refused('N01', 'A challan dated after the GRN is refused',
  $q$INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, created_by) VALUES (1, DATE '2026-11-13', pg_temp.v('DEMO GRN Mumbai Alloys'), 'DEMO CH 9', DATE '2026-11-14', pg_temp.uid('DEMO GRN Stores'))$q$, 'grn_challan_not_after');

-- ---------- N11 (owner, 13 Nov 2026): opening stock — the physical part by Stores, the value by Accounts ----------
SELECT pg_temp.act('DEMO GRN Head');
SELECT pg_temp.refused('N11', 'The Accounts head does not enter the physical opening stock (opening_stock.approve: Stores, Owners)',
  $q$INSERT INTO opening_stock_batch (company_id, created_by, note) VALUES (1, pg_temp.uid('DEMO GRN Head'), 'DEMO OB0')$q$, 'opening stock');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.ok('N11', 'Stores enters a batch of two rows, one with its old marking',
  $q$INSERT INTO opening_stock_batch (company_id, created_by, note, created_at) VALUES (1, pg_temp.uid('DEMO GRN Stores'), 'DEMO OB1', TIMESTAMPTZ '2026-11-13 10:00+05:30');
     INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, rack_id, heat_no, old_marking)
       SELECT id, 1, pg_temp.p('EN31 Round Ø50'), 1, 2500, 38.530, pg_temp.r('W-A/R01/C2'), 'DEMO-H1', 'A-117' FROM opening_stock_batch WHERE note = 'DEMO OB1';
     INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, weight_kg, rack_id)
       SELECT id, 2, pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50'), 4, 37, pg_temp.r('W-A/R01/C2') FROM opening_stock_batch WHERE note = 'DEMO OB1'$q$);
SELECT pg_temp.refused('N11', 'A ring has a fixed size: no length', $q$UPDATE opening_stock_line SET length_mm = 100 WHERE line_no = 2$q$, 'fixed size');
SELECT pg_temp.refused('N11', 'Stores does not enter the value (opening_stock.value.approve)',
  $q$INSERT INTO opening_stock_rate (batch_id, product_id, rate) SELECT id, pg_temp.p('EN31 Round Ø50'), 92.50 FROM opening_stock_batch WHERE note = 'DEMO OB1'$q$, 'value of opening stock');
SELECT pg_temp.refused('N11', 'The approval must say which version was reviewed',
  $q$SELECT set_config('erp.opening_approve', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.uid('DEMO GRN Stores'), approved_at = now() WHERE note = 'DEMO OB1'$q$, 'which version was reviewed');
SELECT pg_temp.ok('N11', 'Stores approves the physical part it reviewed: each row becomes a piece with a bar number of the entry day, "Rate pending"',
  $q$SELECT require_reviewed('opening_stock', id, review_version('opening_stock', id)) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_approve', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.uid('DEMO GRN Stores'), approved_at = now() WHERE note = 'DEMO OB1';
     SELECT opening_write_stock(id, pg_temp.uid('DEMO GRN Stores'), DATE '2026-11-13') FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_approve', '', true)$q$);
SELECT pg_temp.eq('N11', 'The opening pieces continue the day''s counter (007, 008) and keep the old marking; no value yet',
  (SELECT string_agg(number || ':' || coalesce(old_marking, '—') || ':' || coalesce(value::text, 'pending'), ',' ORDER BY number) FROM stock_piece WHERE source = 'opening'),
  '261113007:A-117:pending,261113008:—:pending');
SELECT pg_temp.act('DEMO GRN Head');
SELECT pg_temp.ok('N11', 'The Accounts head enters the rate per kg of each item',
  $q$INSERT INTO opening_stock_rate (batch_id, product_id, rate, entered_by) SELECT id, x.p, x.r, pg_temp.uid('DEMO GRN Head')
       FROM opening_stock_batch, (VALUES (pg_temp.p('EN31 Round Ø50'), 92.50), (pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50'), 110.00)) AS x(p, r) WHERE note = 'DEMO OB1'$q$);
SELECT pg_temp.refused('N11', 'A rate of 0 is refused', $q$UPDATE opening_stock_rate SET rate = 0$q$, 'opening_stock_rate_rate_check');
-- Owner, 18 Nov 2026: an optional rate on one row overrides its item's rate (older stock, another make).
SELECT pg_temp.ok('N11', 'The Accounts head gives the ring row its own rate, ₹120.00 per kg',
  $q$INSERT INTO opening_stock_line_rate (line_id, batch_id, rate, entered_by) SELECT l.id, l.batch_id, 120.00, pg_temp.uid('DEMO GRN Head')
       FROM opening_stock_line l JOIN opening_stock_batch b ON b.id = l.batch_id WHERE b.note = 'DEMO OB1' AND l.line_no = 2$q$);
SELECT pg_temp.refused('N11', 'A row rate of 0 is refused', $q$UPDATE opening_stock_line_rate SET rate = 0$q$, 'opening_stock_line_rate_rate_check');
SELECT pg_temp.act('DEMO GRN Stores');
SELECT pg_temp.refused('N11', 'Stores does not enter a row''s rate (opening_stock.value.approve)', $q$UPDATE opening_stock_line_rate SET rate = 121$q$, 'value of opening stock');
SELECT pg_temp.act('DEMO GRN Head');
SELECT pg_temp.refused('N11', 'The value approval must say which version was reviewed',
  $q$SELECT set_config('erp.opening_value', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET value_status = 'approved', value_approved_by = pg_temp.uid('DEMO GRN Head'), value_approved_at = now() WHERE note = 'DEMO OB1'$q$, 'which version was reviewed');
SELECT pg_temp.ok('N11', 'The Accounts head approves the value: every piece is valued at its row''s rate, else its item''s',
  $q$SELECT require_reviewed('opening_stock', id, review_version('opening_stock', id)) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_value', id::text, true) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     UPDATE opening_stock_batch SET value_status = 'approved', value_approved_by = pg_temp.uid('DEMO GRN Head'), value_approved_at = now() WHERE note = 'DEMO OB1';
     SELECT opening_write_value(id) FROM opening_stock_batch WHERE note = 'DEMO OB1';
     SELECT set_config('erp.opening_value', '', true)$q$);
SELECT pg_temp.eq('N11', 'Valued: 38.530 × 92.50 (item rate) and 37 × 120.00 (the row''s own rate)', (SELECT string_agg(value::text, ',' ORDER BY number) FROM stock_piece WHERE source = 'opening'), '3564.03,4440.00');
SELECT pg_temp.refused('N11', 'An approved value never changes', $q$UPDATE opening_stock_rate SET rate = 99$q$, 'until the value is approved');
SELECT pg_temp.refused('N11', 'An approved row rate never changes', $q$UPDATE opening_stock_line_rate SET rate = 99$q$, 'until the value is approved');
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
