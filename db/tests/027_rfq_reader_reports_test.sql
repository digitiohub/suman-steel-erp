-- Tests for db/schema/027_rfq_reader_reports.sql (Phase 4a2) — makes (E10), Vendor RFQ, silent customers. Invented demo data only; everything is rolled back.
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

-- Two suppliers and a broker.
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) SELECT n, ARRAY[list_entry_id('vendor_type', t)], true, '27'
  FROM (VALUES ('DEMO QT Mill A', 'Supplier'), ('DEMO QT Mill B', 'Supplier'), ('DEMO QT Broker', 'Broker'), ('DEMO QT Carrier', 'Transporter')) v(n, t);
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
SELECT pg_temp.act('DEMO QT Sales');

-- ---------- makes (E10) ----------
SELECT pg_temp.newq('M', 'DEMO QT Mumbai Tools');
INSERT INTO quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, rate, make, options)
VALUES (pg_temp.q('M'), 1, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 1000}', 2, 100, 'JSW', '[{"make": "Tata", "rate": "110"}, {"make": "Imported", "rate": "125.50"}]'),
       (pg_temp.q('M'), 2, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 500}', 1, 100, NULL, '[]');
SELECT pg_temp.eq('E10', 'Each make has its own amount, on the same weight', (SELECT string_agg(o->>'make' || ' ' || (o->>'amount'), ', ') FROM quotation_line l, jsonb_array_elements(l.options) o WHERE quotation_id = pg_temp.q('M') AND line_no = 1),
  (SELECT 'Tata ' || round(weight_kg * 110, 2) || ', Imported ' || round(weight_kg * 125.50, 2) FROM quotation_line WHERE quotation_id = pg_temp.q('M') AND line_no = 1));
SELECT pg_temp.eq('E10', 'The total counts one make per line, never the options together', (SELECT material FROM quotation_totals(quotation_lines_of(pg_temp.q('M')), false)), (SELECT sum(material_amount) FROM quotation_line WHERE quotation_id = pg_temp.q('M')));
SELECT pg_temp.refused('E10', 'At most three makes on a line', $q$UPDATE erp.quotation_line SET options = '[{"make":"a","rate":"1"},{"make":"b","rate":"1"},{"make":"c","rate":"1"}]' WHERE quotation_id = pg_temp.q('M') AND line_no = 2$q$, 'quotation_line_options_check');
UPDATE quotation_line SET options = '[{"make": "Tata", "rate": "110"}]' WHERE quotation_id = pg_temp.q('M') AND line_no = 2;
SELECT pg_temp.refused('E10', 'Every make offered has its name', $q$SELECT pg_temp.number(pg_temp.q('M'))$q$, 'Write the make of every option');
UPDATE quotation_line SET make = 'TATA' WHERE quotation_id = pg_temp.q('M') AND line_no = 2;
SELECT pg_temp.refused('E10', 'The same make is not offered twice', $q$SELECT pg_temp.number(pg_temp.q('M'))$q$, 'offered twice');
UPDATE quotation_line SET make = NULL, options = '[]' WHERE quotation_id = pg_temp.q('M') AND line_no = 2;
SELECT pg_temp.number(pg_temp.q('M'));
UPDATE quotation_line SET options = '[{"make": "our cost make", "rate": "110"}]' WHERE quotation_id = pg_temp.q('M') AND line_no = 1;
SELECT pg_temp.eq('E13', 'A confidential word in another make is found', quotation_confidential(pg_temp.q('M')), ARRAY['our cost']);
UPDATE quotation_line SET options = '[{"make": "Tata", "rate": "110"}]' WHERE quotation_id = pg_temp.q('M') AND line_no = 1;
SELECT pg_temp.send(pg_temp.q('M'));
CREATE FUNCTION pg_temp.accept(q bigint, picks jsonb) RETURNS void LANGUAGE sql AS $$ UPDATE erp.quotation SET status = 'accepted', accepted_on = erp.today_ist(), accepted_by_name = 'DEMO', accepted_makes = picks WHERE id = q $$;
SELECT pg_temp.refused('E10', 'Accepting asks which make', $q$SELECT pg_temp.accept(pg_temp.q('M'), '{}')$q$, 'choose the make');
SELECT pg_temp.refused('E10', 'A make that was not offered', $q$SELECT pg_temp.accept(pg_temp.q('M'), '{"1": 3}')$q$, 'choose the make');
SELECT pg_temp.refused('E10', 'No choice on a line with one make', $q$SELECT pg_temp.accept(pg_temp.q('M'), '{"1": 2, "2": 1}')$q$, 'only on a line offered');
SELECT pg_temp.ok('E10', 'The customer takes the second make', $q$SELECT pg_temp.accept(pg_temp.q('M'), '{"1": 2}')$q$);
SELECT pg_temp.eq('E10', 'Only the chosen make, with its rate, is carried on', (SELECT string_agg(l.make || ' ' || l.rate || ' ' || jsonb_array_length(l.options), ',') FROM unnest(quotation_lines_of(pg_temp.q('M'))) l WHERE l.line_no = 1), 'Tata 110.00 0');
SELECT pg_temp.eq('E10', 'The accepted total is that of the chosen make', (SELECT quotation_document(pg_temp.q('M'))->'totals'->>'material'), (SELECT (round(sum(weight_kg) FILTER (WHERE line_no = 1) * 110, 2) + sum(material_amount) FILTER (WHERE line_no = 2))::text FROM quotation_line WHERE quotation_id = pg_temp.q('M')));

