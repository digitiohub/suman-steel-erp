-- DEMO DATA ONLY — loaded by `npm run demo:load` last, in the same transaction, never on a real server (see
-- docs/ops/demo_data.md). Phase 4a1: the sales settings and M&G processes, one customer's own terms, structural
-- sections, prospects, an enquiry from each source, calls and follow-ups, and quotations in every status: a revision, a
-- low margin with its Owner alert, two thicknesses of one size, an own M&G rate, a cutting charge and an expired one.
SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

UPDATE sales_settings SET allow_width_mm = 4, allow_length_mm = 5, allow_thick_mm = 4, payment_terms = 'DEMO 30 days from the invoice', delivery_terms = 'DEMO ex-godown Vasai, 2 to 3 working days',
       freight_terms = 'DEMO extra, at actuals', other_terms = 'DEMO Subject to Mumbai jurisdiction.';
INSERT INTO mg_process (name, rate_basis, sell_rate, cost_rate, face_rule, created_by) VALUES
  ('DEMO Surface grinding', 'per_sq_inch', 1.25, 0.80, 'top_bottom', pg_temp.loader()), ('DEMO Milling, 6 faces', 'per_sq_inch', 0.90, 0.55, 'all_six', pg_temp.loader()),
  ('DEMO Blanchard grinding', 'per_sq_inch', 0.75, NULL, NULL, pg_temp.loader()), ('DEMO Rough milling', 'per_kg', 14.00, 9.00, NULL, pg_temp.loader()), ('DEMO Sizing', 'per_piece', 45.00, 30.00, NULL, pg_temp.loader());

-- DEMO structural sections: the kg per metre are invented for the demo, not from a table.
INSERT INTO grade (code, material_code, description) VALUES ('DEMO E250', 'MILD', 'DEMO structural steel');
INSERT INTO product (grade_id, shape_code, height_mm, kg_per_m, hsn_id)
SELECT g.id, 'CHANNEL', 100, 9.500, p.hsn_id FROM grade g, (SELECT hsn_id FROM product WHERE shape_code = 'FLAT' ORDER BY id LIMIT 1) p WHERE g.code = 'DEMO E250';

INSERT INTO prospect (name, contact_name, phone, city, state_code, created_by) VALUES
  ('DEMO Sunrise Moulds', 'DEMO Ravi', '9000000021', 'Pune', '27', pg_temp.loader()), ('DEMO Coastal Dies', 'DEMO Meera', '9000000022', 'Vapi', '24', pg_temp.loader()), ('DEMO Walk-in, name only', NULL, NULL, NULL, NULL, pg_temp.loader());
