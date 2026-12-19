-- Tests for db/schema/026_quotation.sql (Phase 4a1) — the quotation. Rules E01–E09, E11–E13, E15, S03, S06, and the
-- design points QM-ALLOW, QM-MG, QM-CUT, QM-STRUCT. Invented demo data only; everything is rolled back.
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

INSERT INTO app_user (full_name) VALUES ('DEMO QT Owner'), ('DEMO QT Sales'), ('DEMO QT Stores'), ('DEMO QT Purchase');
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO QT Owner' THEN 'owner' WHEN 'DEMO QT Sales' THEN 'sales' WHEN 'DEMO QT Purchase' THEN 'purchase' ELSE 'stores_dispatch' END WHERE u.full_name LIKE 'DEMO QT %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('DEMO QT Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO QT Owner'), now() FROM hsn_code WHERE code = '7228';
INSERT INTO grade (code, material_code, description) VALUES ('P20', 'TOOL', 'DEMO Plastic mould'), ('EN31', 'ALLOY', 'DEMO Bearing'), ('E250', 'MILD', 'DEMO Structural');
CREATE FUNCTION pg_temp.g(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grade WHERE code = c $$;
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT pg_temp.g('EN31'), 'ROUND', 50, id FROM hsn_code WHERE code = '7228';
INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, hsn_id) SELECT pg_temp.g('P20'), 'FLAT', 102, 52, id FROM hsn_code WHERE code = '7228';
INSERT INTO product (grade_id, shape_code, height_mm, kg_per_m, hsn_id) SELECT pg_temp.g('E250'), 'CHANNEL', 100, 9.560, id FROM hsn_code WHERE code = '7228';
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO QT Mumbai Tools', true, '27'), ('DEMO QT Gujarat Dies', true, '24');
CREATE FUNCTION pg_temp.c(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer WHERE legal_name = n $$;
INSERT INTO prospect (name, created_by) VALUES ('DEMO QT New Moulds', pg_temp.uid('DEMO QT Sales'));
UPDATE sales_settings SET allow_width_mm = 4, allow_length_mm = 5, allow_thick_mm = 4;
INSERT INTO mg_process (name, rate_basis, sell_rate, face_rule) VALUES ('Grind all', 'per_sq_inch', 1.25, 'all_six'), ('Grind top', 'per_sq_inch', 1.25, 'top'), ('Grind two', 'per_sq_inch', 1.25, 'top_bottom'),
  ('Grind unset', 'per_sq_inch', 1.25, NULL), ('Mill kg', 'per_kg', 12.00, NULL), ('Mill pc', 'per_piece', 45.00, NULL);
CREATE FUNCTION pg_temp.mp(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.mg_process WHERE name = n $$;
CREATE FUNCTION pg_temp.q(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.quotation WHERE internal_note = n $$;
CREATE FUNCTION pg_temp.newq(n text, cust text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO erp.quotation (company_id, customer_id, prospect_id, salesperson_id, valid_until, internal_note, created_by)
  VALUES (1, pg_temp.c(cust), CASE WHEN pg_temp.c(cust) IS NULL THEN (SELECT id FROM erp.prospect WHERE name = cust) END, pg_temp.uid('DEMO QT Sales'), erp.today_ist() + 7, n, pg_temp.uid('DEMO QT Sales')) RETURNING id $$;
-- The example of E15: P20, finish 98 × 48 × 200, 10 pieces, ₹400/kg.
CREATE FUNCTION pg_temp.mgline(q bigint, n int, p text, extra jsonb DEFAULT '{}') RETURNS erp.quotation_line LANGUAGE sql AS $$
  INSERT INTO erp.quotation_line (quotation_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis, mg, mg_process_id, light_cut, allow_width_mm, mg_rate)
  VALUES (q, n, pg_temp.g('P20'), 'FLAT', '{"width": 98, "thickness": 48, "length": 200}', 'pcs', 10, 400, 'per_kg', true, pg_temp.mp(p), coalesce((extra->>'light')::boolean, false), (extra->>'aw')::numeric, (extra->>'rate')::numeric)
  RETURNING * $$;
CREATE FUNCTION pg_temp.number(q bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.quotation SET status = 'prepared', number = n.formatted, document_number_id = n.id, prepared_at = now()
    FROM erp.next_document_number('quotation', 'quotation', erp.today_ist(), pg_temp.uid('DEMO QT Sales')) n WHERE erp.quotation.id = q $$;
CREATE FUNCTION pg_temp.send(q bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.quotation SET status = 'sent', sent_at = now(), sent_by = pg_temp.uid('DEMO QT Sales'), sent_via = 'whatsapp', sent_to = 'DEMO Buyer' WHERE id = q $$;

-- ---------- who ----------
SELECT pg_temp.act('DEMO QT Stores');
SELECT pg_temp.refused('RP', 'Stores cannot make a quotation', $q$SELECT pg_temp.newq('x', 'DEMO QT Mumbai Tools')$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO QT Purchase');
SELECT pg_temp.refused('RP', 'Purchase cannot make a quotation', $q$SELECT pg_temp.newq('x', 'DEMO QT Mumbai Tools')$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO QT Sales');

-- ---------- the basis decides the total (E08), GST one figure (E09) ----------
SELECT pg_temp.newq('A', 'DEMO QT Mumbai Tools');
SELECT pg_temp.refused('E03', 'A quotation with no line is not prepared', $q$SELECT pg_temp.number(pg_temp.q('A'))$q$, 'Add at least one line');
SELECT pg_temp.ok('E08', 'A line at ₹1,000 a piece', $q$INSERT INTO erp.quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, rate, rate_basis) VALUES (pg_temp.q('A'), 1, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 2373.17}', 2, 1000, 'per_piece')$q$);
SELECT pg_temp.eq('E08', '₹1,000 per piece × 2 = ₹2,000, plus GST = ₹2,360 (never rate × kg)', (SELECT (t.sub_total, t.gst, t.grand_total)::text FROM quotation_totals(quotation_lines_of(pg_temp.q('A')), NULL) t), '(2000.00,360.00,2360)');
SELECT pg_temp.eq('S06', 'The weight from the shape: Ø50 × 2373.17 × 2 = 73.154 kg', (SELECT weight_kg FROM quotation_line WHERE quotation_id = pg_temp.q('A')), round(pi()::numeric / 4 * 2500 * 2373.17 * 2 * 7.85 / 1000000, 3));
SELECT pg_temp.eq('E09', 'Within Maharashtra the one figure splits in two halves', (SELECT (t.cgst, t.sgst, t.igst)::text FROM quotation q, quotation_totals(quotation_lines_of(q.id), q.inter_state) t WHERE q.id = pg_temp.q('A')), '(180.00,180.00,0.00)');
SELECT pg_temp.newq('B', 'DEMO QT Gujarat Dies'), pg_temp.newq('C', 'DEMO QT New Moulds');
SELECT pg_temp.eq('E09', 'Gujarat is IGST; a prospect without a state has no split', (SELECT string_agg(internal_note || coalesce(inter_state::text, 'unknown'), ' ' ORDER BY internal_note) FROM quotation), 'Afalse Btrue Cunknown');
SELECT pg_temp.eq('E09', 'A size not in Products uses the settings'' 18 %', (SELECT gst_rate FROM quotation_line_fill(jsonb_populate_record(NULL::quotation_line, '{"shape_code": "ROUND", "dims": {"dia": "73", "length": "100"}, "quantity": 1, "unit": "pcs", "mg": false, "light_cut": false}'), (SELECT q FROM quotation q WHERE q.id = pg_temp.q('A')))), 18.00);
SELECT pg_temp.eq('E08', 'Per metre: 3 pieces × 2 m × ₹50 = ₹300', (SELECT material_amount FROM quotation_line_fill(jsonb_populate_record(NULL::quotation_line, jsonb_build_object('grade_id', pg_temp.g('EN31'), 'shape_code', 'ROUND', 'dims', '{"dia": 50, "length": 2000}'::jsonb, 'quantity', 3, 'unit', 'pcs', 'rate', 50, 'rate_basis', 'per_metre')), (SELECT q FROM quotation q WHERE q.id = pg_temp.q('A')))), 300.00);

-- ---------- M&G (E15) and the allowance ----------
SELECT pg_temp.eq('E15', 'The example: finish 98 × 48 × 200 gives rough 102 × 52 × 205', (SELECT rough_dims FROM pg_temp.mgline(pg_temp.q('B'), 1, 'Mill pc')), '{"width": 102, "thickness": 52, "length": 205}'::jsonb);
SELECT pg_temp.eq('E15', 'The weight is on the rough size: 85.355 kg', (SELECT weight_kg FROM quotation_line WHERE quotation_id = pg_temp.q('B')), round(102 * 52 * 205 * 7.85 / 1000000 * 10, 3));
SELECT pg_temp.eq('E15', '₹45 a piece × 10 = ₹450', (SELECT mg_amount FROM quotation_line WHERE quotation_id = pg_temp.q('B')), 450.00);
SELECT pg_temp.eq('QM-MG', 'The rough size found its product in stock', (SELECT product_label(product_id) FROM quotation_line WHERE quotation_id = pg_temp.q('B')), 'P20 Flat 102 × 52');
SELECT pg_temp.eq('QM-MG', 'Per square inch, all six faces, on the FINISH size', (SELECT mg_per_piece FROM pg_temp.mgline(pg_temp.q('B'), 2, 'Grind all')), round(1.25 * 2 * (98 * 200 + 98 * 48 + 200 * 48) / 645.16, 2));
SELECT pg_temp.eq('QM-MG', 'Per square inch, top only', (SELECT mg_per_piece FROM pg_temp.mgline(pg_temp.q('B'), 3, 'Grind top')), round(1.25 * 98 * 200 / 645.16, 2));
SELECT pg_temp.eq('QM-MG', 'Per square inch, top and bottom', (SELECT mg_per_piece FROM pg_temp.mgline(pg_temp.q('B'), 4, 'Grind two')), round(1.25 * 2 * 98 * 200 / 645.16, 2));
SELECT pg_temp.eq('QM-MG', 'Per kg × the weight of one piece (8.535 kg)', (SELECT mg_per_piece FROM pg_temp.mgline(pg_temp.q('B'), 5, 'Mill kg')), round(12 * 8.535, 2));
SELECT pg_temp.eq('S03', 'Light cut: rough size = finish size', (SELECT rough_dims = dims FROM pg_temp.mgline(pg_temp.q('B'), 6, 'Mill pc', '{"light": true}')), true);
SELECT pg_temp.eq('QM-ALLOW', 'The line''s own allowance wins', (SELECT rough_dims->>'width' FROM pg_temp.mgline(pg_temp.q('B'), 7, 'Mill pc', '{"aw": 10}')), '108.00');
SELECT pg_temp.act('DEMO QT Owner');
INSERT INTO customer_sales_terms (customer_id, allow_width_mm) VALUES (pg_temp.c('DEMO QT Gujarat Dies'), 6);
INSERT INTO customer_mg_rate (customer_id, process_id, rate) VALUES (pg_temp.c('DEMO QT Gujarat Dies'), pg_temp.mp('Mill pc'), 40);
SELECT pg_temp.act('DEMO QT Sales');
SELECT pg_temp.eq('QM-ALLOW', 'The customer''s allowance before the company''s; an empty box falls through', (SELECT (rough_dims->>'width')::numeric || ' ' || (rough_dims->>'length')::numeric FROM pg_temp.mgline(pg_temp.q('B'), 8, 'Mill pc')), '104.00 205.00');
SELECT pg_temp.eq('E15', 'The customer''s own M&G rate before the process''s rate', (SELECT mg_rate FROM quotation_line WHERE quotation_id = pg_temp.q('B') AND line_no = 8), 40.00);
UPDATE quotation SET allow_width_mm = 8 WHERE id = pg_temp.q('B');
SELECT pg_temp.eq('QM-ALLOW', 'The quotation''s allowance before the customer''s', (SELECT (rough_dims->>'width')::numeric FROM pg_temp.mgline(pg_temp.q('B'), 9, 'Mill pc')), 106.00);
SELECT pg_temp.refused('E15', 'No machining on a round', $q$INSERT INTO erp.quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, mg) VALUES (pg_temp.q('B'), 20, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 100}', 1, true)$q$, 'No machining or grinding on a round bar');
SELECT pg_temp.refused('QM-STRUCT', 'No machining on a structural section', $q$INSERT INTO erp.quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, mg) VALUES (pg_temp.q('B'), 20, pg_temp.g('E250'), 'CHANNEL', '{"height": 100, "length": 6000}', 1, true)$q$, 'No machining or grinding');
SELECT pg_temp.eq('QM-STRUCT', 'Channel: 9.560 kg/m × 6 m × 2 = 114.720 kg, from Products', (SELECT weight_kg FROM quotation_line_fill(jsonb_populate_record(NULL::quotation_line, jsonb_build_object('grade_id', pg_temp.g('E250'), 'shape_code', 'CHANNEL', 'dims', '{"height": 100, "length": 6000}'::jsonb, 'quantity', 2, 'unit', 'pcs')), (SELECT q FROM quotation q WHERE q.id = pg_temp.q('B')))), 114.720);
SELECT pg_temp.mgline(pg_temp.q('B'), 10, 'Grind unset');
SELECT pg_temp.refused('QM-MG', 'A per-square-inch rate whose faces are not chosen blocks the quotation', $q$SELECT pg_temp.number(pg_temp.q('B'))$q$, 'Line 10: Face rule not set for Grind unset');
DELETE FROM quotation_line WHERE quotation_id = pg_temp.q('B') AND line_no = 10;

-- ---------- cutting (QM-CUT) ----------
CREATE FUNCTION pg_temp.cut(b text, r numeric, n int) RETURNS numeric LANGUAGE sql AS $$
  SELECT cut_amount FROM erp.quotation_line_fill(jsonb_populate_record(NULL::erp.quotation_line, jsonb_build_object('grade_id', pg_temp.g('EN31'), 'shape_code', 'ROUND', 'dims', '{"dia": 50, "length": 100}'::jsonb, 'quantity', 4, 'unit', 'pcs', 'cut_basis', b, 'cut_rate', r, 'cut_count', n)),
    (SELECT q FROM erp.quotation q WHERE q.id = pg_temp.q('A'))) $$;
SELECT pg_temp.eq('QM-CUT', '₹20 × 6 cuts, ₹15 × 4 pieces, ₹250 lump sum', pg_temp.cut('per_cut', 20, 6)::text || ' ' || pg_temp.cut('per_piece', 15, NULL) || ' ' || pg_temp.cut('lump_sum', 250, NULL), '120.00 60.00 250.00');

-- ---------- number, sending, low margin ----------
SELECT pg_temp.ok('E04', 'Prepared: it gets its number', $q$SELECT pg_temp.number(pg_temp.q('A'))$q$);
SELECT pg_temp.eq('E04', 'QT/…/0001', (SELECT number FROM quotation WHERE id = pg_temp.q('A')), 'QT/' || financial_year_label(today_ist()) || '/0001');
SELECT pg_temp.refused('E04', 'The number never changes', $q$UPDATE erp.quotation SET number = 'QT/26-27/0099' WHERE id = pg_temp.q('A')$q$, 'keeps its number');
SELECT pg_temp.eq('E04', 'The series starts again on 1 April', (SELECT formatted FROM next_document_number('quotation', 'quotation', DATE '2027-04-01', NULL)), 'QT/27-28/0001');
SELECT pg_temp.refused('E06', 'Nothing is sent without saying how and to whom', $q$UPDATE erp.quotation SET status = 'sent' WHERE id = pg_temp.q('A')$q$, 'quotation_sent');
SELECT pg_temp.ok('E13', 'Terms with a confidential word are saved', $q$UPDATE erp.quotation SET other_terms = 'DEMO rate includes our Margin of 5' WHERE id = pg_temp.q('A')$q$);
SELECT pg_temp.refused('E13', 'but not sent', $q$SELECT pg_temp.send(pg_temp.q('A'))$q$, 'confidential words (margin)');
SELECT pg_temp.refused('E13', 'Sales cannot let it through', $q$UPDATE erp.quotation SET words_allowed_by = pg_temp.uid('DEMO QT Sales'), words_allowed_reason = 'DEMO' WHERE id = pg_temp.q('A')$q$, 'Only an Owner');
SELECT pg_temp.refused('E13', 'nor in an Owner''s name', $q$UPDATE erp.quotation SET words_allowed_by = pg_temp.uid('DEMO QT Owner'), words_allowed_reason = 'DEMO' WHERE id = pg_temp.q('A')$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO QT Owner');
SELECT pg_temp.ok('E13', 'An Owner lets it through with a reason', $q$UPDATE erp.quotation SET words_allowed_by = pg_temp.uid('DEMO QT Owner'), words_allowed_reason = 'DEMO agreed' WHERE id = pg_temp.q('A')$q$);
SELECT pg_temp.act('DEMO QT Sales');
UPDATE quotation_line SET note = 'DEMO' WHERE quotation_id = pg_temp.q('A');
SELECT pg_temp.eq('E13', 'A change afterwards asks again', (SELECT words_allowed_by FROM quotation WHERE id = pg_temp.q('A')), NULL::bigint);
UPDATE quotation SET other_terms = 'DEMO marginal notes are fine' WHERE id = pg_temp.q('A');
SELECT pg_temp.eq('E13', 'Only whole words count', quotation_confidential(pg_temp.q('A')), '{}'::text[]);
SELECT pg_temp.ok('E12', 'A line with no cost is still sent', $q$SELECT pg_temp.send(pg_temp.q('A'))$q$);
SELECT pg_temp.eq('E12', 'and the Owners get an alert', (SELECT message LIKE '%was sent with a low margin — line 1: no cost.' FROM owner_alert WHERE kind = 'low_margin' AND ref_id = pg_temp.q('A')), true);
SELECT pg_temp.eq('CR', 'Sending makes two follow-ups: 2 working days later, and the day before it expires', (SELECT string_agg(follow_up_on::text, ' ' ORDER BY id) FROM crm_activity WHERE quotation_id = pg_temp.q('A')), add_working_days(today_ist(), 2) || ' ' || today_ist() + 6);

-- ---------- revisions (E06) ----------
SELECT pg_temp.refused('E06', 'A sent quotation''s terms never change', $q$UPDATE erp.quotation SET payment_terms = 'DEMO 90 days' WHERE id = pg_temp.q('A')$q$, 'make a revision');
SELECT pg_temp.refused('E05', 'Extending the validity needs a revision', $q$UPDATE erp.quotation SET valid_until = valid_until + 10 WHERE id = pg_temp.q('A')$q$, 'make a revision');
SELECT pg_temp.refused('E06', 'nor its lines', $q$UPDATE erp.quotation_line SET rate = 1 WHERE quotation_id = pg_temp.q('A')$q$, 'make a revision');
SELECT pg_temp.refused('E06', 'No revision without keeping the earlier version', $q$UPDATE erp.quotation SET status = 'prepared', revision = 1 WHERE id = pg_temp.q('A')$q$, 'keeps the earlier version');
SELECT pg_temp.refused('E06', 'A revision needs a reason', $q$INSERT INTO erp.quotation_revision (quotation_id, revision, snapshot, reason) VALUES (pg_temp.q('A'), 0, '{}', ' ')$q$, 'reason_check');
SELECT pg_temp.ok('E06', 'R1: the earlier version is kept, then the rate changes', $q$INSERT INTO erp.quotation_revision (quotation_id, revision, snapshot, reason, created_by) VALUES (pg_temp.q('A'), 0, '{"fake": true}', 'DEMO customer asked', pg_temp.uid('DEMO QT Sales'));
  UPDATE erp.quotation SET status = 'prepared', revision = 1 WHERE id = pg_temp.q('A'); UPDATE erp.quotation_line SET rate = 900 WHERE quotation_id = pg_temp.q('A')$q$);
SELECT pg_temp.eq('E06', 'The kept version still says ₹1,000; the new one ₹900', (SELECT (snapshot#>>'{lines,0,rate}') || ' ' || (snapshot#>>'{totals,grandTotal}') FROM quotation_revision WHERE quotation_id = pg_temp.q('A')) || ' ' || (SELECT rate FROM quotation_line WHERE quotation_id = pg_temp.q('A')), '1000.00 2360 900.00');
SELECT pg_temp.refused('E06', 'A kept version is never changed', $q$UPDATE erp.quotation_revision SET reason = 'x'$q$, 'never changed');
SELECT pg_temp.eq('CR', 'The old follow-ups are closed', (SELECT count(*) FROM crm_activity WHERE quotation_id = pg_temp.q('A') AND follow_up_done_at IS NULL), 0::bigint);
SELECT pg_temp.send(pg_temp.q('A'));
SELECT pg_temp.refused('E01', 'Accepted needs who accepted', $q$UPDATE erp.quotation SET status = 'accepted', accepted_on = erp.today_ist() WHERE id = pg_temp.q('A')$q$, 'quotation_accepted');
SELECT pg_temp.ok('E01', 'Accepted, with the customer''s PO reference', $q$UPDATE erp.quotation SET status = 'accepted', accepted_on = erp.today_ist(), accepted_by_name = 'DEMO Buyer', customer_po_ref = 'DEMO PO 12' WHERE id = pg_temp.q('A')$q$);
SELECT pg_temp.refused('E06', 'An accepted quotation never changes', $q$UPDATE erp.quotation SET internal_note = 'x' WHERE id = pg_temp.q('A')$q$, 'never changes');
SELECT pg_temp.refused('E04', 'A quotation is never deleted', $q$DELETE FROM erp.quotation WHERE id = pg_temp.q('B')$q$, 'never deleted');

-- ---------- validity (E05), enquiry (E01) ----------
UPDATE quotation SET valid_until = today_ist() - 1 WHERE id = pg_temp.q('B');
SELECT pg_temp.refused('E05', 'A quotation whose validity has passed is not sent out', $q$SELECT pg_temp.number(pg_temp.q('B'))$q$, 'validity date has passed');
INSERT INTO enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c('DEMO QT Mumbai Tools'), list_entry_id('enquiry_source', 'Phone'), pg_temp.uid('DEMO QT Sales'), 'DEMO QT E', pg_temp.uid('DEMO QT Sales'));
SELECT pg_temp.refused('E01', 'Another customer''s enquiry is refused', $q$UPDATE erp.quotation SET enquiry_id = (SELECT id FROM erp.enquiry WHERE items = 'DEMO QT E') WHERE id = pg_temp.q('B')$q$, 'another customer');
SELECT pg_temp.newq('D', 'DEMO QT Mumbai Tools');
UPDATE quotation SET enquiry_id = (SELECT id FROM enquiry WHERE items = 'DEMO QT E') WHERE id = pg_temp.q('D');
INSERT INTO quotation_line (quotation_id, line_no, grade_id, shape_code, dims, unit, quantity, rate) VALUES (pg_temp.q('D'), 1, pg_temp.g('EN31'), 'ROUND', '{"dia": 50}', 'kg', 250.5, 100);
SELECT pg_temp.eq('S06', 'Quoted in kg: 250.500 kg, no length needed', (SELECT weight_kg FROM quotation_line WHERE quotation_id = pg_temp.q('D')), 250.500);
SELECT pg_temp.number(pg_temp.q('D')); SELECT pg_temp.send(pg_temp.q('D'));
SELECT pg_temp.eq('E01', 'Sending makes the enquiry Quoted', (SELECT status FROM enquiry WHERE items = 'DEMO QT E'), 'quoted');
SELECT pg_temp.refused('CR', 'Lost needs a reason', $q$UPDATE erp.quotation SET status = 'lost' WHERE id = pg_temp.q('D')$q$, 'quotation_lost');
SELECT pg_temp.ok('CR', 'Lost with its reason', $q$UPDATE erp.quotation SET status = 'lost', lost_reason_id = erp.list_entry_id('lost_reason', 'Price'), competitor_rate = 95 WHERE id = pg_temp.q('D')$q$);
SELECT pg_temp.eq('E01', 'The enquiry is lost with it, with the same reason and rate', (SELECT status || ' ' || competitor_rate FROM enquiry WHERE items = 'DEMO QT E'), 'lost 95.00');

-- ---------- cost (E12): the last purchase order when nothing is in stock ----------
SELECT pg_temp.eq('E12', 'No stock, no order: no cost', (SELECT source FROM product_cost_per_kg((SELECT id FROM product WHERE shape_code = 'ROUND'))), 'none');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '026 quotation tests failed'; END IF; END $$;
ROLLBACK;