-- ---------- Vendor RFQ ----------
INSERT INTO enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by) VALUES (1, pg_temp.c('DEMO QT Mumbai Tools'), list_entry_id('enquiry_source', 'Phone'), pg_temp.uid('DEMO QT Sales'), 'DEMO RFQ E', pg_temp.uid('DEMO QT Sales'));
CREATE FUNCTION pg_temp.newrfq() RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO erp.rfq (company_id, number, document_number_id, enquiry_id, created_by)
  SELECT 1, n.formatted, n.id, (SELECT id FROM erp.enquiry WHERE items = 'DEMO RFQ E'), erp.actor_id() FROM erp.next_document_number('vendor_rfq', 'vendor_rfq', erp.today_ist(), erp.actor_id()) n RETURNING id $$;
SELECT pg_temp.act('DEMO QT Stores');
SELECT pg_temp.refused('RP', 'Stores cannot ask vendors for rates', $q$SELECT pg_temp.newrfq()$q$, 'You do not have permission');
SELECT pg_temp.act('DEMO QT Purchase');
SELECT pg_temp.ok('RP', 'Purchase can', $q$SELECT pg_temp.newrfq()$q$);
SELECT pg_temp.eq('RFQ', 'The number is RFQ/{year}/0001', (SELECT number FROM rfq), 'RFQ/' || (SELECT label FROM financial_year WHERE today_ist() BETWEEN starts_on AND ends_on) || '/0001');
INSERT INTO rfq_line (rfq_id, line_no, grade_id, shape_code, dims, quantity) VALUES
  ((SELECT id FROM rfq), 1, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 1000}', 2), ((SELECT id FROM rfq), 2, pg_temp.g('P20'), 'FLAT', '{"width": 102, "thickness": 52, "length": 205}', 1);
