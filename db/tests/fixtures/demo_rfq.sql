-- Demo data for Phase 4a2: a digital PDF enquiry, a quotation offered in two makes, a repeat of an earlier one, a Vendor
-- RFQ to two suppliers and a broker (two replies, one "not available"), freight of the delivery points, and the Ads spend
-- of two months. Invented names and figures only. Uses the helpers of demo_purchase.sql and demo_sales.sql.
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

UPDATE enquiry SET items = 'DEMO C45 is not in our master: P20 square 150 x 150 x 600 - 2 pcs; EN31 rd 50 x 1000 - 4 nos' WHERE id = pg_temp.id('E5');
INSERT INTO enquiry_document (enquiry_id, file_name, content_type, content, uploaded_by) VALUES (pg_temp.id('E3'), 'DEMO-size-list.pdf', 'application/pdf',
  convert_to(E'%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>> endobj\n4 0 obj <</Length 150>>\nstream\nBT /F1 12 Tf 72 720 Td (EN31 round 50 x 500 - 6 nos) Tj 0 -20 Td (P20 98 x 48 x 200 ground - 10 nos) Tj ET\nendstream\nendobj\n5 0 obj <</Type /Font /Subtype /Type1 /BaseFont /Helvetica>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n', 'UTF8'), pg_temp.loader());

SELECT pg_temp.quote('Q9', NULL, pg_temp.cust(2), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 1000}, "pcs", 10, 128, "per_kg", {}], ["P20", "FLAT", {"width": 300, "thickness": 50, "length": 400}, "pcs", 2, 450, "per_kg", {}]]');
UPDATE quotation_line SET make = 'DEMO Mill One', options = '[{"make": "DEMO Mill Two", "rate": "134.50"}]' WHERE quotation_id = pg_temp.id('Q9') AND line_no = 1;
SELECT pg_temp.prepare_quote('Q9'); SELECT pg_temp.send_quote('Q9', 'whatsapp');
-- The repeat of Q9, still a draft.
SELECT pg_temp.quote('Q10', NULL, pg_temp.cust(2), NULL, 7, '[["EN31", "ROUND", {"dia": 50, "length": 1000}, "pcs", 12, 128, "per_kg", {}]]');

UPDATE delivery_point SET freight_per_kg = 1.50 WHERE name = 'Ex-Taloja';
INSERT INTO broker_terms (vendor_id, brokerage_pct) VALUES (pg_temp.ven('DEMO Steel Brokers'), 1);
WITH r AS (INSERT INTO rfq (company_id, number, document_number_id, enquiry_id, created_by)
             SELECT (SELECT min(id) FROM company), n.formatted, n.id, pg_temp.id('E5'), pg_temp.loader() FROM next_document_number('vendor_rfq', 'vendor_rfq', today_ist(), pg_temp.loader()) n RETURNING id)
INSERT INTO demo_ids SELECT 'RFQ1', id FROM r;
INSERT INTO rfq_line (rfq_id, line_no, grade_id, shape_code, dims, quantity, condition_wanted)
SELECT pg_temp.id('RFQ1'), x.n, g.id, x.shape, x.dims, x.qty, x.cond FROM (VALUES (1, 'P20', 'SQUARE', '{"side": 150, "length": 600}'::jsonb, 2, 'VD route'), (2, 'EN31', 'ROUND', '{"dia": 50, "length": 1000}', 4, NULL)) x(n, grade, shape, dims, qty, cond) JOIN grade g ON g.code = x.grade;
INSERT INTO rfq_vendor (rfq_id, vendor_id, asked_at, asked_via) SELECT pg_temp.id('RFQ1'), v.id, now(), 'whatsapp'
  FROM (SELECT id FROM vendor WHERE status = 'active' AND list_entry_id('vendor_type', 'Supplier') = ANY (type_ids) AND NOT is_overseas ORDER BY id LIMIT 2) v UNION ALL SELECT pg_temp.id('RFQ1'), pg_temp.ven('DEMO Steel Brokers'), now(), 'whatsapp';
INSERT INTO rfq_reply (rfq_vendor_id, rfq_line_id, rate, rate_basis, make, condition, payment_days, brokerage_pct, delivery_point_id, valid_until, created_by)
SELECT rv.id, l.id, CASE l.line_no WHEN 1 THEN CASE WHEN rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 310 ELSE 322 END ELSE CASE WHEN rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 1450 ELSE 92.50 END END,
       CASE WHEN l.line_no = 2 AND rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 'per_piece' ELSE 'per_kg' END, 'DEMO Mill One', 'VD route', CASE WHEN rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 60 ELSE 30 END,
       CASE WHEN rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 1 END, d.id, today_ist() + 7, pg_temp.loader()
  FROM rfq_vendor rv JOIN rfq_line l ON l.rfq_id = rv.rfq_id JOIN delivery_point d ON d.name = CASE WHEN rv.vendor_id = pg_temp.ven('DEMO Steel Brokers') THEN 'Ex-Taloja' ELSE 'Ex-works vendor' END
 WHERE rv.rfq_id = pg_temp.id('RFQ1') AND rv.id <> (SELECT id FROM rfq_vendor WHERE rfq_id = pg_temp.id('RFQ1') AND vendor_id <> pg_temp.ven('DEMO Steel Brokers') ORDER BY id DESC LIMIT 1);
UPDATE rfq_vendor rv SET status = CASE WHEN EXISTS (SELECT 1 FROM rfq_reply y WHERE y.rfq_vendor_id = rv.id) THEN 'replied' ELSE 'not_available' END, replied_at = now() WHERE rfq_id = pg_temp.id('RFQ1');

INSERT INTO ads_spend (company_id, source_id, month, amount, updated_by)
SELECT (SELECT min(id) FROM company), list_entry_id('enquiry_source', 'Google Ads'), (date_trunc('month', today_ist()) - make_interval(months => m))::date, a, pg_temp.loader() FROM (VALUES (0, 18000.00), (1, 22500.50)) x(m, a);

SELECT set_config('erp.reason', '', true);