CREATE FUNCTION pg_temp.pros(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.prospect WHERE name = n $$;
-- The first two active customers of the 2a demo, by name.
CREATE FUNCTION pg_temp.cust(n int) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer WHERE status = 'active' AND NOT is_overseas ORDER BY id OFFSET n - 1 LIMIT 1 $$;
INSERT INTO customer_sales_terms (customer_id, allow_width_mm, allow_thick_mm, payment_terms) VALUES (pg_temp.cust(1), 6, 5, 'DEMO 45 days, as agreed');
INSERT INTO customer_mg_rate (customer_id, process_id, rate) SELECT pg_temp.cust(1), id, 40.00 FROM mg_process WHERE name = 'DEMO Sizing';

CREATE FUNCTION pg_temp.enq(k text, c bigint, p bigint, source text, days int, what text) RETURNS void LANGUAGE sql AS $$
  WITH e AS (INSERT INTO erp.enquiry (company_id, customer_id, prospect_id, source_id, received_at, salesperson_id, items, created_by)
    VALUES ((SELECT min(id) FROM erp.company), c, p, erp.list_entry_id('enquiry_source', source), now() - make_interval(days => days), pg_temp.loader(), what, pg_temp.loader()) RETURNING id)
  INSERT INTO demo_ids SELECT k, id FROM e $$;
SELECT pg_temp.enq('E1', pg_temp.cust(1), NULL, 'WhatsApp', 9, 'DEMO P20 98 x 48 x 200 - 10 pcs, ground on both faces'),
       pg_temp.enq('E2', NULL, pg_temp.pros('DEMO Sunrise Moulds'), 'Google Ads', 6, 'DEMO EN31 round 50 mm, 2 pcs of 1 metre'),
       pg_temp.enq('E3', pg_temp.cust(2), NULL, 'Email', 4, 'DEMO the list is in the attached file'),
       pg_temp.enq('E4', NULL, pg_temp.pros('DEMO Coastal Dies'), 'Website', 3, 'DEMO channel 100, 6 metres, 4 pcs'),
       pg_temp.enq('E5', pg_temp.cust(2), NULL, 'Phone', 1, 'DEMO D2 flat, sizes to be confirmed'),
       pg_temp.enq('E6', NULL, pg_temp.pros('DEMO Walk-in, name only'), 'Walk-in', 0, 'DEMO asked for the rate of EN8 rounds'),
       pg_temp.enq('E7', pg_temp.cust(1), NULL, 'Reference', 12, 'DEMO EN31 rounds for a trial'),
       pg_temp.enq('E8', NULL, pg_temp.pros('DEMO Coastal Dies'), 'Other', 2, 'DEMO met at an exhibition');
INSERT INTO enquiry_document (enquiry_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.id('E3'), 'DEMO-enquiry.pdf', 'application/pdf', convert_to(E'%PDF-1.4\n% DEMO enquiry\n', 'UTF8'), pg_temp.loader());

-- A quotation with its lines (grade, shape, dims, unit, quantity, rate, basis, extra columns).
CREATE FUNCTION pg_temp.quote(k text, enq text, c bigint, p bigint, valid_days int, lines jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE qid bigint;
BEGIN
  INSERT INTO erp.quotation (company_id, enquiry_id, customer_id, prospect_id, salesperson_id, quote_date, valid_until, payment_terms, delivery_terms, freight_terms, other_terms, created_by)
  SELECT s.company_id, pg_temp.id(enq), c, p, pg_temp.loader(), current_date, current_date + valid_days, coalesce(t.payment_terms, s.payment_terms), s.delivery_terms, s.freight_terms, s.other_terms, pg_temp.loader()
    FROM erp.sales_settings s LEFT JOIN erp.customer_sales_terms t ON t.customer_id = c ORDER BY s.company_id LIMIT 1 RETURNING id INTO qid;
  INSERT INTO demo_ids VALUES (k, qid);
  INSERT INTO erp.quotation_line (quotation_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis, mg, light_cut, mg_process_id, mg_rate, mg_own_rate, cut_basis, cut_rate, cut_count)
  SELECT qid, x.n, (SELECT id FROM erp.grade WHERE code = x.l->>0), x.l->>1, x.l->2, x.l->>3, (x.l->>4)::numeric, (x.l->>5)::numeric, x.l->>6, (x.l->7) ? 'mg', false,
         (SELECT id FROM erp.mg_process WHERE name = x.l->7->>'mg'), (x.l->7->>'mgRate')::numeric, (x.l->7) ? 'mgRate', x.l->7->>'cut', (x.l->7->>'cutRate')::numeric, (x.l->7->>'cuts')::int
    FROM jsonb_array_elements(lines) WITH ORDINALITY x(l, n);
END $$;
CREATE FUNCTION pg_temp.prepare_quote(k text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.quotation q SET status = 'prepared', number = n.formatted, document_number_id = n.id, prepared_at = now()
    FROM erp.next_document_number('quotation', 'quotation', current_date, pg_temp.loader()) n WHERE q.id = pg_temp.id(k) $$;
CREATE FUNCTION pg_temp.send_quote(k text, via text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.quotation SET status = 'sent', sent_at = now(), sent_by = pg_temp.loader(), sent_via = via, sent_to = 'DEMO Purchase desk' WHERE id = pg_temp.id(k) $$;

-- Q1: two thicknesses of one size, grinding, one line with its own rate, a cutting charge; sent, then revised (R1) and sent again.
SELECT pg_temp.quote('Q1', 'E1', pg_temp.cust(1), NULL, 7, '[["P20", "FLAT", {"width": 98, "thickness": 48, "length": 200}, "pcs", 10, 420, "per_kg", {"mg": "DEMO Surface grinding"}],
  ["P20", "FLAT", {"width": 98, "thickness": 60, "length": 200}, "pcs", 4, 420, "per_kg", {"mg": "DEMO Surface grinding", "mgRate": "1.60", "cut": "per_cut", "cutRate": "20", "cuts": "5"}]]');
SELECT pg_temp.prepare_quote('Q1'); SELECT pg_temp.send_quote('Q1', 'whatsapp');
INSERT INTO quotation_revision (quotation_id, revision, snapshot, reason, created_by) VALUES (pg_temp.id('Q1'), 0, '{}', 'DEMO the customer asked for a better rate', pg_temp.loader());
UPDATE quotation SET status = 'prepared', revision = 1 WHERE id = pg_temp.id('Q1');
UPDATE quotation_line SET rate = 405 WHERE quotation_id = pg_temp.id('Q1') AND line_no = 1;
SELECT pg_temp.send_quote('Q1', 'email');
-- Q2: a prospect; a rate near our cost, so the Owners got an alert.
SELECT pg_temp.quote('Q2', 'E2', NULL, pg_temp.pros('DEMO Sunrise Moulds'), 7, '[["EN31", "ROUND", {"dia": 50, "length": 1000}, "pcs", 2, 98, "per_kg", {}]]');
SELECT pg_temp.prepare_quote('Q2'); SELECT pg_temp.send_quote('Q2', 'whatsapp');
-- Q3: prepared, waiting to be sent. Q4: a draft of a section sold by weight per metre.
SELECT pg_temp.quote('Q3', 'E3', pg_temp.cust(2), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 500}, "pcs", 6, 130, "per_kg", {"cut": "per_piece", "cutRate": "15"}]]');
SELECT pg_temp.prepare_quote('Q3');
SELECT pg_temp.quote('Q4', 'E4', NULL, pg_temp.pros('DEMO Coastal Dies'), 7, '[["DEMO E250", "CHANNEL", {"height": 100, "length": 6000}, "pcs", 4, 72, "per_kg", {}]]');
-- Q5: accepted. Q6: lost. Q7: cancelled draft. Q8: sent, and its validity has passed.
SELECT pg_temp.quote('Q5', 'E7', pg_temp.cust(1), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 300}, "pcs", 5, 1000, "per_piece", {}]]');
SELECT pg_temp.prepare_quote('Q5'); SELECT pg_temp.send_quote('Q5', 'hand');
UPDATE quotation SET status = 'accepted', accepted_on = today_ist(), accepted_by_name = 'DEMO Purchase manager', customer_po_ref = 'DEMO-PO-118' WHERE id = pg_temp.id('Q5');
SELECT pg_temp.quote('Q6', 'E8', NULL, pg_temp.pros('DEMO Coastal Dies'), 7, '[["P20", "FLAT", {"width": 300, "thickness": 50, "length": 400}, "pcs", 1, 450, "per_kg", {}]]');
SELECT pg_temp.prepare_quote('Q6'); SELECT pg_temp.send_quote('Q6', 'email');
UPDATE quotation SET status = 'lost', lost_reason_id = list_entry_id('lost_reason', 'Price'), competitor_rate = 410.00, status_reason = 'DEMO bought from a trader nearby' WHERE id = pg_temp.id('Q6');
SELECT pg_temp.quote('Q7', NULL, pg_temp.cust(2), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 100}, "pcs", 1, 130, "per_kg", {}]]');
UPDATE quotation SET status = 'cancelled', status_reason = 'DEMO typed twice' WHERE id = pg_temp.id('Q7');
SELECT pg_temp.quote('Q8', NULL, pg_temp.cust(2), NULL, 0, '[["EN31", "ROUND", {"dia": 50, "length": 2000}, "pcs", 3, 128, "per_kg", {}]]');
SELECT pg_temp.prepare_quote('Q8'); SELECT pg_temp.send_quote('Q8', 'email');
-- Dated back, as a quotation sent ten days ago looks today (the guard is for people, so it is switched off for this one row).
ALTER TABLE quotation DISABLE TRIGGER quotation_guard;
UPDATE quotation SET quote_date = current_date - 10, valid_until = current_date - 3, sent_at = now() - interval '10 days' WHERE id = pg_temp.id('Q8');
ALTER TABLE quotation ENABLE TRIGGER quotation_guard;
-- Q5B: a second accepted quotation, waiting for its sales order.
SELECT pg_temp.quote('Q5B', NULL, pg_temp.cust(1), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 300}, "pcs", 5, 1000, "per_piece", {}]]');
SELECT pg_temp.prepare_quote('Q5B'); SELECT pg_temp.send_quote('Q5B', 'hand');
UPDATE quotation SET status = 'accepted', accepted_on = today_ist(), accepted_by_name = 'DEMO Purchase manager', customer_po_ref = 'DEMO-PO-119' WHERE id = pg_temp.id('Q5B');

-- Calls: one due today, one late, one finished.
INSERT INTO crm_activity (customer_id, prospect_id, enquiry_id, kind, note, follow_up_on, follow_up_by, created_by) VALUES
  (pg_temp.cust(2), NULL, pg_temp.id('E5'), 'call', 'DEMO will send the sizes; call back', today_ist(), pg_temp.loader(), pg_temp.loader()),
  (NULL, pg_temp.pros('DEMO Walk-in, name only'), pg_temp.id('E6'), 'visit', 'DEMO visited the shop, wants a rate', today_ist() - 1, pg_temp.loader(), pg_temp.loader()),
  (pg_temp.cust(1), NULL, NULL, 'whatsapp', 'DEMO sent the catalogue', NULL, NULL, pg_temp.loader());

SELECT set_config('erp.reason', '', true);
