-- Realistic demo data as the version before migration 017 (step 2r1 Phase 3a follow-ups) wrote it: a supplier, an
-- unregistered trader, a product, a draft purchase order without rates, and a confirmed order already sent.
-- Used by db/tests/upgrade/017_after_test.sql and server/test/upgrade/017_po_followups.test.ts.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade17 Owner');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '7228', 'HSN', 'DEMO Bars and rods of alloy steel', 'verified', u.id, now() FROM app_user u WHERE u.full_name = 'DEMO Upgrade17 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.code = '7228' AND u.full_name = 'DEMO Upgrade17 Owner';
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO bearing steel (before 017)');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade17 Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code, credit_days)
VALUES ('DEMO Upgrade17 Local Trader', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27', 0);
-- A draft without a rate (as 015 allowed) and a confirmed order that was sent.
INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note)
SELECT c.id, v.id, current_date, current_date + 3, 45, 'paid', u.id, false, 'DEMO U17 DRAFT'
  FROM company c, vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade17 Alloys' AND u.full_name = 'DEMO Upgrade17 Owner';
INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note)
SELECT c.id, v.id, current_date, current_date + 3, 45, 'paid', u.id, false, 'DEMO U17 SENT'
  FROM company c, vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade17 Alloys' AND u.full_name = 'DEMO Upgrade17 Owner';
INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, hsn_id)
SELECT o.id, 1, p.id, 500, 'kg', 500, p.hsn_id FROM purchase_order o, product p WHERE o.note = 'DEMO U17 DRAFT';
INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
SELECT o.id, 1, p.id, 300, 'kg', 300, 95.50, 'per_kg', p.hsn_id, gst_rate_line_on(p.hsn_id, current_date), 18 FROM purchase_order o, product p WHERE o.note = 'DEMO U17 SENT';
WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', current_date))
UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = created_by, confirmed_at = now() FROM n WHERE note = 'DEMO U17 SENT';
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by)
SELECT o.id, 0, 'whatsapp', now(), o.created_by FROM purchase_order o WHERE o.note = 'DEMO U17 SENT';
UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = created_by, sent_via = 'whatsapp' WHERE note = 'DEMO U17 SENT';
-- What the previous version answered, to compare after the update.
CREATE TABLE public.upgrade_017_seen AS
SELECT erp.vendor_po_problem(v.id) AS unregistered_problem, erp.next_working_day(DATE '2026-11-07') AS after_saturday
  FROM erp.vendor v WHERE v.legal_name = 'DEMO Upgrade17 Local Trader';
COMMIT;