CREATE FUNCTION pg_temp.rl(n int) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rfq_line WHERE line_no = n $$;
SELECT pg_temp.eq('RFQ', 'The piece is weighed as on a quotation', (SELECT piece_weight_kg FROM rfq_line WHERE line_no = 1), (SELECT piece_weight_kg FROM quotation_line WHERE quotation_id = pg_temp.q('M') AND line_no = 1));
SELECT pg_temp.refused('V05', 'A transporter is not asked for steel', $q$INSERT INTO erp.rfq_vendor (rfq_id, vendor_id) SELECT id, pg_temp.v('DEMO QT Carrier') FROM erp.rfq$q$, 'neither a supplier nor a broker');
INSERT INTO rfq_vendor (rfq_id, vendor_id) SELECT r.id, pg_temp.v(n) FROM rfq r, (VALUES ('DEMO QT Mill A'), ('DEMO QT Mill B'), ('DEMO QT Broker')) x(n);
CREATE FUNCTION pg_temp.rv(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rfq_vendor WHERE vendor_id = pg_temp.v(n) $$;
INSERT INTO delivery_point (name, freight_per_kg) VALUES ('DEMO Ex-Pune', 1.75);
CREATE FUNCTION pg_temp.reply(n text, line int, r numeric, basis text, brk numeric, dp text, until date) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO erp.rfq_reply (rfq_vendor_id, rfq_line_id, rate, rate_basis, brokerage_pct, delivery_point_id, valid_until, created_by)
  VALUES (pg_temp.rv(n), pg_temp.rl(line), r, basis, brk, (SELECT id FROM erp.delivery_point WHERE name = dp), until, erp.actor_id()) RETURNING id $$;
SELECT pg_temp.reply('DEMO QT Broker', 1, 85, 'per_kg', 1, 'DEMO Ex-Pune', today_ist() + 5);
SELECT pg_temp.reply('DEMO QT Mill A', 1, 1350, 'per_piece', NULL, 'Ex-Taloja', today_ist() + 3);
SELECT pg_temp.reply('DEMO QT Mill B', 1, 84, 'per_kg', NULL, NULL, NULL);
SELECT pg_temp.eq('RFQ', 'Landed cost = 85 + 1 % brokerage + 1.75 freight', (SELECT landed_per_kg FROM rfq_reply WHERE rfq_vendor_id = pg_temp.rv('DEMO QT Broker')), 87.60);
SELECT pg_temp.eq('RFQ', 'A rate per piece becomes per kg by the weight of the piece; freight not set is not added', (SELECT landed_per_kg::text || coalesce(freight_per_kg::text, ' no freight') FROM rfq_reply WHERE rfq_vendor_id = pg_temp.rv('DEMO QT Mill A')), (SELECT round(1350 / piece_weight_kg, 2) || ' no freight' FROM rfq_line WHERE line_no = 1));
CREATE FUNCTION pg_temp.choose(n text, why text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.rfq_line l SET chosen_reply_id = r.id, choice_reason = why, chosen_by = erp.actor_id(), chosen_at = now() FROM erp.rfq_reply r WHERE r.rfq_vendor_id = pg_temp.rv(n) AND l.id = r.rfq_line_id $$;
SELECT pg_temp.refused('RFQ', 'A reply without a validity date is not chosen', $q$SELECT pg_temp.choose('DEMO QT Mill B', NULL)$q$, 'until when the vendor holds');
SELECT pg_temp.refused('RFQ', 'Not the lowest: a reason is needed', $q$SELECT pg_temp.choose('DEMO QT Broker', ' ')$q$, 'not the lowest');
SELECT pg_temp.ok('RFQ', 'With the reason it is chosen', $q$SELECT pg_temp.choose('DEMO QT Broker', 'DEMO ready stock')$q$);
SELECT pg_temp.refused('RFQ', 'The chosen rate no longer changes', $q$UPDATE erp.rfq_reply SET rate = 80 WHERE rfq_vendor_id = pg_temp.rv('DEMO QT Broker')$q$, 'This reply is chosen');
SELECT pg_temp.refused('RFQ', 'What was asked never changes', $q$UPDATE erp.rfq_line SET quantity = 9 WHERE line_no = 1$q$, 'What was asked never changes');
SELECT pg_temp.act('DEMO QT Sales');
INSERT INTO quotation (company_id, enquiry_id, customer_id, salesperson_id, valid_until, internal_note, created_by) VALUES (1, (SELECT id FROM enquiry WHERE items = 'DEMO RFQ E'), pg_temp.c('DEMO QT Mumbai Tools'), pg_temp.uid('DEMO QT Sales'), today_ist() + 7, 'R', pg_temp.uid('DEMO QT Sales'));
INSERT INTO quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, rate) VALUES (pg_temp.q('R'), 1, pg_temp.g('EN31'), 'ROUND', '{"dia": 50, "length": 1000}', 2, 100);
SELECT pg_temp.eq('E12', 'The quotation of the same enquiry takes the chosen landed cost', (SELECT cost_per_kg || ' ' || cost_source || ' ' || margin_pct FROM quotation_margins(quotation_lines_of(pg_temp.q('R')), 1::smallint)), '87.60 rfq 12.40');
SELECT pg_temp.act('');
UPDATE rfq_reply SET valid_until = today_ist() - 1 WHERE rfq_vendor_id = pg_temp.rv('DEMO QT Broker');
SELECT pg_temp.eq('E12', 'After the vendor''s validity it no longer counts', (SELECT cost_source FROM quotation_margins(quotation_lines_of(pg_temp.q('R')), 1::smallint)), 'none');
UPDATE rfq SET status = 'closed', status_reason = 'DEMO done';
SELECT pg_temp.refused('RFQ', 'A closed RFQ takes no more replies', $q$SELECT pg_temp.reply('DEMO QT Mill A', 2, 400, 'per_kg', NULL, NULL, NULL)$q$, 'A closed RFQ never changes');

-- ---------- silent customers, Ads ----------
SELECT pg_temp.eq('CRM', 'Dealt with today: not silent', (SELECT count(*) FROM silent_customers(today_ist()) s WHERE s.customer_id = pg_temp.c('DEMO QT Mumbai Tools')), 0::bigint);
SELECT pg_temp.eq('CRM', 'Silent after 90 days; a customer never dealt with is not "silent"', (SELECT count(*) FROM silent_customers(today_ist() + 91)), 1::bigint);
SELECT pg_temp.act('DEMO QT Sales');
SELECT pg_temp.refused('RP', 'Only an Owner enters the Ads spend', $q$INSERT INTO erp.ads_spend (company_id, source_id, month, amount) VALUES (1, erp.list_entry_id('enquiry_source', 'Google Ads'), '2026-11-01', 5000)$q$, 'You do not have permission');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '027 tests failed'; END IF; END $$;
ROLLBACK;
